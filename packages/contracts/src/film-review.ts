import { z } from 'zod';
import { filmClipSchema } from './crew-film.js';

export const filmReviewRequestSchema = z.strictObject({ clips: z.array(filmClipSchema).min(1).max(32) })
  .refine(value => value.clips.reduce((sum, clip) => sum + clip.elements.length, 0) <= 900, '影片元素预算已用尽');
export const filmReviewSchema = z.strictObject({
  passed: z.boolean(), durationMs: z.number().nonnegative(), samples: z.number().int().nonnegative(),
  issues: z.array(z.object({ code: z.string().max(80), ids: z.array(z.string().max(48)).max(2), detail: z.unknown(), at: z.number().optional() })).max(16),
});
export type FilmReview = z.infer<typeof filmReviewSchema>;
