import { setTimeout as delay } from 'node:timers/promises';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import { createDatabase } from '@arcadeforge/db';
import { limits } from '@arcadeforge/contracts';
import { objectStoreFromEnv, requireEnv } from '@arcadeforge/storage';
import { configuration, installErrors } from './context.js';
import { authRoutes } from './auth.js';
import { oauthRoutes } from './oauth.js';
import { assetRoutes } from './assets.js';
import { jobRoutes } from './jobs.js';
import { gameRoutes, runtimeRoutes } from './play.js';
import { seedFixtures, seedImportedLive, upgradeSeedDisplay } from './seed.js';

const config = configuration();
const db = createDatabase(requireEnv('DATABASE_URL'));
const objects = objectStoreFromEnv();
const services = { config, db, objects };
const logger = { level: process.env.LOG_LEVEL ?? 'info' };
const app = fastify({ logger, disableRequestLogging: true, bodyLimit: 512 * 1024, exposeHeadRoutes: false });
const runtime = fastify({ logger, disableRequestLogging: true, exposeHeadRoutes: false });

async function waitForDependencies() {
  for (let attempt = 0; ; attempt++) {
    try {
      await db.migrate();
      await objects.ensureBucket();
      return;
    } catch (error) {
      if (attempt >= 24) throw error;
      app.log.warn({ code: (error as { code?: string }).code, attempt: attempt + 1 }, 'waiting for database or object storage');
      await delay(1500);
    }
  }
}

await app.register(cookie);
await app.register(multipart, { limits: { files: 1, fileSize: limits.imageBytes, fields: 2, parts: 3, fieldSize: 1024 } });
installErrors(app);
installErrors(runtime);
app.get('/readyz', () => ({ ok: true }));
app.get('/api/config', () => ({ createEnabled: config.modelConfigured && (config.appIsLocal || config.allowedCreators.size > 0) }));
authRoutes(app, services);
oauthRoutes(app, services);
assetRoutes(app, services);
jobRoutes(app, services);
gameRoutes(app, services);
runtimeRoutes(runtime, services);

try {
  await waitForDependencies();
  if (config.seed) {
    await seedFixtures(services);
    await seedImportedLive(services);
    await upgradeSeedDisplay(services);
  }
  const host = process.env.HOST ?? '0.0.0.0';
  await runtime.listen({ host, port: Number(process.env.RUNTIME_PORT ?? '4100') });
  await app.listen({ host, port: Number(process.env.API_PORT ?? '8080') });
} catch (error) {
  app.log.error({ code: (error as { code?: string }).code, name: (error as Error).name }, 'startup failed');
  await Promise.allSettled([app.close(), runtime.close(), db.close()]);
  objects.close();
  process.exitCode = 1;
}

async function shutdown() {
  await Promise.all([app.close(), runtime.close()]);
  await db.close();
  objects.close();
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void shutdown(); });
