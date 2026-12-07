import { readFile } from 'node:fs/promises';
import { gameSpecSchema } from '@arcadeforge/contracts';
import { json } from '@arcadeforge/db';
import { decodeManifest, digest, makeCandidate, packageBundle, prefixFor, uploadBundle, validateEditable } from '@arcadeforge/runtime';
import type { Services } from './context.js';

interface Fixture { key: string; gameId: string; versionId: string; file: string; cover: string; tags: string[]; spec: unknown }
const fixturePath = new URL('../../../examples/fixtures/', import.meta.url);

export async function seedFixtures(services: Services) {
  const { db, objects } = services;
  const fixtures = JSON.parse(await readFile(new URL('catalog.json', fixturePath), 'utf8')) as Fixture[];
  for (const fixture of fixtures) {
    const existing = await db.pool.query('SELECT 1 FROM games WHERE seed_key=$1', [fixture.key]);
    if (existing.rowCount) continue;
    const spec = gameSpecSchema.parse(fixture.spec);
    const files = new Map([['game.js', await readFile(new URL(fixture.file, fixturePath))]]);
    const checked = validateEditable(files);
    if (!checked.passed) throw new Error(`示例 ${fixture.key} 静态验证失败`);
    const candidate = await makeCandidate(fixture.gameId, fixture.versionId, spec, files);
    const bundle = packageBundle(fixture.gameId, fixture.versionId, spec, candidate.files, await readFile(new URL(fixture.cover, fixturePath)));
    await uploadBundle(objects, bundle);
    await db.tx(async client => {
      const { rows: [owner] } = await client.query<{ id: string }>(`INSERT INTO users(email_norm,display_name)
        VALUES ('editor@arcadeforge.invalid','ArcadeForge') ON CONFLICT(email_norm) DO UPDATE SET email_norm=excluded.email_norm RETURNING id`);
      const insertion = await client.query(`INSERT INTO games(id,owner_id,title,description,tags,seed_key)
        VALUES ($1,$2,$3,$4,$5::jsonb,$6) ON CONFLICT(seed_key) DO NOTHING`, [fixture.gameId, owner.id, spec.title, spec.summary, json(fixture.tags), fixture.key]);
      if (!insertion.rowCount) return;
      await client.query(`INSERT INTO game_versions(id,game_id,version_no,status,artifact_prefix,manifest_sha256,manifest_json,game_spec,provenance_kind,provenance_json,released_at)
        VALUES ($1,$2,1,'ready',$3,$4,$5::jsonb,$6::jsonb,'fixture',$7::jsonb,now())`,
      [fixture.versionId, fixture.gameId, bundle.prefix, bundle.manifestHash, json(bundle.manifest), json(spec), json({ fixtureKey: fixture.key, candidateHash: candidate.hash })]);
      await client.query(`UPDATE games SET published_version_id=$2,status='published',revision=1,published_at=now() WHERE id=$1`, [fixture.gameId, fixture.versionId]);
    });
  }
}

export async function seedImportedLive(services: Services) {
  const { db, objects } = services;
  const path = new URL('../../../examples/imported-live/', import.meta.url);
  let evidence: { provenanceKind: string; sourceJobId: string; sourceGameId: string; sourceVersionId: string; manifestSha256: string;
    originalVersionNo: number; sourceModel: string; release: { title: string; description: string; tags: string[] }; spec: unknown; verification: unknown };
  try { evidence = JSON.parse(await readFile(new URL('provenance.json', path), 'utf8')); }
  catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return;
    throw error;
  }
  if (evidence.provenanceKind !== 'imported_live' || !evidence.sourceJobId) throw new Error('真实生成示例来源缺失');
  const { sourceGameId: gameId, sourceVersionId: versionId, manifestSha256 } = evidence;
  const seedKey = `live-${evidence.sourceJobId}`;
  const existing = await db.pool.query(`SELECT 1 FROM games WHERE seed_key=$1 OR id=$2`, [seedKey, gameId]);
  if (existing.rowCount) return;
  const spec = gameSpecSchema.parse(evidence.spec);
  const manifestBytes = await readFile(new URL('manifest.json', path));
  const manifest = decodeManifest(manifestBytes, manifestSha256, gameId, versionId);
  const files = new Map<string, Buffer>();
  for (const item of manifest.files) {
    const contents = await readFile(new URL(item.path, path));
    if (contents.length !== item.bytes || digest(contents) !== item.sha256) throw new Error(`真实示例摘要不一致 ${item.path}`);
    files.set(item.path, contents);
  }
  const prefix = prefixFor(manifest);
  await uploadBundle(objects, { files, manifest, manifestBytes, manifestHash: manifestSha256, prefix });
  await db.tx(async client => {
    const { rows: [owner] } = await client.query<{ id: string }>(`SELECT id FROM users WHERE email_norm='editor@arcadeforge.invalid'`);
    const created = await client.query(`INSERT INTO games(id,owner_id,title,description,tags,seed_key) VALUES ($1,$2,$3,$4,$5::jsonb,$6)
      ON CONFLICT DO NOTHING`, [gameId, owner.id, evidence.release.title, evidence.release.description, json(evidence.release.tags), seedKey]);
    if (!created.rowCount) return;
    await client.query(`INSERT INTO game_versions(id,game_id,version_no,status,artifact_prefix,manifest_sha256,manifest_json,game_spec,verification_summary,provenance_kind,provenance_json,released_at)
      VALUES ($1,$2,$3,'ready',$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,'imported_live',$9::jsonb,now())`,
    [versionId, gameId, evidence.originalVersionNo, prefix, manifestSha256, json(manifest), json(spec), json(evidence.verification), json({ sourceJobId: evidence.sourceJobId, model: evidence.sourceModel })]);
    await client.query(`UPDATE games SET published_version_id=$2,status='published',revision=1,published_at=now() WHERE id=$1`, [gameId, versionId]);
  });
}
