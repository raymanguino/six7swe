/**
 * How far a LinkedIn search reads past its first batch of results (#351).
 * Every extra batch is another request to LinkedIn, so the limit stays small.
 */

/** Extra batches after the first search page when `LINKEDIN_MAX_EXTRA_BATCHES` is unset. */
export const DEFAULT_MAX_EXTRA_BATCHES = 5;

/** The most extra batches the variable may ask for. */
export const MAX_EXTRA_BATCHES_CEILING = 20;

/** Pause before each extra batch, so the requests are not fired back to back. */
export const BATCH_PAUSE_MS = 2_500;

export interface LinkedInSearchConfig {
  /** Batches to load after the first page; 0 reads the first page only. */
  maxExtraBatches: number;
  pauseMs: number;
}

/** Reads `LINKEDIN_MAX_EXTRA_BATCHES`; an invalid value falls back to the default. */
export function loadLinkedInSearchConfig(
  env: Record<string, string | undefined> = process.env,
): LinkedInSearchConfig {
  const raw = env.LINKEDIN_MAX_EXTRA_BATCHES?.trim();
  let maxExtraBatches = DEFAULT_MAX_EXTRA_BATCHES;
  if (raw) {
    const value = Number(raw);
    if (Number.isInteger(value) && value >= 0) {
      maxExtraBatches = Math.min(value, MAX_EXTRA_BATCHES_CEILING);
    }
  }
  return { maxExtraBatches, pauseMs: BATCH_PAUSE_MS };
}
