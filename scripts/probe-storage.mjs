import { randomUUID } from 'node:crypto';
import { createDatabase } from '@arcadeforge/db';
import { objectStoreFromEnv, requireEnv } from '@arcadeforge/storage';

const db = createDatabase(requireEnv('DATABASE_URL'));
const storage = objectStoreFromEnv();
const key = `probes/${randomUUID()}.txt`;
let uploaded = false;
try {
  const applied = await db.migrate();
  const replay = await db.migrate();
  const { rows } = await db.pool.query("SELECT version(), (SELECT count(*)::int FROM pg_tables WHERE schemaname='public' AND tablename <> 'schema_migrations') AS tables");
  if (rows[0].tables !== 12 || replay.length) throw new Error('数据库迁移未达到 12 张核心表或重复执行');
  console.log(JSON.stringify({ database: rows[0].version.split(' on ')[0], tables: rows[0].tables, applied, replay }));
  await storage.ensureBucket();
  const expected = Buffer.from('ArcadeForge storage check');
  await storage.put(key, expected, 'text/plain');
  uploaded = true;
  const head = await storage.head(key);
  const bytes = await storage.get(key, 1024);
  const listed = (await storage.list(key)).Contents?.some(item => item.Key === key);
  if (!expected.equals(bytes) || head.ContentLength !== expected.length || !listed) throw new Error('对象读回结果不一致');
  console.log(JSON.stringify({ storage: 'RustFS', put: true, head: true, get: true, list: true, bytes: bytes.length }));
} finally {
  try {
    if (uploaded) await storage.remove(key);
  } finally {
    await db.close();
    storage.close();
  }
}
