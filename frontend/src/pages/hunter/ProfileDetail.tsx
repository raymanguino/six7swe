import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { summarizeFilters } from './filterSummary';
import RefreshPanel from './RefreshPanel';
import JobList from './JobList';
import { parseNumericParam } from './params';
import { useSearchProfile } from './useSearchProfile';

/** A single profile: refresh controls plus the scored matches. */
export default function ProfileDetail() {
  const { profileId } = useParams<{ profileId: string }>();

  const numericId = parseNumericParam(profileId);
  const { data, loading, error, reload } = useSearchProfile(numericId);
  // Bumped when a watched run finishes, so the list reloads its matches in place.
  const [listVersion, setListVersion] = useState(0);
  const handleRunFinished = () => {
    reload();
    setListVersion((v) => v + 1);
  };

  if (numericId === null) {
    return (
      <div className="space-y-4">
        <Link
          to="/hunter/profiles"
          className="text-sm font-medium text-primary-600 hover:underline"
        >
          &larr; All profiles
        </Link>
        <p className="text-sm text-gray-600 dark:text-gray-300">This profile link is not valid.</p>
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
        <div className="mt-2 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-2xl font-bold text-gray-900 dark:text-white">
            {data ? data.profile.name : `Profile #${numericId}`}
          </h2>
          <Link
            to={`/hunter/profiles?edit=${numericId}`}
            className="text-sm font-medium text-primary-600 hover:underline"
          >
            Edit profile
          </Link>
        </div>
        {loading && <p className="mt-2 text-sm text-gray-500">Loading&hellip;</p>}
        {error && (
          <p className="mt-2 text-sm text-red-700 dark:text-red-300">
            Could not load this profile: {error}
          </p>
        )}
        {data && (
          <ul className="mt-2 flex flex-wrap gap-2" aria-label="Search filters">
            {summarizeFilters(data.profile, data.searchWindow).map((chip) => (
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

      <RefreshPanel key={numericId} profileId={numericId} onFinished={handleRunFinished} />

      <section>
        <h3 className="mb-4 text-lg font-semibold text-gray-900 dark:text-white">Scored matches</h3>
        {/* Keyed so a different profile starts with fresh list and rescore state. */}
        <JobList key={numericId} profileId={numericId} reloadToken={listVersion} />
      </section>
    </div>
  );
}
