/**
 * How far a LinkedIn search reads past its first batch of results (#351).
 * Every extra batch is another request to LinkedIn, so the limit stays small.
 */

/** Extra batches after the first search page when `LINKEDIN_MAX_EXTRA_BATCHES` is unset. */
export const DEFAULT_MAX_EXTRA_BATCHES = 5;

/**
 * The most extra batches the variable may ask for: with the first page, 25
 * batches of 10, about the 250 results the owner reads in a manual search.
 */
export const MAX_EXTRA_BATCHES_CEILING = 24;

/** Pause before each extra batch, so the requests are not fired back to back. */
export const BATCH_PAUSE_MS = 2_500;

export interface LinkedInSearchConfig {
  /** Batches to load after the first page; 0 reads the first page only. */
  maxExtraBatches: number;
  pauseMs: number;
}

/**
 * Reads `LINKEDIN_MAX_EXTRA_BATCHES`: digits only. Anything else falls back to the
 * default, reported through `warn`.
 */
export function loadLinkedInSearchConfig(
  env: Record<string, string | undefined> = process.env,
  warn: (message: string) => void = (message) => console.warn(message),
): LinkedInSearchConfig {
  const raw = env.LINKEDIN_MAX_EXTRA_BATCHES?.trim();
  let maxExtraBatches = DEFAULT_MAX_EXTRA_BATCHES;
  if (raw) {
    if (/^\d+$/.test(raw)) {
      maxExtraBatches = Math.min(Number(raw), MAX_EXTRA_BATCHES_CEILING);
    } else {
      warn(
        `LINKEDIN_MAX_EXTRA_BATCHES must be a whole number, 0 or more; using ${DEFAULT_MAX_EXTRA_BATCHES}`,
      );
    }
  }
  return { maxExtraBatches, pauseMs: BATCH_PAUSE_MS };
}
