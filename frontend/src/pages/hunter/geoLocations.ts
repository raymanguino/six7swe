import { ApiError } from '../../utils/api';

/** One of the user's names for a LinkedIn geoId (`/job-hunt/geo-locations`). Display only. */
export interface GeoLocation {
  id: number;
  geoId: string;
  name: string;
}

/** A numeric LinkedIn region id, as the API requires. */
export const GEO_ID_PATTERN = /^\d+$/;

/** geoId → name for a list of mappings. */
export function geoNameLookup(locations: readonly GeoLocation[]): ReadonlyMap<string, string> {
  return new Map(locations.map((location) => [location.geoId, location.name]));
}

/** What a profile row shows for its location: the saved name, else `geo <id>`. */
export function locationLabel(geoId: string, names: ReadonlyMap<string, string>): string {
  return names.get(geoId) ?? `geo ${geoId}`;
}

/** The saved names that match what was typed (by name or id prefix); all of them when blank. */
export function matchingLocations(locations: readonly GeoLocation[], typed: string): GeoLocation[] {
  const query = typed.trim().toLowerCase();
  if (!query) return [...locations];
  return locations.filter(
    (location) => location.name.toLowerCase().includes(query) || location.geoId.startsWith(query),
  );
}

/** A failed save as a message; a 409 says which of the id or the name is already taken. */
export function geoLocationErrorMessage(err: unknown): string {
  if (err instanceof ApiError && err.status === 409) {
    const field =
      typeof err.body === 'object' && err.body !== null && 'field' in err.body
        ? (err.body as { field: unknown }).field
        : null;
    if (field === 'geoId') return 'That geo id already has a name.';
    if (field === 'name') return 'Another location already uses that name.';
  }
  return err instanceof Error ? err.message : 'Failed to save the location name';
}
