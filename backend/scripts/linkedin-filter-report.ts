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
}

/** match: the page shows the filter's value; mismatch: it shows another; unknown: not shown. */
export type FactMatch = 'match' | 'mismatch' | 'unknown';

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
const BLOCKED_TITLE = /^\s*(?:sign\s?up|sign\s?in|log\s?in|security verification)\b/i;

/** True when LinkedIn served a sign-in wall or challenge instead of a job page. */
export function isBlockedPage(url: string, title: string): boolean {
  let pathname = url;
  try {
    pathname = new URL(url).pathname;
  } catch {
    // Not a URL: test the raw string.
  }
  return BLOCKED_PATH.test(pathname) || BLOCKED_TITLE.test(title);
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

/** How far a variant's overlap with the baseline must fall below the noise floor to count. */
const SIGNIFICANT_DROP = 0.2;

/**
 * A filter's verdict from every run and the job pages checked.
 *
 * Noise floor: how much two baselines from different runs overlap (1 with a single run). A
 * variant whose overlap with its run's baseline stays near that floor changed nothing: ignored.
 * One that falls well below it changed the results: honoured, unless the job pages that show the
 * filter's value mostly contradict it. A blocked search, or fewer runs than asked for, makes the
 * filter inconclusive.
 */
export function verdictFor(
  param: FilterParam,
  runs: readonly RunResult[],
  matches: readonly FactMatch[],
  expectedRuns: number = runs.length,
): FilterVerdict {
  const blocked = runs.find((run) => !run.baseline.ok || !run.variants[param]?.ok);
  if (runs.length === 0 || runs.length < expectedRuns || blocked) {
    return { param, verdict: 'inconclusive', reason: 'a search was blocked or did not run' };
  }

  const baselines = runs.map((run) => (run.baseline as { ok: true; ids: string[] }).ids);
  let floor = 1;
  for (let i = 1; i < baselines.length; i++) {
    floor = Math.min(floor, compareIds(baselines[0] ?? [], baselines[i] ?? []).jaccard);
  }
  if (baselines.every((ids) => ids.length === 0)) {
    return { param, verdict: 'inconclusive', reason: 'the baseline returned no jobs' };
  }

  const overlaps = runs.map(
    (run, i) =>
      compareIds(baselines[i] ?? [], (run.variants[param] as { ok: true; ids: string[] }).ids)
        .jaccard,
  );
  const worst = Math.max(...overlaps);
  const shown = matches.filter((m) => m !== 'unknown');
  const matched = shown.filter((m) => m === 'match').length;
  const pages = shown.length > 0 ? `; ${matched}/${shown.length} job pages match` : '';
  const numbers = `overlap ${overlaps.map((o) => o.toFixed(2)).join(', ')} vs noise floor ${floor.toFixed(2)}${pages}`;

  if (worst > floor - SIGNIFICANT_DROP) {
    return { param, verdict: 'ignored', reason: `results barely change: ${numbers}` };
  }
  if (shown.length > 0 && matched / shown.length < 0.5) {
    return {
      param,
      verdict: 'inconclusive',
      reason: `results change but most job pages contradict the filter: ${numbers}`,
    };
  }
  return { param, verdict: 'honoured', reason: `results change: ${numbers}` };
}
