import { WEEK_SECONDS, type LinkedInSearchFilters } from '../src/domain/jobHunt/searchFilters';

/**
 * Pure parts of `pnpm --filter @six7swe/backend linkedin:filters` (no browser): the search
 * variants, how two result sets compare, how a job page is checked against a filter, and the
 * verdict per filter. See docs/linkedin-logged-out-filters.md.
 */

export type FilterParam = 'f_VJ' | 'f_E' | 'f_WT' | 'f_JT' | 'f_TPR';

export interface FilterVariant {
  /** The URL parameter this variant adds to (or narrows from) the baseline. */
  param: FilterParam;
  /** What the variant asks for, for the report. */
  description: string;
  filters: LinkedInSearchFilters;
}

/**
 * The baseline: past week, no experience level, employment type or workplace type, not
 * verified-only. `buildLinkedInJobListUrl` then sends only `f_TPR` of the filter parameters.
 */
export const BASELINE_FILTERS: LinkedInSearchFilters = {
  postedWithinSeconds: WEEK_SECONDS,
  experienceLevels: [],
  jobTypes: [],
  workplaceTypes: [],
  verifiedOnly: false,
};

/** One hour: the `f_TPR` variant, narrow enough that a week of results should shrink. */
export const NARROW_WINDOW_SECONDS = 60 * 60;

/**
 * One variant per filter, each the baseline plus a single value. Values are chosen so an
 * honoured filter visibly changes the results of a broad search: internships and contract roles
 * are a small share of "Software Engineer" postings, and so are postings from the last hour.
 */
export const FILTER_VARIANTS: readonly FilterVariant[] = [
  {
    param: 'f_VJ',
    description: 'f_VJ=true (verified jobs only)',
    filters: { ...BASELINE_FILTERS, verifiedOnly: true },
  },
  {
    param: 'f_E',
    description: 'f_E=1 (internship level)',
    filters: { ...BASELINE_FILTERS, experienceLevels: ['1'] },
  },
  {
    param: 'f_WT',
    description: 'f_WT=2 (remote)',
    filters: { ...BASELINE_FILTERS, workplaceTypes: ['2'] },
  },
  {
    param: 'f_JT',
    description: 'f_JT=C (contract)',
    filters: { ...BASELINE_FILTERS, jobTypes: ['C'] },
  },
  {
    param: 'f_TPR',
    description: 'f_TPR=r3600 (past hour, baseline is past week)',
    filters: { ...BASELINE_FILTERS, postedWithinSeconds: NARROW_WINDOW_SECONDS },
  },
];

export interface IdComparison {
  baselineCount: number;
  variantCount: number;
  shared: number;
  /** |A ∩ B| / |A ∪ B|; 1 when both are empty. */
  jaccard: number;
}

export function compareIds(baseline: readonly string[], variant: readonly string[]): IdComparison {
  const a = new Set(baseline);
  const b = new Set(variant);
  let shared = 0;
  for (const id of b) if (a.has(id)) shared += 1;
  const union = a.size + b.size - shared;
  return {
    baselineCount: a.size,
    variantCount: b.size,
    shared,
    jaccard: union === 0 ? 1 : shared / union,
  };
}

/** What a logged-out job page shows, as far as the filters are concerned. */
export interface JobPageFacts {
  /** "Seniority level", "Employment type" and so on, from the criteria list. */
  criteria: Record<string, string>;
  /** The top card's location line. */
  location: string;
  title: string;
  /** e.g. "3 hours ago". */
  postedAgo: string;
  /** True when the top card shows a verification badge or the word "verified". */
  verifiedShown: boolean;
  /** Length of the page's visible text (`innerText`, so scripts do not count). */
  bodyTextLength: number;
}

/**
 * match: the page shows the filter's value; mismatch: it shows another; unknown: not shown;
 * unreadable: the page was not a job page (closed or removed posting) and was skipped.
 */
export type FactMatch = 'match' | 'mismatch' | 'unknown' | 'unreadable';

/**
 * Filters whose job pages can show a match but never a mismatch (no workplace field, no
 * "unverified" marker), so "most pages that show a value match" proves nothing for them.
 */
export const CANNOT_CONTRADICT: ReadonlySet<FilterParam> = new Set<FilterParam>(['f_WT', 'f_VJ']);

const AGO = /(\d+)\s+(second|minute|hour|day|week|month|year)s?\s+ago/i;
const UNIT_SECONDS: Readonly<Record<string, number>> = {
  second: 1,
  minute: 60,
  hour: 60 * 60,
  day: 24 * 60 * 60,
  week: 7 * 24 * 60 * 60,
  month: 30 * 24 * 60 * 60,
  year: 365 * 24 * 60 * 60,
};

/** "3 hours ago" -> 10800; null when the text is not a relative time. */
export function parsePostedAgoSeconds(text: string): number | null {
  const match = AGO.exec(text);
  if (!match?.[1] || !match[2]) return null;
  const unit = UNIT_SECONDS[match[2].toLowerCase()];
  return unit === undefined ? null : Number(match[1]) * unit;
}

/**
 * Whether one job page matches the variant's filter. The page's relative time is rounded down,
 * and the job may have been posted a while before the search, so `f_TPR` allows one more unit
 * of slack ("1 hour ago" or "59 minutes ago" both match a one-hour window).
 */
export function matchFacts(param: FilterParam, facts: JobPageFacts): FactMatch {
  switch (param) {
    case 'f_E': {
      const level = facts.criteria['Seniority level'];
      if (!level) return 'unknown';
      return /internship/i.test(level) ? 'match' : 'mismatch';
    }
    case 'f_JT': {
      const type = facts.criteria['Employment type'];
      if (!type) return 'unknown';
      return /contract/i.test(type) ? 'match' : 'mismatch';
    }
    case 'f_WT': {
      // Logged-out pages have no workplace field; "Remote" in the location or title is the only
      // sign, and its absence proves nothing.
      return /\bremote\b/i.test(`${facts.location} ${facts.title}`) ? 'match' : 'unknown';
    }
    case 'f_TPR': {
      const seconds = parsePostedAgoSeconds(facts.postedAgo);
      if (seconds === null) return 'unknown';
      return seconds <= 2 * NARROW_WINDOW_SECONDS ? 'match' : 'mismatch';
    }
    case 'f_VJ':
      return facts.verifiedShown ? 'match' : 'unknown';
  }
}

const BLOCKED_PATH = /^\/(?:authwall|checkpoint|uas\/login|login|signup)(?:[/?#]|$)/i;
/**
 * LinkedIn's own wall titles only ("Sign Up | LinkedIn", "Log In or Sign Up | LinkedIn",
 * "LinkedIn: Log In or Sign Up", "Security Verification | LinkedIn", "LinkedIn Login, Sign in |
 * LinkedIn"), so a posting titled "Login Engineer | Acme" is not mistaken for one.
 */
const BLOCKED_TITLE =
  /^\s*(?:(?:sign\s?up|sign\s?in|log\s?in(?: or sign\s?up)?|security verification|linkedin login, sign in)\s*\|\s*linkedin|linkedin:\s*log\s?in or sign\s?up)\s*$/i;

/** True when LinkedIn served a sign-in wall instead of a job page. */
export function isBlockedPage(url: string, title: string): boolean {
  let pathname = url;
  try {
    pathname = new URL(url).pathname;
  } catch {
    // Not a URL: test the raw string.
  }
  return BLOCKED_PATH.test(pathname) || BLOCKED_TITLE.test(title);
}

/** Below this much visible text a page is a challenge, not a posting (closed ones say why). */
export const CHALLENGE_MAX_TEXT = 200;

const JOB_VIEW_PATH = /^\/jobs\/view\//i;

/**
 * What a loaded job page is:
 * - `blocked`: a sign-in wall, or a page with no job title or criteria that also looks like a
 *   challenge (it left `/jobs/view/`, or has almost no visible text, like the script challenge
 *   with its meta refresh). The check stops.
 * - `unreadable`: no job title or criteria but a real page at the job's URL, e.g. a closed or
 *   removed posting. It is skipped.
 * - `job`: a readable posting.
 */
export function classifyJobPage(
  url: string,
  title: string,
  facts: JobPageFacts,
): 'job' | 'blocked' | 'unreadable' {
  if (isBlockedPage(url, title)) return 'blocked';
  if (facts.title !== '' || Object.keys(facts.criteria).length > 0) return 'job';
  let pathname = url;
  try {
    pathname = new URL(url).pathname;
  } catch {
    // Not a URL: test the raw string.
  }
  if (!JOB_VIEW_PATH.test(pathname) || facts.bodyTextLength < CHALLENGE_MAX_TEXT) return 'blocked';
  return 'unreadable';
}

export type SearchOutcome = { ok: true; ids: string[] } | { ok: false; error: string };

export interface RunResult {
  baseline: SearchOutcome;
  variants: Partial<Record<FilterParam, SearchOutcome>>;
}

export type Verdict = 'honoured' | 'ignored' | 'inconclusive';

export interface FilterVerdict {
  param: FilterParam;
  verdict: Verdict;
  reason: string;
}

/** Runs needed for a verdict: one baseline-vs-baseline comparison measures the noise. */
export const MIN_RUNS = 2;

/** How far a variant's overlap with the baseline must fall below the noise floor to count. */
const SIGNIFICANT_DROP = 0.2;

/**
 * Whether the variant's job pages were read: `complete` (all asked for were read),
 * `not-requested` (`--details 0`), or `stopped` (a block ended the check before they were).
 */
export type DetailsStatus = 'complete' | 'not-requested' | 'stopped';

/** Matching pages a filter in {@link CANNOT_CONTRADICT} needs before it can be honoured. */
export const MIN_UNCONTRADICTABLE_MATCHES = 2;

/**
 * A filter's verdict from every run and the job pages checked.
 *
 * Needs every run asked for, at least {@link MIN_RUNS}, with no blocked search; otherwise
 * inconclusive. The noise floor is how much the baselines of different runs overlap. A variant
 * whose overlap with its run's baseline stays within {@link SIGNIFICANT_DROP} of that floor in any
 * run changed nothing: ignored, which needs no job pages. One that falls well below it in every
 * run changed the results, and is honoured only with job-page evidence:
 * - most filters: at least one page shows a match and most pages that show a value match;
 * - {@link CANNOT_CONTRADICT} filters: at least {@link MIN_UNCONTRADICTABLE_MATCHES} matches,
 *   and more than half of the readable pages match.
 * Otherwise it is inconclusive ("results changed, unconfirmed"), and so is a changed result
 * whose pages a block stopped the check before reading. Unreadable pages are left out.
 */
export function verdictFor(
  param: FilterParam,
  runs: readonly RunResult[],
  matches: readonly FactMatch[],
  details: DetailsStatus,
  expectedRuns: number = runs.length,
): FilterVerdict {
  const inconclusive = (reason: string): FilterVerdict => ({
    param,
    verdict: 'inconclusive',
    reason,
  });
  const blocked = runs.find((run) => !run.baseline.ok || !run.variants[param]?.ok);
  if (runs.length === 0 || runs.length < expectedRuns || blocked) {
    return inconclusive('a search was blocked or did not run');
  }
  if (runs.length < MIN_RUNS) {
    return inconclusive(`needs at least ${MIN_RUNS} runs to measure the noise floor`);
  }

  const baselines = runs.map((run) => (run.baseline as { ok: true; ids: string[] }).ids);
  if (baselines.every((ids) => ids.length === 0)) {
    return inconclusive('the baseline returned no jobs');
  }
  let floor = 1;
  for (let i = 1; i < baselines.length; i++) {
    floor = Math.min(floor, compareIds(baselines[0] ?? [], baselines[i] ?? []).jaccard);
  }

  const variantIds = runs.map((run) => (run.variants[param] as { ok: true; ids: string[] }).ids);
  const overlaps = variantIds.map((ids, i) => compareIds(baselines[i] ?? [], ids).jaccard);
  const empty = variantIds.flatMap((ids, i) => (ids.length === 0 ? [i + 1] : []));
  const emptyNote =
    empty.length > 0 ? `; the variant returned no jobs in run ${empty.join(', ')}` : '';
  const ids = `overlap ${overlaps.map((o) => o.toFixed(2)).join(', ')} vs noise floor ${floor.toFixed(2)}${emptyNote}`;

  if (Math.max(...overlaps) > floor - SIGNIFICANT_DROP) {
    return { param, verdict: 'ignored', reason: `results barely change: ${ids}` };
  }
  if (details === 'stopped') {
    return inconclusive(`results changed, but the check stopped before its job pages: ${ids}`);
  }

  const readable = matches.filter((m) => m !== 'unreadable');
  const shown = readable.filter((m) => m !== 'unknown');
  const matched = shown.filter((m) => m === 'match').length;
  const numbers = `${ids}; ${matched} of ${readable.length} readable job pages match, ${shown.length} show the value`;

  if (CANNOT_CONTRADICT.has(param)) {
    if (matched < MIN_UNCONTRADICTABLE_MATCHES || matched * 2 <= readable.length) {
      return inconclusive(
        `results changed, unconfirmed: pages cannot contradict this filter, so it needs ` +
          `${MIN_UNCONTRADICTABLE_MATCHES}+ matches and a majority of readable pages: ${numbers}`,
      );
    }
    return { param, verdict: 'honoured', reason: `results change: ${numbers}` };
  }
  if (matched === 0) {
    return inconclusive(`results changed, unconfirmed: no job page shows a match: ${numbers}`);
  }
  if (matched / shown.length < 0.5) {
    return inconclusive(`results change but most job pages contradict the filter: ${numbers}`);
  }
  return { param, verdict: 'honoured', reason: `results change: ${numbers}` };
}

export interface Args {
  keywords: string[];
  geoId: string;
  runs: number;
  details: number;
  delayMs: number;
  only: FilterParam[];
  out: string | null;
}

const PARAMS: readonly FilterParam[] = FILTER_VARIANTS.map((variant) => variant.param);

function positiveInt(flag: string, value: string | undefined, min: number): number {
  const parsed = Number(value);
  if (!value || !Number.isInteger(parsed) || parsed < min) {
    throw new Error(`${flag} requires an integer >= ${min}, got "${value ?? ''}"`);
  }
  return parsed;
}

/**
 * The command line. A leading `--` (as `pnpm run script -- --runs 2` passes it) is skipped. At
 * least two runs are required: the noise floor is how much two baselines differ.
 */
export function parseArgs(argv: readonly string[]): Args {
  const args: Args = {
    keywords: [],
    geoId: '105149290',
    runs: 2,
    details: 5,
    delayMs: 8000,
    only: [],
    out: null,
  };
  for (let i = argv[0] === '--' ? 1 : 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = argv[i + 1];
    switch (arg) {
      case '--keyword':
        if (!value) throw new Error('--keyword requires a value');
        args.keywords.push(value);
        break;
      case '--geo':
        if (!value) throw new Error('--geo requires a value');
        args.geoId = value;
        break;
      case '--runs':
        args.runs = positiveInt(arg, value, MIN_RUNS);
        break;
      case '--details':
        args.details = positiveInt(arg, value, 0);
        break;
      case '--delay-ms':
        // Never faster than 3 s between page loads.
        args.delayMs = positiveInt(arg, value, 3000);
        break;
      case '--only':
        if (!PARAMS.includes(value as FilterParam)) {
          throw new Error(`--only must be one of ${PARAMS.join(', ')}, got "${value ?? ''}"`);
        }
        args.only.push(value as FilterParam);
        break;
      case '--out':
        if (!value) throw new Error('--out requires a file path');
        args.out = value;
        break;
      default:
        throw new Error(`Unknown argument "${arg}"`);
    }
    i += 1;
  }
  if (args.keywords.length === 0) args.keywords.push('Software Engineer');
  return args;
}
