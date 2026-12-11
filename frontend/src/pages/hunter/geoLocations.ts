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
  // A blank field, or one already holding a saved id (just picked), still offers every name.
  if (!query || locations.some((location) => location.geoId === query)) return [...locations];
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

/** The active option after an arrow key; from none (-1) Down goes to the first, Up to the last. */
export function nextActiveIndex(current: number, key: 'ArrowDown' | 'ArrowUp', count: number) {
  if (count <= 0) return -1;
  if (current < 0) return key === 'ArrowDown' ? 0 : count - 1;
  return (current + (key === 'ArrowDown' ? 1 : count - 1)) % count;
}

/**
 * The location Enter picks from an open list: the active one, else the only match when what was
 * typed is not a numeric id. Null when Enter should be left alone.
 */
export function enterSelection(
  options: readonly GeoLocation[],
  active: number,
  typed: string,
): GeoLocation | null {
  if (options[active]) return options[active];
  if (options.length === 1 && !GEO_ID_PATTERN.test(typed.trim())) return options[0];
  return null;
}

/**
 * The loaded list merged into the current one by id, so a slow load keeps a name added since.
 * `removed` holds ids deleted while the load was in flight: a stale list must not bring them back.
 */
export function mergeById(
  current: readonly GeoLocation[],
  loaded: readonly GeoLocation[],
  removed: ReadonlySet<number> = new Set(),
) {
  const byId = new Map(
    loaded
      .filter((location) => !removed.has(location.id))
      .map((location) => [location.id, location]),
  );
  current.forEach((location) => byId.set(location.id, location));
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}
