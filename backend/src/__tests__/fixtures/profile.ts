import type { Profile } from '../../db/schema/jobHunt';
import { DEFAULT_PROFILE_SEARCH_FILTERS } from '../../domain/jobHunt/searchFilters';

/** A stored search profile with today's default search filters. */
export function makeProfile(overrides: Partial<Profile> = {}): Profile {
  return {
    id: 1,
    userId: 1,
    name: 'default',
    keywords: ['Software', 'Engineer'],
    location: '105149290',
    additionalContext: null,
    ...DEFAULT_PROFILE_SEARCH_FILTERS,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}
