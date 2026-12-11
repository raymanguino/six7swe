import { useCallback, useEffect, useMemo, useState } from 'react';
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
  const [loadError, setLoadError] = useState(false);

  const reload = useCallback(async () => {
    try {
      const data = await apiRequest<{ geoLocations?: GeoLocation[] }>('/job-hunt/geo-locations');
      // Merged, so a name added while this was in flight is kept.
      setLocations((current) => mergeById(current, data.geoLocations ?? []));
      setLoadError(false);
    } catch {
      setLoadError(true);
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
    setLocations((current) => current.filter((item) => item.id !== id));
  }, []);

  return { locations, names, loadError, reload, add, rename, remove };
}

export type GeoLocations = ReturnType<typeof useGeoLocations>;
