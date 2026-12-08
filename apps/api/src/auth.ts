import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Tx } from '@arcadeforge/db';
import { digest } from '@arcadeforge/runtime';
import { z } from 'zod';
import { checkOrigin, HttpError, rateLimiter } from './context.js';
import type { Services } from './context.js';

const sessionCookie = 'arcadeforge_session';
const emailSchema = z.string({ error: '请输入邮箱地址' }).trim().toLowerCase()
  .max(254, '邮箱地址最多 254 个字符').regex(z.regexes.html5Email, '请输入有效的邮箱地址，例如 player@example.com');
const loginPassword = z.string({ error: '请输入密码' }).min(1, '请输入密码').max(128, '密码最多 128 个字符');
const login = z.strictObject({ email: emailSchema, password: loginPassword });
const register = login.extend({
  password: loginPassword.min(8, '注册密码至少需要 8 个字符'),
  displayName: z.string({ error: '请输入昵称' }).trim().min(1, '请输入昵称').max(48, '昵称最多 48 个字符'),
});

function authInput<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  throw new HttpError(400, 'invalid_input', result.error.issues.find(issue => issue.path.length === 1)?.message ?? '请输入账户信息');
}

const fakeHash = `scrypt:${Buffer.alloc(16).toString('hex')}:${Buffer.alloc(64).toString('hex')}`;
export interface User { id: string; email: string; displayName: string }
interface UserRow { id: string; email_norm: string; display_name: string; password_hash: string | null }
export const publicUser = (row: UserRow): User => ({ id: row.id, email: row.email_norm, displayName: row.display_name });

function derive(password: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, value) => error ? reject(error) : resolve(value));
  });
}

async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `scrypt:${salt.toString('hex')}:${(await derive(password, salt)).toString('hex')}`;
}

async function verifyPassword(password: string, stored: string | null | undefined) {
  const [, salt, hash] = (stored ?? fakeHash).split(':');
  const actual = await derive(password, Buffer.from(salt, 'hex'));
  return timingSafeEqual(actual, Buffer.from(hash, 'hex')) && Boolean(stored);
}

export async function userFor(request: FastifyRequest, services: Services) {
  const token = request.cookies[sessionCookie];
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const { rows: [row] } = await services.db.pool.query<UserRow>(`SELECT u.id, u.email_norm, u.display_name FROM sessions s
    JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now()`, [digest(token)]);
  return row ? publicUser(row) : null;
}

export async function requireUser(request: FastifyRequest, services: Services) {
  const user = await userFor(request, services);
  if (!user) throw new HttpError(401, 'authentication_required', '请先登录');
  return user;
}

export async function newSession(client: Tx, request: FastifyRequest, userId: string, ttl: number) {
  const old = request.cookies[sessionCookie];
  if (old && /^[A-Za-z0-9_-]{43}$/.test(old)) await client.query('UPDATE sessions SET revoked_at=now() WHERE token_hash=$1 AND revoked_at IS NULL', [digest(old)]);
  const token = randomBytes(32).toString('base64url');
  await client.query('INSERT INTO sessions(user_id,token_hash,expires_at) VALUES ($1,$2,now()+$3::int*interval \'1 second\')', [userId, digest(token), ttl]);
  return token;
}

export function setSession(reply: FastifyReply, token: string, config: Services['config']) {
  reply.setCookie(sessionCookie, token, { path: '/', maxAge: config.sessionTtl, secure: config.cookieSecure, httpOnly: true, sameSite: 'lax' });
}

export function authRoutes(app: FastifyInstance, services: Services) {
  const { db, config } = services;
  const throttle = rateLimiter(20, 60_000);
  app.post('/api/auth/register', async (request, reply) => {
    checkOrigin(request, config);
    throttle(request.ip);
    const input = authInput(register, request.body);
    const stored = await hashPassword(input.password);
    const result = await db.tx(async client => {
      const { rows: [row] } = await client.query<UserRow>(`INSERT INTO users(email_norm,password_hash,display_name)
        VALUES ($1,$2,$3) ON CONFLICT(email_norm) DO NOTHING RETURNING *`, [input.email, stored, input.displayName]);
      if (!row) throw new HttpError(409, 'email_in_use', '该邮箱已注册，请登录');
      return { user: publicUser(row), token: await newSession(client, request, row.id, config.sessionTtl) };
    });
    setSession(reply, result.token, config);
    return reply.code(201).header('Cache-Control', 'no-store').send({ user: result.user });
  });
  app.post('/api/auth/login', async (request, reply) => {
    checkOrigin(request, config);
    throttle(request.ip);
    const input = authInput(login, request.body);
    const { rows: [row] } = await db.pool.query<UserRow>('SELECT * FROM users WHERE email_norm=$1', [input.email]);
    if (!await verifyPassword(input.password, row?.password_hash) || !row) throw new HttpError(401, 'invalid_credentials', '邮箱或密码有误');
    setSession(reply, await db.tx(client => newSession(client, request, row.id, config.sessionTtl)), config);
    return reply.header('Cache-Control', 'no-store').send({ user: publicUser(row) });
  });
  app.get('/api/auth/session', async (request, reply) => reply.header('Cache-Control', 'no-store').send({ user: await requireUser(request, services) }));
  app.post('/api/auth/logout', async (request, reply) => {
    checkOrigin(request, config);
    const token = request.cookies[sessionCookie];
    if (token && /^[A-Za-z0-9_-]{43}$/.test(token)) await db.pool.query('UPDATE sessions SET revoked_at=now() WHERE token_hash=$1 AND revoked_at IS NULL', [digest(token)]);
    return reply.clearCookie(sessionCookie, { path: '/', secure: config.cookieSecure, httpOnly: true, sameSite: 'lax' }).code(204).send();
  });
}
