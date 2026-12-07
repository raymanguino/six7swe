import type {
  DatePosted,
  ExperienceLevel,
  JobType,
  ProfileSearchFilters,
  SearchWindow,
  WorkplaceType,
} from './types';

/** Options in the order the editor lists them. */
export const DATE_POSTED_OPTIONS: ReadonlyArray<{ value: DatePosted; label: string }> = [
  { value: '24h', label: 'Past 24 hours' },
  { value: 'week', label: 'Past week' },
  { value: 'month', label: 'Past month' },
  { value: 'since_last', label: 'Since last search' },
];

export const EXPERIENCE_LEVEL_OPTIONS: ReadonlyArray<{ value: ExperienceLevel; label: string }> = [
  { value: '1', label: 'Internship' },
  { value: '2', label: 'Entry level' },
  { value: '3', label: 'Associate' },
  { value: '4', label: 'Mid-Senior' },
  { value: '5', label: 'Director' },
  { value: '6', label: 'Executive' },
];

export const JOB_TYPE_OPTIONS: ReadonlyArray<{ value: JobType; label: string }> = [
  { value: 'F', label: 'Full-time' },
  { value: 'P', label: 'Part-time' },
  { value: 'C', label: 'Contract' },
  { value: 'T', label: 'Temporary' },
  { value: 'I', label: 'Internship' },
  { value: 'V', label: 'Volunteer' },
];

export const WORKPLACE_TYPE_OPTIONS: ReadonlyArray<{ value: WorkplaceType; label: string }> = [
  { value: '1', label: 'On-site' },
  { value: '2', label: 'Remote' },
  { value: '3', label: 'Hybrid' },
];

const DAY_SECONDS = 24 * 60 * 60;
const HOUR_SECONDS = 60 * 60;

function labelsFor<T extends string>(
  options: ReadonlyArray<{ value: T; label: string }>,
  selected: readonly T[],
): string[] {
  return options.filter((option) => selected.includes(option.value)).map((o) => o.label);
}

/** A window length for people: whole days, or hours under a day. */
export function formatWindow(seconds: number): string {
  if (seconds >= DAY_SECONDS) {
    const days = Math.round(seconds / DAY_SECONDS);
    return `${days} ${days === 1 ? 'day' : 'days'}`;
  }
  const hours = Math.max(1, Math.round(seconds / HOUR_SECONDS));
  return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}

function datePostedChip(datePosted: DatePosted, searchWindow: SearchWindow | null): string {
  const base = DATE_POSTED_OPTIONS.find((option) => option.value === datePosted)?.label ?? '';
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
 * An empty employment type is left out; an empty experience level or
 * workplace type means no filter, so it reads "Any ...".
 *
 * `searchWindow` is the backend's window for the profile page; the list has
 * none, and null (lookup failed) reads the same.
 */
export function summarizeFilters(
  filters: ProfileSearchFilters,
  searchWindow: SearchWindow | null = null,
): string[] {
  const chips: string[] = [];
  const levels = labelsFor(EXPERIENCE_LEVEL_OPTIONS, filters.experienceLevels);
  chips.push(levels.length > 0 ? levels.join(', ') : 'Any level');
  const jobTypes = labelsFor(JOB_TYPE_OPTIONS, filters.jobTypes);
  if (jobTypes.length > 0) chips.push(jobTypes.join(', '));
  const workplaces = labelsFor(WORKPLACE_TYPE_OPTIONS, filters.workplaceTypes);
  chips.push(workplaces.length > 0 ? workplaces.join(', ') : 'Any workplace');
  if (filters.verifiedOnly) chips.push('Verified');
  chips.push(datePostedChip(filters.datePosted, searchWindow));
  return chips;
}

/** The chips as one line, for the profile list. */
export function summarizeFiltersLine(filters: ProfileSearchFilters): string {
  return summarizeFilters(filters).join(' · ');
}
