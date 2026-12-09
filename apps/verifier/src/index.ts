import fastify from 'fastify';
import { chromium } from 'playwright';
import { z } from 'zod';
import { filmReviewRequestSchema, limits, payloadPath, sha256, testActionsSchema, uuid } from '@arcadeforge/contracts';
import { verifyCandidate } from './verify.js';
import { reviewFilm } from './film.js';

const sandbox = process.env.VERIFIER_CHROMIUM_SANDBOX !== 'false';
const app = fastify({ logger: { level: process.env.LOG_LEVEL ?? 'info' }, disableRequestLogging: true,
  bodyLimit: Math.ceil(limits.payloadBytes * 4 / 3) + 64 * 1024,
});
const schema = z.strictObject({
  candidateHash: sha256, gameId: uuid, versionId: uuid, actions: testActionsSchema,
  viewport: z.strictObject({ width: z.int().min(320).max(1920), height: z.int().min(240).max(1080) }),
  files: z.array(z.strictObject({ path: z.string().max(120).regex(payloadPath), content: z.string().min(1).max(Math.ceil(limits.payloadBytes * 4 / 3) + 4),
  })).min(4).max(limits.payloadFiles - 1),
});
let busy = false;
app.get('/healthz', () => ({ ok: true, chromiumSandbox: sandbox }));
app.post('/verify-film', async (request, reply) => {
  const parsed = filmReviewRequestSchema.safeParse(request.body);
  if (!parsed.success)
    return reply.code(400).send({ error: '影片参数无效' });
  if (busy) return reply.code(429).send({ error: '验证器正忙' });
  busy = true;
  try { return await reviewFilm(parsed.data.clips, sandbox, undefined, parsed.data.requiredMembers); }
  finally { busy = false; }
});
app.post('/verify', async (request, reply) => {
  const parsed = schema.safeParse(request.body);
  if (!parsed.success) return reply.code(400).send({ error: '候选参数无效' });
  if (busy) return reply.code(429).send({ error: '验证器正忙' });
  const files = new Map<string, Buffer>();
  let total = 0;
  for (const file of parsed.data.files) {
    const content = Buffer.from(file.content, 'base64');
    if (files.has(file.path) || content.toString('base64') !== file.content) return reply.code(400).send({ error: '候选包含重复路径或编码错误' });
    total += content.length;
    if (total > limits.payloadBytes) return reply.code(413).send({ error: '候选内容过大' });
    files.set(file.path, content);
  }
  busy = true;
  try {
    return await verifyCandidate({ ...parsed.data, files }, sandbox);
  } finally {
    busy = false;
  }
});
const startupProbe = await chromium.launch({ chromiumSandbox: sandbox, headless: true, timeout: 10000 });
await startupProbe.close();
await app.listen({ host: process.env.HOST ?? '0.0.0.0', port: Number(process.env.PORT ?? '4200') });
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void app.close(); });
