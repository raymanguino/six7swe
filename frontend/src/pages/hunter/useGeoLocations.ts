import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../utils/api';
import { geoNameLookup, mergeById, type GeoLocation } from './geoLocations';

const sortByName = (list: GeoLocation[]) => [...list].sort((a, b) => a.name.localeCompare(b.name));

/**
 * The user's named geoIds. Failing to load is not fatal: names are display only, so the lists
 * fall back to raw ids and `loadError` lets the UI offer a retry. The mutations throw, for the
 * caller to show; a 404 (the mapping is already gone) just drops the row.
 */
export function useGeoLocations() {
  const [locations, setLocations] = useState<GeoLocation[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  // One set per load in flight: the ids removed since it began, which its list must not restore.
  const removals = useRef(new Set<Set<number>>());
  const noteRemoved = useCallback((id: number) => {
    removals.current.forEach((removed) => removed.add(id));
  }, []);

  const reload = useCallback(async () => {
    const removed = new Set<number>();
    removals.current.add(removed);
    try {
      const data = await apiRequest<{ geoLocations?: GeoLocation[] }>('/job-hunt/geo-locations');
      // Merged, so a name added while this was in flight is kept and a deleted one stays gone.
      setLocations((current) => mergeById(current, data.geoLocations ?? [], removed));
      setLoadError(null);
    } catch (err) {
      console.error('Failed to load geo locations', err);
      setLoadError(err instanceof Error ? err.message : 'Failed to load saved names');
    } finally {
      removals.current.delete(removed);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const names = useMemo(() => geoNameLookup(locations), [locations]);

  const add = useCallback(async (geoId: string, name: string) => {
    const data = await apiRequest<{ geoLocation: GeoLocation }>('/job-hunt/geo-locations', {
      method: 'POST',
      body: JSON.stringify({ geoId, name }),
    });
    setLocations((current) => sortByName([...current, data.geoLocation]));
  }, []);

  const rename = useCallback(async (id: number, name: string) => {
    let data: { geoLocation: GeoLocation };
    try {
      data = await apiRequest<{ geoLocation: GeoLocation }>(`/job-hunt/geo-locations/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name }),
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        noteRemoved(id);
        setLocations((current) => current.filter((item) => item.id !== id));
      }
      throw err;
    }
    setLocations((current) =>
      sortByName(current.map((item) => (item.id === id ? data.geoLocation : item))),
    );
  }, []);

  const remove = useCallback(async (id: number) => {
    try {
      await apiRequest<void>(`/job-hunt/geo-locations/${id}`, { method: 'DELETE' });
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 404)) throw err;
    }
    noteRemoved(id);
    setLocations((current) => current.filter((item) => item.id !== id));
  }, []);

  return { locations, names, loadError, reload, add, rename, remove };
}

export type GeoLocations = ReturnType<typeof useGeoLocations>;
