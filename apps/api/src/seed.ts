import { readFile } from 'node:fs/promises';
import { assetPath, editablePath, gameSpecSchema, limits } from '@arcadeforge/contracts';
import { json } from '@arcadeforge/db';
import { decodeManifest, digest, makeCandidate, packageBundle, prefixFor, uploadBundle, validateEditable } from '@arcadeforge/runtime';
import type { Services } from './context.js';

interface Fixture { key: string; gameId: string; versionId: string; previousVersionIds: string[]; file: string; cover: string; tags: string[]; spec: unknown }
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

export async function upgradeSeedDisplay({ db, objects }: Services) {
  const fixtures = JSON.parse(await readFile(new URL('catalog.json', fixturePath), 'utf8')) as Fixture[];
  const displayUpgrades = fixtures.map(fixture => ({ seedKey: fixture.key, previous: fixture.previousVersionIds, version: fixture.versionId }));
  displayUpgrades.push({ seedKey: 'live-ed3298d6-d9f6-4384-9d6f-6e72a11216f9', previous: ['cbc855f6-b7ef-4343-9971-c37e746fa051', '425b0579-8de1-4f73-8213-e8a9ae795038', 'fed572f4-dc59-4924-b81f-0424202233f5', '067d1c43-5af1-45c4-85ab-d9ef49f66107'], version: '3912da5f-db7b-48c2-b310-4b4c3e5ed9f9' });
  for (const { seedKey, previous, version } of displayUpgrades) {
    const { rows: [source] } = await db.pool.query<{
      id: string; game_id: string; game_spec: unknown; artifact_prefix: string; manifest_sha256: string; provenance_kind: string; provenance_json: object;
    }>(`SELECT v.id,v.game_id,v.game_spec,v.artifact_prefix,v.manifest_sha256,v.provenance_kind,v.provenance_json
      FROM games g JOIN game_versions v ON v.game_id=g.id AND v.id=g.published_version_id
      WHERE g.seed_key=$1 AND g.status='published' AND v.id=ANY($2::uuid[]) AND v.status='ready' AND v.released_at IS NOT NULL AND v.revoked_at IS NULL`, [seedKey, previous]);
    if (!source) continue;
    const base = source.id;
    const spec = gameSpecSchema.parse(source.game_spec);
    const manifestBytes = await objects.get(`${source.artifact_prefix}manifest.json`, limits.manifestBytes);
    const manifest = decodeManifest(manifestBytes, source.manifest_sha256, source.game_id, base);
    if (source.artifact_prefix !== prefixFor(manifest)) throw new Error(`示例 ${seedKey} 对象前缀不一致`);
    const files = new Map<string, Buffer>();
    for (const file of manifest.files) {
      if (file.path !== manifest.cover && !editablePath.test(file.path) && !assetPath.test(file.path)) continue;
      const bytes = await objects.get(`${source.artifact_prefix}${file.path}`, file.bytes);
      if (bytes.length !== file.bytes || digest(bytes) !== file.sha256) throw new Error(`示例 ${seedKey} 文件摘要不一致`);
      files.set(file.path, bytes);
    }
    const cover = files.get(manifest.cover)!;
    files.delete(manifest.cover);
    const candidate = await makeCandidate(source.game_id, version, spec, files);
    const bundle = packageBundle(source.game_id, version, spec, candidate.files, cover);
    await uploadBundle(objects, bundle);
    await db.tx(async client => {
      const current = await client.query(`SELECT 1 FROM games WHERE id=$1 AND published_version_id=$2 AND status='published' FOR UPDATE`, [source.game_id, base]);
      if (!current.rowCount) return;
      await client.query(`INSERT INTO game_versions(id,game_id,version_no,base_version_id,status,artifact_prefix,manifest_sha256,manifest_json,game_spec,provenance_kind,provenance_json,released_at)
        SELECT $1,$2,COALESCE(MAX(version_no),0)+1,$3,'ready',$4,$5,$6::jsonb,$7::jsonb,$8,$9::jsonb,now()
        FROM game_versions WHERE game_id=$2`,
      [version, source.game_id, base, bundle.prefix, bundle.manifestHash, json(bundle.manifest), json(spec), source.provenance_kind,
        json({ ...source.provenance_json, sourceVersionId: base, displayUpgrade: 'terminal_keyboard_and_pointer_restart' })]);
      await client.query('UPDATE games SET published_version_id=$2,revision=revision+1 WHERE id=$1', [source.game_id, version]);
    });
  }
}
