import { useEffect, useState } from 'react';
import { apiRequest } from '../../utils/api';
import type { SearchProfile, SearchWindow } from './types';

/** `GET /job-hunt/profiles/:id`. */
export interface LoadedProfile {
  profile: SearchProfile;
  searchWindow: SearchWindow | null;
}

type Result = { id: number; data: LoadedProfile | null; error: string | null };

/**
 * Loads one profile with the window its next search uses. The result is keyed
 * by id, so a previous profile never shows under a new link, and a response
 * that arrives after the id changed is dropped.
 */
export function useSearchProfile(id: number | null): {
  data: LoadedProfile | null;
  loading: boolean;
  error: string | null;
  /** Fetches the profile again in place, keeping the current data on screen meanwhile. */
  reload: () => void;
} {
  const [result, setResult] = useState<Result | null>(null);
  const [reloadCount, setReloadCount] = useState(0);

  useEffect(() => {
    if (id === null) return;
    let cancelled = false;
    apiRequest<{ profile: SearchProfile; searchWindow?: SearchWindow | null }>(
      `/job-hunt/profiles/${id}`,
    )
      .then((body) => {
        if (cancelled) return;
        setResult({
          id,
          data: {
            profile: body.profile,
            searchWindow: body.searchWindow ?? null,
          },
          error: null,
        });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        // A failed reload keeps the profile already on screen and reports only the error.
        setResult((prev) => ({
          id,
          data: prev?.id === id ? prev.data : null,
          error: err instanceof Error ? err.message : 'Failed to load profile',
        }));
      });
    return () => {
      cancelled = true;
    };
  }, [id, reloadCount]);

  const current = result !== null && result.id === id ? result : null;
  return {
    data: current?.data ?? null,
    loading: id !== null && current === null,
    error: current?.error ?? null,
    reload: () => setReloadCount((n) => n + 1),
  };
}
