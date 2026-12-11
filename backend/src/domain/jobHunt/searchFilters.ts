/**
 * A profile's LinkedIn search filters.
 *
 * Pure domain logic. Only `datePosted` is sent to LinkedIn (`f_TPR`). The other
 * four keep LinkedIn's parameter values, but its logged-out `/jobs/search/` page
 * ignores them (#340). Experience level and employment type are applied after
 * scraping, from each job page (`jobCriteria.ts`, #350); workplace type and
 * verified are stored and not applied.
 */

/** How far back the search reaches (`f_TPR`). */
export const DATE_POSTED_VALUES = ['24h', 'week', 'month', 'since_last'] as const;
export type DatePosted = (typeof DATE_POSTED_VALUES)[number];

/** `f_E`: 1 internship, 2 entry, 3 associate, 4 mid-senior, 5 director, 6 executive. */
export const EXPERIENCE_LEVEL_VALUES = ['1', '2', '3', '4', '5', '6'] as const;
export type ExperienceLevel = (typeof EXPERIENCE_LEVEL_VALUES)[number];

/** `f_JT`: F full-time, P part-time, C contract, T temporary, I internship, V volunteer, O other. */
export const JOB_TYPE_VALUES = ['F', 'P', 'C', 'T', 'I', 'V', 'O'] as const;
export type JobType = (typeof JOB_TYPE_VALUES)[number];

/** `f_WT`: 1 on-site, 2 remote, 3 hybrid. */
export const WORKPLACE_TYPE_VALUES = ['1', '2', '3'] as const;
export type WorkplaceType = (typeof WORKPLACE_TYPE_VALUES)[number];

/** The filters a profile stores. */
export interface ProfileSearchFilters {
  datePosted: DatePosted;
  experienceLevels: ExperienceLevel[];
  jobTypes: JobType[];
  workplaceTypes: WorkplaceType[];
  verifiedOnly: boolean;
}

/**
 * What a new profile stores (past 24 hours, mid-senior, any workplace type, no
 * employment-type filter, not verified-only). The column defaults in the schema
 * match these. Only `datePosted` affects the search; experience level and
 * employment type filter the scraped jobs (#350); the rest are stored and not
 * applied (#340).
 */
export const DEFAULT_PROFILE_SEARCH_FILTERS: ProfileSearchFilters = {
  datePosted: '24h',
  experienceLevels: ['4'],
  jobTypes: [],
  workplaceTypes: ['1', '2', '3'],
  verifiedOnly: false,
};

/**
 * The filters as the URL builder takes them: the date range is a number of
 * seconds, and it is the only one sent (#340). The rest ride along unused.
 */
export type LinkedInSearchFilters = Omit<ProfileSearchFilters, 'datePosted'> & {
  postedWithinSeconds: number;
};

export const HOUR_SECONDS = 60 * 60;
export const DAY_SECONDS = 24 * HOUR_SECONDS;
export const WEEK_SECONDS = 7 * DAY_SECONDS;
export const MONTH_SECONDS = 30 * DAY_SECONDS;

/** Added to a since-last-search window so a posting near its start is not missed. */
export const SINCE_LAST_OVERLAP_SECONDS = HOUR_SECONDS;
/** A since-last-search window with no completed search to reach back to. */
export const SINCE_LAST_FALLBACK_SECONDS = WEEK_SECONDS;
/** The longest since-last-search window. */
export const SINCE_LAST_MAX_SECONDS = MONTH_SECONDS;

const PRESET_SECONDS: Readonly<Record<Exclude<DatePosted, 'since_last'>, number>> = {
  '24h': DAY_SECONDS,
  week: WEEK_SECONDS,
  month: MONTH_SECONDS,
};

/**
 * The `f_TPR` window, in seconds, a search run at `now` uses.
 *
 * A preset is a fixed number of seconds. `since_last` reaches back to the
 * start of the profile's last completed search (`lastSearchStartedAt`), plus
 * an hour of overlap. It is measured from the run's start, so postings that
 * appeared while that run was going are picked up by the next one. With no
 * completed search it is a week, and it is never longer than 30 days.
 */
export function searchWindowSeconds(
  datePosted: DatePosted,
  lastSearchStartedAt: Date | null,
  now: Date,
): number {
  if (datePosted !== 'since_last') {
    return PRESET_SECONDS[datePosted];
  }
  if (!lastSearchStartedAt) {
    return SINCE_LAST_FALLBACK_SECONDS;
  }
  const elapsed = Math.max(0, Math.ceil((now.getTime() - lastSearchStartedAt.getTime()) / 1000));
  return Math.min(elapsed + SINCE_LAST_OVERLAP_SECONDS, SINCE_LAST_MAX_SECONDS);
}

/** The profile's stored filters, resolved to what the URL builder sends. */
export function resolveSearchFilters(
  filters: ProfileSearchFilters,
  postedWithinSeconds: number,
): LinkedInSearchFilters {
  return {
    postedWithinSeconds,
    experienceLevels: [...filters.experienceLevels],
    jobTypes: [...filters.jobTypes],
    workplaceTypes: [...filters.workplaceTypes],
    verifiedOnly: filters.verifiedOnly,
  };
}

/** Today's default search: {@link DEFAULT_PROFILE_SEARCH_FILTERS} over the past 24 hours. */
export const DEFAULT_LINKEDIN_SEARCH_FILTERS: LinkedInSearchFilters = resolveSearchFilters(
  DEFAULT_PROFILE_SEARCH_FILTERS,
  DAY_SECONDS,
);
