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

const same = <T>(a: T, b: T) => a === b;

/**
 * How each payload field is compared. Every field must be listed, so a new
 * one fails to compile until it is, and can never drop out of the PATCH.
 */
const FIELD_EQUALS: {
  [K in keyof ProfilePayload]: (a: ProfilePayload[K], b: ProfilePayload[K]) => boolean;
} = {
  name: same,
  keywords: sameList,
  location: same,
  additionalContext: same,
  datePosted: same,
  experienceLevels: sameSet,
  jobTypes: sameSet,
  workplaceTypes: sameSet,
  verifiedOnly: same,
};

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
  const before: ProfilePayload = {
    name: saved.name,
    keywords: saved.keywords ?? [],
    location: saved.location ?? null,
    additionalContext: saved.additionalContext ?? null,
    ...withFilterDefaults(saved),
  };
  const changes: Partial<ProfilePayload> = {};
  const record = <K extends keyof ProfilePayload>(key: K) => {
    if (!FIELD_EQUALS[key](next[key], before[key])) changes[key] = next[key];
  };
  (Object.keys(FIELD_EQUALS) as (keyof ProfilePayload)[]).forEach(record);
  return changes;
}
