import { MAX_RETRIEVE_QUERY_CHARS } from '@six7swe/knowledge-types';
import { chatCompletion, MiniMaxApiError, MiniMaxEmptyAnswerError } from '../minimaxService';
import { JOB_POSTING_TAG, untrusted } from '../jobHunt/profileContext';
import { hashData } from '../../util';
import { ROLE_REQUIREMENTS_SYSTEM_PROMPT } from './prompts/roleRequirements';

/**
 * The retrieval query for a long job posting (#294).
 *
 * Retrieval takes at most `MAX_RETRIEVE_QUERY_CHARS` of query, and postings
 * often open with company boilerplate, so a plain cut can drop the role's
 * requirements altogether. For a posting longer than the limit, one small
 * MiniMax call extracts the requirements and responsibilities, and that text
 * becomes the query. A posting that fits is used as it is, with no call.
 *
 * The extraction is an optimisation, never a dependency: on any failure,
 * including the caller's own deadline (each caller sets it: fitcheck 8 s, the
 * job hunter 30 s), the caller falls back to the plain cut (`toRetrieveQuery`) and a warning is
 * logged; after an outage (not an empty answer) no call is made for
 * `REQUIREMENTS_FAILURE_COOLDOWN_MS`. The model's answer is
 * untrusted text: it is cleaned and capped, and only ever used as a search
 * query.
 */

/** How long fitcheck, which a person waits on, may wait before using the plain cut. */
export const FITCHECK_REQUIREMENTS_TIMEOUT_MS = 8_000;

/** The job hunter runs in the background, so it can wait for the extraction. */
export const JOB_REQUIREMENTS_TIMEOUT_MS = 30_000;

/**
 * Completion budget: about 300 tokens of answer plus a low-effort reasoning
 * pass, which MiniMax takes from the same budget.
 */
const REQUIREMENTS_MAX_TOKENS = 512;

/** Postings remembered by the fitcheck cache. */
export const REQUIREMENTS_CACHE_ENTRIES = 100;

/** The model call: the posting in, the requirements text out. Injected so tests stub it. */
export type RequirementsCompletion = (
  description: string,
  options: { timeoutMs: number },
) => Promise<string>;

/** One MiniMax call that extracts a posting's requirements as plain text. */
export const extractRoleRequirements: RequirementsCompletion = (description, options) =>
  chatCompletion(
    [
      { role: 'system', content: ROLE_REQUIREMENTS_SYSTEM_PROMPT },
      { role: 'user', content: untrusted(JOB_POSTING_TAG, description) },
    ],
    {
      max_tokens: REQUIREMENTS_MAX_TOKENS,
      reasoning_effort: 'low',
      timeoutMs: options.timeoutMs,
    },
  );

/** Structural, so a Fastify logger fits and tests can pass a stub; durations go to `info`. */
export interface RequirementsLogger {
  info?(obj: Record<string, unknown>, msg: string): void;
  warn(obj: Record<string, unknown>, msg: string): void;
}

export interface ExtractOptions {
  log?: RequirementsLogger;
  /**
   * Characters the caller puts in front of the description in its query
   * (the job title and a newline), so "fits" means the whole query fits.
   */
  prefixChars?: number;
}

export interface RoleRequirementsExtractor {
  /**
   * The posting's requirements as query text, or null when the caller should
   * use the plain cut: the posting already fits (no call is made), or the
   * extraction failed or timed out (logged as a warning).
   */
  extract(description: string, options?: ExtractOptions): Promise<string | null>;
}

/** Whether the description, behind `prefixChars` of prefix, fits the query limit as it is. */
export function fitsRetrieveQuery(description: string, prefixChars = 0): boolean {
  return description.trim().length + prefixChars <= MAX_RETRIEVE_QUERY_CHARS;
}

/**
 * The model's answer as query text: control and format characters (other
 * than newlines) dropped, runs of blank space folded, and capped at
 * the query limit. Empty when nothing is left.
 */
export function cleanRequirements(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}]/gu, (char) => (/\s/.test(char) ? char : ''))
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n\s*/g, '\n')
    .trim()
    .slice(0, MAX_RETRIEVE_QUERY_CHARS);
}

/** After a failed extraction, long postings skip the call (plain cut) for this long. */
export const REQUIREMENTS_FAILURE_COOLDOWN_MS = 60_000;

export interface RoleRequirementsExtractorOptions {
  /** The model call; `extractRoleRequirements` by default. */
  complete?: RequirementsCompletion;
  timeoutMs?: number;
  failureCooldownMs?: number;
  /**
   * Successful extractions kept in process, by a hash of the description,
   * least recently used first out. 0 (the default) keeps none: the job
   * hunter stores its extractions on the job row instead.
   */
  cacheEntries?: number;
  now?: () => number;
}

export function createRoleRequirementsExtractor(
  options: RoleRequirementsExtractorOptions = {},
): RoleRequirementsExtractor {
  const complete = options.complete ?? extractRoleRequirements;
  const timeoutMs = options.timeoutMs ?? FITCHECK_REQUIREMENTS_TIMEOUT_MS;
  const maxEntries = options.cacheEntries ?? 0;
  const now = options.now ?? Date.now;
  const failureCooldownMs = options.failureCooldownMs ?? REQUIREMENTS_FAILURE_COOLDOWN_MS;
  let lastFailureAt: number | null = null;
  // A Map keeps insertion order; re-inserting on a hit makes it an LRU.
  const cache = new Map<string, string>();

  function remember(key: string, value: string): void {
    if (maxEntries <= 0) return;
    cache.delete(key);
    cache.set(key, value);
    while (cache.size > maxEntries) {
      const oldest = cache.keys().next();
      if (oldest.done) break;
      cache.delete(oldest.value);
    }
  }

  return {
    async extract(description, extractOptions = {}) {
      const { log, prefixChars = 0 } = extractOptions;
      const posting = description.trim();
      // Room is left for the caller's prefix, so the cut never drops the tail.
      const room = MAX_RETRIEVE_QUERY_CHARS - prefixChars;
      if (room <= 0 || fitsRetrieveQuery(posting, prefixChars)) return null;

      const key = hashData(posting);
      const hit = cache.get(key);
      if (hit !== undefined) {
        remember(key, hit);
        return hit.slice(0, room);
      }
      // An outage would otherwise add a timeout to every long posting.
      if (lastFailureAt !== null && now() - lastFailureAt < failureCooldownMs) return null;

      const started = now();
      try {
        const text = cleanRequirements(await complete(posting, { timeoutMs }));
        if (!text) throw new MiniMaxEmptyAnswerError('The extraction was empty');
        log?.info?.(
          {
            source: 'requirements',
            durationMs: now() - started,
            postingChars: posting.length,
            requirementsChars: text.length,
          },
          'Role requirements extracted for the retrieval query',
        );
        lastFailureAt = null;
        remember(key, text);
        return text.slice(0, room);
      } catch (error) {
        // Only an outage (API error or timeout) cools down; an empty or
        // out-of-tokens answer is about this posting alone.
        const outage =
          error instanceof MiniMaxApiError && !(error instanceof MiniMaxEmptyAnswerError);
        if (outage) lastFailureAt = now();
        log?.warn(
          {
            source: 'requirements',
            durationMs: now() - started,
            postingChars: posting.length,
            error: { message: error instanceof Error ? error.message : String(error) },
          },
          'Role requirements extraction failed; retrieving with the plain cut',
        );
        return null;
      }
    },
  };
}
