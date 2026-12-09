import { filmReviewSchema } from '@arcadeforge/contracts';
import type { FilmClip, FilmReview, FilmReviewMember } from '@arcadeforge/contracts';
import { WorkError } from './model.js';
import { withVerifier } from './verifier-queue.js';

export type { FilmReview } from '@arcadeforge/contracts';
export type FilmReviewer = (clips: FilmClip[], signal: AbortSignal, requiredMembers?: FilmReviewMember[]) => Promise<FilmReview>;
export const inspectFilm: FilmReviewer = (clips, signal, requiredMembers = []) => withVerifier(async () => {
  signal.throwIfAborted();
  const url = new URL('/verify-film', process.env.VERIFIER_URL);
  const response = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clips, requiredMembers }) });
  if (!response.ok) throw new WorkError('film_review_unavailable', `影片审片服务返回 HTTP ${response.status}`);
  const result = filmReviewSchema.parse(await response.json());
  if (result.passed !== (result.issues.length === 0)) throw new WorkError('film_review_invalid', '影片审片结果无效');
  return result;
});
