import { MAX_RETRIEVE_QUERY_CHARS } from '@six7swe/knowledge-types';
import { chatCompletion } from '../minimaxService';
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
 * The extraction is an optimisation, never a dependency: on any failure, or
 * after `REQUIREMENTS_TIMEOUT_MS`, the caller falls back to the plain cut
 * (`toRetrieveQuery`) and a warning is logged. The model's answer is
 * untrusted text: it is cleaned and capped, and only ever used as a search
 * query.
 */

/** How long retrieval may wait for the extraction before using the plain cut. */
export const REQUIREMENTS_TIMEOUT_MS = 3_000;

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
 * The model's answer as query text: control characters dropped, runs of
 * blank space folded, and capped at the query limit. Empty when nothing is
 * left.
 */
export function cleanRequirements(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[^\S\n]+/gu, ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, (char) => (char === '\n' ? char : ''))
    .replace(/ *\n\s*/g, '\n')
    .trim()
    .slice(0, MAX_RETRIEVE_QUERY_CHARS);
}

class RequirementsTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Requirements extraction did not finish within ${timeoutMs} ms`);
    this.name = 'RequirementsTimeoutError';
  }
}

/** Resolves with `work`, or rejects once `timeoutMs` passes, whichever comes first. */
function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new RequirementsTimeoutError(timeoutMs)), timeoutMs);
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

export interface RoleRequirementsExtractorOptions {
  /** The model call; `extractRoleRequirements` by default. */
  complete?: RequirementsCompletion;
  timeoutMs?: number;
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
  const timeoutMs = options.timeoutMs ?? REQUIREMENTS_TIMEOUT_MS;
  const maxEntries = options.cacheEntries ?? 0;
  const now = options.now ?? Date.now;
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
      if (fitsRetrieveQuery(posting, prefixChars)) return null;

      const key = hashData(posting);
      const hit = cache.get(key);
      if (hit !== undefined) {
        remember(key, hit);
        return hit;
      }

      const started = now();
      try {
        const text = cleanRequirements(
          await withTimeout(complete(posting, { timeoutMs }), timeoutMs),
        );
        if (!text) throw new Error('The extraction was empty');
        log?.info?.(
          {
            source: 'requirements',
            durationMs: now() - started,
            postingChars: posting.length,
            requirementsChars: text.length,
          },
          'Role requirements extracted for the retrieval query',
        );
        remember(key, text);
        return text;
      } catch (error) {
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
