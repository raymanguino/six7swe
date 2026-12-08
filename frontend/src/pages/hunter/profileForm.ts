import { DEFAULT_PROFILE_FILTERS, withFilterDefaults } from './filterSummary';
import type { ProfileSearchFilters, SearchProfile } from './types';

/** What the profile form holds: text inputs as typed, plus the search filters. */
export interface ProfileFormValues {
  name: string;
  /** Comma separated, as typed. */
  keywords: string;
  geoId: string;
  additionalContext: string;
  filters: ProfileSearchFilters;
}

/** The body `POST /job-hunt/profiles` takes; a PATCH takes any subset of it. */
export interface ProfilePayload extends ProfileSearchFilters {
  name: string;
  keywords: string[];
  location: string | null;
  additionalContext: string | null;
}

/** A new profile: empty text and the default filters. */
export function emptyProfileForm(): ProfileFormValues {
  return {
    name: '',
    keywords: '',
    geoId: '',
    additionalContext: '',
    filters: withFilterDefaults(DEFAULT_PROFILE_FILTERS),
  };
}

/** A saved profile's values; filters an older API response lacks get their defaults. */
export function formFromProfile(profile: SearchProfile): ProfileFormValues {
  return {
    name: profile.name,
    keywords: (profile.keywords ?? []).join(', '),
    geoId: profile.location ?? '',
    additionalContext: profile.additionalContext ?? '',
    filters: withFilterDefaults(profile),
  };
}

/** The form as the API stores it: trimmed text, keywords split, blanks as null. */
export function toProfilePayload(values: ProfileFormValues): ProfilePayload {
  return {
    name: values.name.trim(),
    keywords: values.keywords
      .split(',')
      .map((keyword) => keyword.trim())
      .filter(Boolean),
    location: values.geoId.trim() || null,
    additionalContext: values.additionalContext.trim() || null,
    ...values.filters,
  };
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

/** Filter values are sets: their order is not a change. */
function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return sameList([...a].sort(), [...b].sort());
}

/**
 * The fields of `values` that differ from the saved profile, ready to PATCH.
 * Empty when nothing changed, so it also drives the Save button. Text is
 * compared after the same normalization the save applies, and a missing
 * filter on the saved profile compares as its default.
 */
export function changedProfileFields(
  saved: SearchProfile,
  values: ProfileFormValues,
): Partial<ProfilePayload> {
  const next = toProfilePayload(values);
  const savedFilters = withFilterDefaults(saved);
  const changes: Partial<ProfilePayload> = {};

  if (next.name !== saved.name) changes.name = next.name;
  if (!sameList(next.keywords, saved.keywords ?? [])) changes.keywords = next.keywords;
  if (next.location !== (saved.location ?? null)) changes.location = next.location;
  if (next.additionalContext !== (saved.additionalContext ?? null)) {
    changes.additionalContext = next.additionalContext;
  }
  if (next.datePosted !== savedFilters.datePosted) changes.datePosted = next.datePosted;
  if (!sameSet(next.experienceLevels, savedFilters.experienceLevels)) {
    changes.experienceLevels = next.experienceLevels;
  }
  if (!sameSet(next.jobTypes, savedFilters.jobTypes)) changes.jobTypes = next.jobTypes;
  if (!sameSet(next.workplaceTypes, savedFilters.workplaceTypes)) {
    changes.workplaceTypes = next.workplaceTypes;
  }
  if (next.verifiedOnly !== savedFilters.verifiedOnly) changes.verifiedOnly = next.verifiedOnly;

  return changes;
}
