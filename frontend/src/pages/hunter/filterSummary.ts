import type { DatePosted, ProfileSearchFilters, SearchWindow } from './types';

/** Every date setting has a label; a new one fails to compile until it gets one. */
const DATE_POSTED_LABELS = {
  '24h': 'Past 24 hours',
  week: 'Past week',
  month: 'Past month',
  since_last: 'Since last search',
} satisfies Record<DatePosted, string>;

/** Options in the order the editor lists them. */
export const DATE_POSTED_OPTIONS: ReadonlyArray<{ value: DatePosted; label: string }> = (
  Object.keys(DATE_POSTED_LABELS) as DatePosted[]
).map((value) => ({ value, label: DATE_POSTED_LABELS[value] }));

/** What a new profile starts with, and what stands in for a field an older API response lacks. */
export const DEFAULT_PROFILE_FILTERS: ProfileSearchFilters = {
  datePosted: '24h',
};

/** Each filter field from the response when present, else its default. */
export function withFilterDefaults(partial: Partial<ProfileSearchFilters>): ProfileSearchFilters {
  return { datePosted: partial.datePosted ?? DEFAULT_PROFILE_FILTERS.datePosted };
}

const DAY_SECONDS = 24 * 60 * 60;
const HOUR_SECONDS = 60 * 60;

/** A window length for people: whole days, or hours under a day. */
export function formatWindow(seconds: number): string {
  if (seconds >= DAY_SECONDS) {
    const days = Math.round(seconds / DAY_SECONDS);
    return `${days} ${days === 1 ? 'day' : 'days'}`;
  }
  const hours = Math.max(1, Math.ceil(seconds / HOUR_SECONDS));
  return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}

function datePostedChip(datePosted: DatePosted, searchWindow: SearchWindow | null): string {
  const base = DATE_POSTED_LABELS[datePosted];
  if (datePosted !== 'since_last' || !searchWindow || searchWindow.datePosted !== datePosted) {
    return base;
  }
  // With no completed search the backend falls back to a week.
  return searchWindow.lastSearch
    ? `${base} (${formatWindow(searchWindow.seconds)})`
    : `${base} (no prior run, ${formatWindow(searchWindow.seconds)})`;
}

/**
 * The chips that describe a profile's search filters, in display order.
 * Only the date posted is searched on LinkedIn (#340), so it is the only chip.
 *
 * `searchWindow` is the backend's window for the profile page; the list has
 * none, and null (lookup failed) reads the same.
 */
export function summarizeFilters(
  input: Partial<ProfileSearchFilters>,
  searchWindow: SearchWindow | null = null,
): string[] {
  const filters = withFilterDefaults(input);
  return [datePostedChip(filters.datePosted, searchWindow)];
}

/** The chips as one line, for the profile list. */
export function summarizeFiltersLine(filters: Partial<ProfileSearchFilters>): string {
  return summarizeFilters(filters).join(' · ');
}
