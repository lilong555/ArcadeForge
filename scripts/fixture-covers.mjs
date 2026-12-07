import { readFile, writeFile } from 'node:fs/promises';
import { gameSpecSchema } from '@arcadeforge/contracts';
import { makeCandidate, validateEditable } from '@arcadeforge/runtime';
import { verifyCandidate } from '../apps/verifier/dist/verify.js';

const base = new URL('../examples/fixtures/', import.meta.url);
const fixtures = JSON.parse(await readFile(new URL('catalog.json', base), 'utf8'));
for (const fixture of fixtures) {
  const spec = gameSpecSchema.parse(fixture.spec);
  const game = await readFile(new URL(fixture.file, base));
  const files = new Map([['game.js', game]]);
  const checked = validateEditable(files);
  if (!checked.passed) throw new Error(JSON.stringify(checked.errors));
  const candidate = await makeCandidate(fixture.gameId, fixture.versionId, spec, files);
  const report = await verifyCandidate({ ...fixture, files: candidate.files, candidateHash: candidate.hash,
    viewport: spec.viewport, actions: spec.testActions }, true);
  console.log(JSON.stringify({ fixture: fixture.key, passed: report.passed, checks: report.checks, errors: report.errors, candidateHash: report.candidateHash }));
  if (!report.passed) process.exitCode = 1;
  else await writeFile(new URL(fixture.cover, base), Buffer.from(report.afterActionPngBase64, 'base64'));
}
