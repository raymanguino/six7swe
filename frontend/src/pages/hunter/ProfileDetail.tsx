import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { apiRequest } from '../../utils/api';
import type { SearchProfile, SearchWindow } from './types';
import { summarizeFilters } from './filterSummary';
import RefreshPanel from './RefreshPanel';
import JobList from './JobList';
import { parseNumericParam } from './params';

/** A single profile: refresh controls plus the scored matches. */
export default function ProfileDetail() {
  const { profileId } = useParams<{ profileId: string }>();

  const numericId = parseNumericParam(profileId);
  // Keyed by id so a previous profile's name never shows under a new link.
  const [loaded, setLoaded] = useState<{
    id: number;
    profile: SearchProfile;
    searchWindow: SearchWindow | null;
  } | null>(null);

  useEffect(() => {
    if (numericId === null) return;
    let cancelled = false;
    apiRequest(`/job-hunt/profiles/${numericId}`)
      .then((data) => {
        if (cancelled) return;
        setLoaded({
          id: numericId,
          profile: data.profile as SearchProfile,
          searchWindow: (data.searchWindow ?? null) as SearchWindow | null,
        });
      })
      .catch(() => {
        // The name and chips are decoration; the refresh panel and matches report their own errors.
      });
    return () => {
      cancelled = true;
    };
  }, [numericId]);

  const current = loaded && loaded.id === numericId ? loaded : null;

  if (numericId === null) {
    return (
      <div className="space-y-4">
        <Link
          to="/hunter/profiles"
          className="text-sm font-medium text-primary-600 hover:underline"
        >
          &larr; All profiles
        </Link>
        <p className="text-sm text-gray-600 dark:text-gray-300">
          This profile link is not valid.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div>
        <Link
          to="/hunter/profiles"
          className="text-sm font-medium text-primary-600 hover:underline"
        >
          &larr; All profiles
        </Link>
        <h2 className="mt-2 text-2xl font-bold text-gray-900 dark:text-white">
          {current ? current.profile.name : `Profile #${numericId}`}
        </h2>
        {current && (
          <ul className="mt-2 flex flex-wrap gap-2" aria-label="Search filters">
            {summarizeFilters(current.profile, current.searchWindow).map((chip) => (
              <li
                key={chip}
                className="rounded-full bg-gray-100 px-3 py-1 text-xs font-medium text-gray-700 dark:bg-gray-700 dark:text-gray-200"
              >
                {chip}
              </li>
            ))}
          </ul>
        )}
      </div>

      <RefreshPanel profileId={numericId} />

      <section>
        <h3 className="mb-4 text-lg font-semibold text-gray-900 dark:text-white">
          Scored matches
        </h3>
        {/* Keyed so a different profile starts with fresh list and rescore state. */}
        <JobList key={numericId} profileId={numericId} />
      </section>
    </div>
  );
}
