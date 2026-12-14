import type { ExperienceLevel, JobType, ProfileSearchFilters } from './types';

/** What a new profile starts with, and what stands in for a field an older API response lacks. */
export const DEFAULT_PROFILE_FILTERS: ProfileSearchFilters = {
  experienceLevels: ['4'],
  jobTypes: [],
};

/**
 * Each filter field from the response when present, else its default. An
 * empty list that is present is a real "any" choice and stays empty.
 */
export function withFilterDefaults(partial: Partial<ProfileSearchFilters>): ProfileSearchFilters {
  const d = DEFAULT_PROFILE_FILTERS;
  return {
    experienceLevels: [...(partial.experienceLevels ?? d.experienceLevels)],
    jobTypes: [...(partial.jobTypes ?? d.jobTypes)],
  };
}

/** The seniority levels a LinkedIn job page shows, in the order the editor lists them. */
export const EXPERIENCE_LEVEL_OPTIONS: ReadonlyArray<{ value: ExperienceLevel; label: string }> = [
  { value: '1', label: 'Internship (level)' },
  { value: '2', label: 'Entry level' },
  { value: '3', label: 'Associate' },
  { value: '4', label: 'Mid-Senior' },
  { value: '5', label: 'Director' },
  { value: '6', label: 'Executive' },
];

/** The employment types a LinkedIn job page shows, in the order the editor lists them. */
export const JOB_TYPE_OPTIONS: ReadonlyArray<{ value: JobType; label: string }> = [
  { value: 'F', label: 'Full-time' },
  { value: 'P', label: 'Part-time' },
  { value: 'C', label: 'Contract' },
  { value: 'T', label: 'Temporary' },
  { value: 'I', label: 'Internship' },
  { value: 'V', label: 'Volunteer' },
  { value: 'O', label: 'Other' },
];

/**
 * The form's label for a posting's seniority level, without the form's "(level)"
 * disambiguator (it is only there to tell the option from the Internship job type);
 * null when it lists none or an unknown one.
 */
export function experienceLevelLabel(value: ExperienceLevel | null): string | null {
  const label = EXPERIENCE_LEVEL_OPTIONS.find((o) => o.value === value)?.label;
  return label?.replace(/ \(level\)$/, '') ?? null;
}

/** The form's label for a posting's employment type; null when it lists none or an unknown one. */
export function jobTypeLabel(value: JobType | null): string | null {
  return JOB_TYPE_OPTIONS.find((o) => o.value === value)?.label ?? null;
}

function labelsFor<T extends string>(
  options: ReadonlyArray<{ value: T; label: string }>,
  selected: readonly T[],
): string[] {
  return options.filter((option) => selected.includes(option.value)).map((o) => o.label);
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

/**
 * The chips that describe a profile's search filters, in display order. An
 * empty experience level reads "Any level"; an empty employment type is left
 * out. Workplace type and verified are not applied (#340), so they have no chip.
 */
export function summarizeFilters(input: Partial<ProfileSearchFilters>): string[] {
  const filters = withFilterDefaults(input);
  const chips: string[] = [];
  const levels = labelsFor(EXPERIENCE_LEVEL_OPTIONS, filters.experienceLevels);
  chips.push(levels.length > 0 ? levels.join(', ') : 'Any level');
  const jobTypes = labelsFor(JOB_TYPE_OPTIONS, filters.jobTypes);
  if (jobTypes.length > 0) chips.push(jobTypes.join(', '));
  return chips;
}

/** The chips as one line, for the profile list. */
export function summarizeFiltersLine(filters: Partial<ProfileSearchFilters>): string {
  return summarizeFilters(filters).join(' · ');
}
