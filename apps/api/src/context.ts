import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z, ZodError } from 'zod';
import type { Database } from '@arcadeforge/db';
import type { ObjectStore } from '@arcadeforge/storage';
import { appOrigin } from '@arcadeforge/runtime';

export interface Services {
  db: Database;
  objects: ObjectStore;
  config: ReturnType<typeof configuration>;
}

export function configuration(env = process.env) {
  const primary = appOrigin(env.APP_ORIGIN ?? 'http://localhost:3000');
  const runtime = appOrigin(env.RUNTIME_ORIGIN ?? 'http://127.0.0.1:4100');
  if (new URL(primary).hostname === new URL(runtime).hostname) throw new Error('主站与 Runtime 需要独立主机名');
  const previewKey = env.PREVIEW_SIGNING_KEY;
  if (!previewKey || Buffer.byteLength(previewKey) < 32) throw new Error('PREVIEW_SIGNING_KEY 至少 32 字节');
  const allowedCreators = new Set((env.CREATE_ALLOWED_EMAILS ?? '').split(',').map(email => email.trim().toLowerCase()).filter(Boolean));
  const appIsLocal = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(primary).hostname);
  const cookieSecure = env.COOKIE_SECURE === 'true';
  if (!appIsLocal && (!primary.startsWith('https:') || !runtime.startsWith('https:') || !cookieSecure)) {
    throw new Error('云端主站与 Runtime 需要 HTTPS 及 Secure Cookie');
  }
  return {
    primary, runtime, previewKey, allowedCreators, appIsLocal, cookieSecure,
    seed: env.SEED_ENABLED !== 'false', modelConfigured: env.CREATE_MODEL_CONFIGURED === 'true' || Boolean(env.LLM_BASE_URL && env.LLM_API_KEY),
    sessionTtl: z.coerce.number().int().min(60).max(30 * 86400).parse(env.SESSION_TTL_SECONDS ?? '604800'),
    previewTtl: z.coerce.number().int().min(60).max(900).parse(env.PREVIEW_TTL_SECONDS ?? '900'),
  };
}

export class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly retryable = false) {
    super(message);
  }
}

export function installErrors(app: FastifyInstance) {
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof HttpError) {
      return reply.code(error.status).send({ error: { code: error.code, message: error.message, retryable: error.retryable }, requestId: request.id });
    }
    if (error instanceof ZodError) {
      return reply.code(400).send({ error: { code: 'invalid_input', message: '请检查输入格式或长度', retryable: false }, requestId: request.id });
    }
    const failure = error as { statusCode?: number; code?: string };
    const status = failure.statusCode && failure.statusCode >= 400 && failure.statusCode < 500 ? failure.statusCode : 503;
    if (status === 503) request.log.error({ code: failure.code, requestId: request.id }, 'service request failed');
    const message = status === 503 ? '服务暂时不可用，请稍后重试' : status === 413 ? '上传内容超过限制' : '请求格式不受支持';
    return reply.code(status).send({ error: { code: failure.code ?? 'request_failed', message, retryable: status === 503 }, requestId: request.id });
  });
  app.setNotFoundHandler((request, reply) => reply.code(404).send({ error: { code: 'not_found', message: '资源不存在', retryable: false }, requestId: request.id }));
}

export function checkOrigin(request: FastifyRequest, config: Services['config']) {
  if (request.headers.origin !== config.primary) throw new HttpError(403, 'origin_denied', '请求来源与主站不匹配');
}

export const missing = () => new HttpError(404, 'not_found', '资源不存在');
export function rateLimiter(maximum: number, windowMs: number) {
  const windows = new Map<string, { count: number; expiresAt: number }>();
  let nextSweep = 0;
  return (key: string, count = 1) => {
    const now = Date.now();
    if (now >= nextSweep) {
      for (const [name, entry] of windows) if (entry.expiresAt <= now) windows.delete(name);
      nextSweep = now + windowMs;
    }
    let entry = windows.get(key);
    if (!entry || entry.expiresAt <= now) {
      if (windows.size >= 20_000) throw new HttpError(429, 'rate_limited', '请求较多，请稍后重试', true);
      entry = { count: 0, expiresAt: now + windowMs };
      windows.set(key, entry);
    }
    entry.count += count;
    if (entry.count > maximum) throw new HttpError(429, 'rate_limited', '请求较多，请稍后重试', true);
  };
}
