import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiRequest } from '../../utils/api';
import { geoNameLookup, type GeoLocation } from './geoLocations';

const sortByName = (list: GeoLocation[]) => [...list].sort((a, b) => a.name.localeCompare(b.name));

/**
 * The user's named geoIds. Failing to load is not fatal: names are display only, so the lists
 * fall back to raw ids. The mutations throw, for the caller to show.
 */
export function useGeoLocations() {
  const [locations, setLocations] = useState<GeoLocation[]>([]);

  useEffect(() => {
    let cancelled = false;
    apiRequest<{ geoLocations?: GeoLocation[] }>('/job-hunt/geo-locations')
      .then((data) => {
        if (!cancelled) setLocations(data.geoLocations ?? []);
      })
      .catch(() => {
        // Names are optional; the raw ids still show.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const names = useMemo(() => geoNameLookup(locations), [locations]);

  const add = useCallback(async (geoId: string, name: string) => {
    const data = await apiRequest<{ geoLocation: GeoLocation }>('/job-hunt/geo-locations', {
      method: 'POST',
      body: JSON.stringify({ geoId, name }),
    });
    setLocations((current) => sortByName([...current, data.geoLocation]));
  }, []);

  const rename = useCallback(async (id: number, name: string) => {
    const data = await apiRequest<{ geoLocation: GeoLocation }>(`/job-hunt/geo-locations/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    });
    setLocations((current) =>
      sortByName(current.map((item) => (item.id === id ? data.geoLocation : item))),
    );
  }, []);

  const remove = useCallback(async (id: number) => {
    await apiRequest<void>(`/job-hunt/geo-locations/${id}`, { method: 'DELETE' });
    setLocations((current) => current.filter((item) => item.id !== id));
  }, []);

  return { locations, names, add, rename, remove };
}

export type GeoLocations = ReturnType<typeof useGeoLocations>;
