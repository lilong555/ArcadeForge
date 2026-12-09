import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';
import { digest } from '@arcadeforge/runtime';
import { newSession, requireUser, setSession, userFor } from './auth.js';
import { checkOrigin, HttpError, missing, rateLimiter } from './context.js';
import type { Services } from './context.js';

const providerSchema = z.enum(['google', 'github']);
type Provider = z.infer<typeof providerSchema>;
const jwks = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'), { timeoutDuration: 8000 });
const cookieName = 'arcadeforge_oauth';
const lifetime = 600;
const endpoints = {
  google: { authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', scope: 'openid email profile' },
  github: { authorize: 'https://github.com/login/oauth/authorize', token: 'https://github.com/login/oauth/access_token', scope: 'read:user user:email' },
};
interface Credential { id: string; secret: string; callback: string }
interface Flow { provider: Provider; browserHash: string; verifier: string; nonce: string; next: string; expires: number; userId?: string }
interface Identity { subject: string; email: string; name: string }
const email = z.string().trim().toLowerCase().email().max(254);
const random = () => randomBytes(32).toString('base64url');
const githubHeaders = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'ArcadeForge' };

function nextPath(value: unknown, origin: string) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.includes('\\') || value.length > 500) return '/create';
  const url = new URL(value, origin);
  return url.origin === origin ? `${url.pathname}${url.search}${url.hash}` : '/create';
}

function configuration(origin: string, env = process.env) {
  const providers = new Map<Provider, Credential>();
  for (const provider of providerSchema.options) {
    const name = provider.toUpperCase();
    if (env[`${name}_OAUTH_ENABLED`] !== 'true') continue;
    const id = env[`${name}_CLIENT_ID`];
    const secret = env[`${name}_CLIENT_SECRET`];
    const callback = env[`${name}_REDIRECT_URI`];
    if (!id || !secret || callback !== `${origin}/api/auth/oauth/${provider}/callback`) throw new Error(`检查 ${name} OAuth 的凭证和同源回调地址`);
    providers.set(provider, { id, secret, callback });
  }
  return providers;
}

async function fetchJson(url: string, init: RequestInit = {}): Promise<unknown> {
  try {
    const response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(12_000) });
    if (!response.ok) throw new HttpError(502, 'oauth_provider_error', '登录服务暂时不可用，请重新发起登录', true);
    return await response.json();
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error instanceof SyntaxError) throw new HttpError(502, 'oauth_provider_response_invalid', '登录服务响应异常，请重新发起登录', true);
    throw new HttpError(502, 'oauth_provider_unreachable', '服务器连接登录服务超时或中断，请返回登录页重新登录', true);
  }
}

async function identify(provider: Provider, code: string, credential: Credential, flow: Flow, request: FastifyRequest): Promise<Identity> {
  let tokens: z.infer<typeof tokenSchema>;
  let phase = 'token_exchange';
  const tokenSchema = z.looseObject({ access_token: z.string().min(1), id_token: z.string().optional() });
  try {
    const response = await fetchJson(endpoints[provider].token, { method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: credential.id, client_secret: credential.secret,
        redirect_uri: credential.callback, code_verifier: flow.verifier }),
    });
    const denied = z.object({ error: z.string() }).safeParse(response);
    if (denied.success) {
      if (['bad_verification_code', 'invalid_grant'].includes(denied.data.error)) {
        throw new HttpError(403, 'oauth_code_invalid', '授权码已失效，请返回登录页重新授权', true);
      }
      throw new HttpError(502, 'oauth_token_rejected', '登录服务未接受授权，请重新发起登录', true);
    }
    tokens = tokenSchema.parse(response);
    phase = 'identity';
    if (provider === 'google') {
      if (!tokens.id_token) throw new Error('missing OIDC token');
      const { payload } = await jwtVerify(tokens.id_token, jwks, { issuer: ['https://accounts.google.com', 'accounts.google.com'], audience: credential.id,
        algorithms: ['RS256'], requiredClaims: ['exp', 'sub', 'nonce'],
      });
      if (payload.nonce !== flow.nonce || payload.email_verified !== true || !payload.sub) throw new Error('invalid OIDC claims');
      return { subject: payload.sub, email: email.parse(payload.email), name: typeof payload.name === 'string' ? payload.name.trim().slice(0, 48) || 'Google 玩家' : 'Google 玩家' };
    }
    const headers = { ...githubHeaders, Authorization: `Bearer ${tokens.access_token}` };
    const [profile, addresses] = await Promise.all([
      fetchJson('https://api.github.com/user', { headers }).then(result => z.object({ id: z.int().positive(), login: z.string().min(1), name: z.string().nullable().optional() }).parse(result)),
      fetchJson('https://api.github.com/user/emails?per_page=100', { headers }).then(result => z.array(z.object({ email, primary: z.boolean(), verified: z.boolean() })).parse(result)),
    ]);
    const verified = addresses.find(address => address.verified && address.primary) ?? addresses.find(address => address.verified);
    if (!verified) throw new HttpError(403, 'oauth_missing_email', '请在 GitHub 中验证邮箱后再登录');
    return { subject: String(profile.id), email: verified.email, name: (profile.name?.trim() || profile.login).slice(0, 48) };
  } catch (error) {
    const failure = error instanceof HttpError ? error : new HttpError(502, 'oauth_identity_invalid', '未能验证登录服务返回的身份，请重新发起登录', true);
    request.log.warn({ provider, phase, code: failure.code, requestId: request.id }, 'oauth callback failed');
    throw failure;
  }
}

export function oauthRoutes(app: FastifyInstance, services: Services) {
  const { config, db } = services;
  const providers = configuration(config.primary);
  const transactions = new Map<string, Flow>();
  const throttle = rateLimiter(20, 60_000);
  const providerParam = z.object({ provider: providerSchema });
  const querySchema = z.object({ next: z.string().optional() });
  const cookie = { path: '/api/auth/oauth', maxAge: lifetime, httpOnly: true, sameSite: 'lax' as const, secure: config.cookieSecure };
  app.get('/api/auth/providers', () => ({ providers: [...providers.keys()] }));

  function start(request: FastifyRequest, reply: FastifyReply, provider: Provider, userId?: string) {
    const credential = providers.get(provider);
    if (!credential) throw missing();
    throttle(request.ip);
    for (const [state, flow] of transactions) if (flow.expires <= Date.now()) transactions.delete(state);
    if (transactions.size >= 1000) throw new HttpError(429, 'oauth_busy', '授权请求过多，请稍后重试', true);
    const state = random();
    const verifier = random();
    const binding = random();
    const nonce = random();
    const { next } = querySchema.parse(request.query);
    transactions.set(state, { provider, browserHash: digest(binding), verifier, nonce, next: nextPath(next, config.primary), expires: Date.now() + lifetime * 1000, userId });
    const authorize = new URL(endpoints[provider].authorize);
    authorize.search = new URLSearchParams({ response_type: 'code', client_id: credential.id, redirect_uri: credential.callback,
      scope: endpoints[provider].scope, state, code_challenge_method: 'S256', code_challenge: Buffer.from(digest(verifier), 'hex').toString('base64url'),
      ...(provider === 'google' ? { nonce } : {}),
    }).toString();
    reply.setCookie(cookieName, binding, cookie).header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer');
    return authorize.href;
  }

  app.get('/api/auth/oauth/:provider/start', (request, reply) => {
    const { provider } = providerParam.parse(request.params);
    return reply.redirect(start(request, reply, provider));
  });
  app.post('/api/auth/oauth/:provider/link', async (request, reply) => {
    checkOrigin(request, config);
    const { provider } = providerParam.parse(request.params);
    const user = await requireUser(request, services);
    return { authorizeUrl: start(request, reply, provider, user.id) };
  });
  app.get('/api/auth/oauth/:provider/callback', async (request, reply) => {
    const { provider } = providerParam.parse(request.params);
    const credential = providers.get(provider);
    if (!credential) throw missing();
    const state = z.object({ state: z.string().regex(/^[A-Za-z0-9_-]{43}$/), code: z.string().max(4096).optional(), error: z.string().optional() }).parse(request.query);
    const flow = transactions.get(state.state);
    const binding = request.cookies[cookieName];
    const invalid = () => new HttpError(403, 'oauth_state_invalid', '授权已过期或浏览器不匹配，请重新登录');
    if (!flow || flow.provider !== provider || flow.expires < Date.now() || !binding || flow.browserHash !== digest(binding)) throw invalid();
    transactions.delete(state.state);
    reply.clearCookie(cookieName, cookie).header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer');
    if (state.error || !state.code) return reply.redirect('/auth?oauth=declined');
    if (flow.userId && (await userFor(request, services))?.id !== flow.userId) throw invalid();
    const identity = await identify(provider, state.code, credential, flow, request);
    let token: string;
    try {
      token = await db.tx(async client => {
        const { rows: [account] } = await client.query<{ user_id: string }>(`SELECT user_id FROM oauth_accounts WHERE provider=$1 AND provider_subject=$2 FOR UPDATE`, [provider, identity.subject]);
        if (account) {
          if (flow.userId && account.user_id !== flow.userId) throw new HttpError(409, 'oauth_already_linked', '该第三方身份已经绑定其他账户');
          return newSession(client, request, account.user_id, config.sessionTtl);
        }
        let userId = flow.userId;
        if (!userId) {
          const { rows: [created] } = await client.query<{ id: string }>(`INSERT INTO users(email_norm,display_name)
            VALUES ($1,$2) ON CONFLICT(email_norm) DO NOTHING RETURNING id`, [identity.email, identity.name]);
          if (!created) throw new HttpError(409, 'oauth_email_exists', '该邮箱已有账户。请登录原账户后绑定第三方身份');
          userId = created.id;
        }
        await client.query(`INSERT INTO oauth_accounts(user_id,provider,provider_subject,provider_email,email_verified) VALUES ($1,$2,$3,$4,true)`,
          [userId, provider, identity.subject, identity.email]);
        return newSession(client, request, userId, config.sessionTtl);
      });
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new HttpError(409, 'oauth_link_conflict', '第三方身份绑定已变更，请重新登录');
      throw error;
    }
    setSession(reply, token, config);
    return reply.redirect(flow.next);
  });
}
