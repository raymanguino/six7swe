import type { JobInput } from '../../../db/api/job';
import { classifySearchPage, unreadableCardsMessage, type SearchPageSnapshot } from './searchPage';

type SearchJob = Partial<JobInput>;

/** What one "See more jobs" request came back with. */
export type MoreBatch =
  | { kind: 'jobs'; jobs: Array<SearchJob>; cards: number }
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
 *
 * A first page with no cards (a no-results page) has nothing to continue from,
 * so it ends as `empty` at once, without a pause or a "See more" request.
 */
export async function collectSearchBatches(options: {
  firstBatch: Array<SearchJob>;
  /** Cards on the first page, including any that could not be read; default: the jobs read. */
  firstBatchCards?: number;
  fetchMore: (start: number) => Promise<MoreBatch>;
  maxExtraBatches: number;
  pauseMs: number;
  sleep: (ms: number) => Promise<void>;
}): Promise<CollectedSearchResults> {
  const {
    firstBatch,
    firstBatchCards = firstBatch.length,
    fetchMore,
    maxExtraBatches,
    pauseMs,
    sleep,
  } = options;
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
  if (firstBatchCards === 0) return { jobs, extraBatches: 0, endedBecause: 'empty' };
  let start = firstBatchCards;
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
    start += Math.max(batch.cards, batch.jobs.length);
    if (add(batch.jobs) === 0) {
      return { jobs, extraBatches, endedBecause: 'duplicates' };
    }
  }
  return { jobs, extraBatches, endedBecause: 'limit' };
}

/** Result cards in the HTML, readable or not: what `start` counts. */
export function countBaseCards(html: string): number {
  let count = 0;
  for (const match of html.matchAll(/class="([^"]*)"/g)) {
    if (match[1].split(/\s+/).includes('base-card')) count++;
  }
  return count;
}

/**
 * Sorts the page a guest-endpoint request served: the first page and every
 * "See more jobs" batch. The response is a bare fragment, so an empty body is
 * the end of the results (on the first page, no results), not a failure; a
 * 4xx/5xx status (a throttled request often has an empty body; a 429 is named
 * as a rate limit), sign-in wall, challenge or unrecognised page stops loading.
 */
export function classifyMoreBatch(
  snapshot: SearchPageSnapshot,
  status?: number,
): { kind: 'cards' } | { kind: 'empty' } | { kind: 'stopped'; reason: string } {
  if (status === 429) return { kind: 'stopped', reason: 'rate limited (HTTP 429)' };
  if (status !== undefined && status >= 400) return { kind: 'stopped', reason: `HTTP ${status}` };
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

/**
 * The outcome of a page classified as cards, once the scraper has read it.
 * Cards that yield no job are unreadable (a changed layout), which is a stop
 * with a reason like the first page's, not the end of the results.
 */
export function moreBatchFromJobs(snapshot: SearchPageSnapshot, jobs: Array<SearchJob>): MoreBatch {
  return jobs.length > 0
    ? { kind: 'jobs', jobs, cards: countBaseCards(snapshot.html) }
    : { kind: 'stopped', reason: unreadableCardsMessage(snapshot) };
}
