import type { JobInput } from '../../../db/api/job';
import { classifySearchPage, type SearchPageSnapshot } from './searchPage';

type SearchJob = Partial<JobInput>;

/** What one "See more jobs" request came back with. */
export type MoreBatch =
  | { kind: 'jobs'; jobs: Array<SearchJob> }
  | { kind: 'empty' }
  | { kind: 'stopped'; reason: string };

export interface CollectedSearchResults {
  jobs: Array<SearchJob>;
  /** Extra batches that returned cards. */
  extraBatches: number;
  /** Why loading ended. */
  endedBecause: 'limit' | 'empty' | 'duplicates' | 'stopped';
  /** Set when `endedBecause` is `stopped`: the sign-in wall, challenge or error. */
  stopReason?: string;
}

/**
 * Reads the first search page's cards, then loads further batches while they keep
 * returning new jobs. Pure (no browser): `fetchMore` does the request.
 *
 * `start` steps by the number of cards each request actually returned, so the
 * next request begins where the last one ended, whatever the batch size is.
 * A batch that adds no job id not seen before ends the loop, so a page that
 * ignores `start` cannot repeat forever.
 */
export async function collectSearchBatches(options: {
  firstBatch: Array<SearchJob>;
  fetchMore: (start: number) => Promise<MoreBatch>;
  maxExtraBatches: number;
  pauseMs: number;
  sleep: (ms: number) => Promise<void>;
}): Promise<CollectedSearchResults> {
  const { firstBatch, fetchMore, maxExtraBatches, pauseMs, sleep } = options;
  const seen = new Set<string>();
  const jobs: Array<SearchJob> = [];
  const add = (batch: Array<SearchJob>): number => {
    let added = 0;
    for (const job of batch) {
      const id = job.source_job_id;
      if (id) {
        if (seen.has(id)) continue;
        seen.add(id);
      }
      jobs.push(job);
      added++;
    }
    return added;
  };

  add(firstBatch);
  let start = firstBatch.length;
  let extraBatches = 0;

  for (let i = 0; i < maxExtraBatches; i++) {
    await sleep(pauseMs);
    const batch = await fetchMore(start);
    if (batch.kind === 'stopped') {
      return { jobs, extraBatches, endedBecause: 'stopped', stopReason: batch.reason };
    }
    if (batch.kind === 'empty' || batch.jobs.length === 0) {
      return { jobs, extraBatches, endedBecause: 'empty' };
    }
    extraBatches++;
    start += batch.jobs.length;
    if (add(batch.jobs) === 0) {
      return { jobs, extraBatches, endedBecause: 'duplicates' };
    }
  }
  return { jobs, extraBatches, endedBecause: 'limit' };
}

/**
 * Sorts the page a "See more jobs" request served. The response is a bare
 * fragment, so an empty body is the end of the results, not a failure; a
 * sign-in wall, challenge or unrecognised page stops loading.
 */
export function classifyMoreBatch(
  snapshot: SearchPageSnapshot,
): { kind: 'cards' } | { kind: 'empty' } | { kind: 'stopped'; reason: string } {
  const outcome = classifySearchPage(snapshot);
  if (outcome.kind === 'cards') return { kind: 'cards' };
  if (outcome.kind === 'no-results') return { kind: 'empty' };
  if (outcome.kind === 'unknown') {
    return outcome.excerpt === ''
      ? { kind: 'empty' }
      : { kind: 'stopped', reason: `unrecognised page: ${outcome.excerpt}` };
  }
  return { kind: 'stopped', reason: outcome.reason };
}
