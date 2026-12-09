import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';

export type Tx = pg.PoolClient;
export type Database = ReturnType<typeof createDatabase>;
export const json = (value: unknown) => JSON.stringify(value);

const migrations = ['001_initial.sql', '002_coordinator_role.sql', '003_conversation_branches.sql', '004_crew_films.sql'];

export function createDatabase(connectionString: string) {
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 4000, max: 12 });
  pool.on('error', error => console.error('PostgreSQL idle client failed', (error as { code?: string }).code));

  async function tx<T>(callback: (client: Tx) => Promise<T>) {
    const client = await pool.connect();
    let broken = false;
    try {
      await client.query('BEGIN');
      const result = await callback(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        broken = true;
      }
      throw error;
    } finally {
      client.release(broken);
    }
  }

  async function migrate() {
    return tx(async client => {
      await client.query('SELECT pg_advisory_xact_lock(97460121)');
      await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
      const applied: string[] = [];
      for (const migration of migrations) {
        const existing = await client.query('SELECT 1 FROM schema_migrations WHERE id=$1', [migration]);
        if (existing.rowCount) continue;
        const source = await readFile(new URL(`../migrations/${migration}`, import.meta.url), 'utf8');
        await drizzle(client).execute(sql.raw(source));
        await client.query('INSERT INTO schema_migrations(id) VALUES($1)', [migration]);
        applied.push(migration);
      }
      return applied;
    });
  }

  return { pool, tx, migrate, close: () => pool.end() };
}

export * from './jobs.js';
