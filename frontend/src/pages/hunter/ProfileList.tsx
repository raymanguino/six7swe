import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiRequest } from '../../utils/api';
import type { SearchProfile } from './types';
import { summarizeFiltersLine } from './filterSummary';
import { parseNumericParam } from './params';
import ProfileEditForm from './ProfileEditForm';
import KnowledgeBackgroundCard from './KnowledgeBackgroundCard';
import GeoLocationsManager from './GeoLocationsManager';
import { locationLabel } from './geoLocations';
import { useGeoLocations } from './useGeoLocations';

const ERROR_BOX =
  'rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-900/40 dark:text-red-200';
/** The profile being edited is highlighted in the list. */
const EDITING_ROW = 'border-primary-500 ring-1 ring-primary-500';
const IDLE_ROW = 'border-gray-200 dark:border-gray-700';

/**
 * Lists the signed-in user's search profiles, with one form that creates a
 * profile or, under `?edit=<id>`, edits one.
 */
export default function ProfileList() {
  const [searchParams, setSearchParams] = useSearchParams();
  const editParam = searchParams.get('edit');
  const editId = editParam === null ? null : parseNumericParam(editParam);

  const geo = useGeoLocations();
  const [profiles, setProfiles] = useState<SearchProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Only the newest list request may set state; an older one that lands late is dropped.
  const latestLoad = useRef(0);

  const load = useCallback(async () => {
    const request = ++latestLoad.current;
    try {
      setLoading(true);
      setError(null);
      const data = await apiRequest<{ profiles?: SearchProfile[] }>('/job-hunt/profiles');
      if (request !== latestLoad.current) return;
      setProfiles(data.profiles ?? []);
    } catch (err) {
      if (request !== latestLoad.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load profiles');
    } finally {
      if (request === latestLoad.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Only one of the user's own listed profiles is ever edited.
  const editing =
    editId === null ? null : (profiles.find((profile) => profile.id === editId) ?? null);
  const waitingForEdit = editParam !== null && editing === null && loading;
  const badEdit = editParam !== null && editing === null && !loading && !error;
  // Never offer the create form under an edit link: it would invite a duplicate.
  const editLoadFailed = editParam !== null && editing === null && !loading && error !== null;
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const stopEditing = () => setSearchParams({});

  const handleSaved = (updated: SearchProfile) => {
    setProfiles((current) =>
      current.map((profile) => (profile.id === updated.id ? updated : profile)),
    );
    // A list load already in flight may predate the save: replace it with a fresh one.
    if (loading) void load();
  };

  const handleDelete = async (profile: SearchProfile) => {
    if (deletingId !== null) return;
    setDeletingId(profile.id);
    setError(null);
    try {
      await apiRequest(`/job-hunt/profiles/${profile.id}`, { method: 'DELETE' });
      if (profile.id === editId) stopEditing();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete profile');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-8">
      <section>
        <h2 className="text-2xl font-bold text-gray-900 dark:text-white">Search profiles</h2>
        <p className="mt-1 text-sm text-gray-600 dark:text-gray-300">
          Each profile defines what you are looking for: keywords, location, search filters and any
          extra context.
        </p>
      </section>

      {error && (
        <p role="alert" className={ERROR_BOX}>
          {error}
        </p>
      )}

      <section className="space-y-6 rounded-xl border border-gray-200 bg-white p-6 dark:border-gray-700 dark:bg-gray-800">
        {badEdit && (
          <p role="status" className={ERROR_BOX}>
            That profile was not found, so this form creates a new one.
          </p>
        )}
        {waitingForEdit ? (
          <p className="text-sm text-gray-500">Loading profile...</p>
        ) : editLoadFailed ? (
          <p className="text-sm text-gray-600 dark:text-gray-300">
            Couldn&apos;t load the profile to edit.
          </p>
        ) : (
          // Keyed so switching profiles, or back to a new one, starts from a clean form.
          <ProfileEditForm
            key={editing?.id ?? 'new'}
            saved={editing}
            onCreated={load}
            onSaved={handleSaved}
            onCancel={stopEditing}
            geo={geo}
          />
        )}
        <KnowledgeBackgroundCard />
      </section>

      <GeoLocationsManager geo={geo} />

      <section>
        {loading && profiles.length === 0 ? (
          <p className="text-sm text-gray-500">Loading profiles...</p>
        ) : profiles.length === 0 ? (
          <p className="rounded-xl border border-dashed border-gray-300 p-8 text-center text-sm text-gray-500 dark:border-gray-600">
            No profiles yet. Create one above to start a job search.
          </p>
        ) : (
          <ul className="space-y-3">
            {profiles.map((profile) => (
              <li
                key={profile.id}
                aria-current={profile.id === editing?.id ? 'true' : undefined}
                className={`flex items-center justify-between rounded-xl border bg-white p-4 dark:bg-gray-800 ${profile.id === editing?.id ? EDITING_ROW : IDLE_ROW}`}
              >
                <div>
                  <p className="font-semibold text-gray-900 dark:text-white">{profile.name}</p>
                  <p className="text-sm text-gray-600 dark:text-gray-300">
                    {(profile.keywords ?? []).join(', ') || 'No keywords'}
                    {profile.location ? ` · ${locationLabel(profile.location, geo.names)}` : ''}
                  </p>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {summarizeFiltersLine(profile)}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <Link
                    to={`/hunter/profiles/${profile.id}`}
                    aria-label={`Open ${profile.name}`}
                    className="text-sm font-medium text-primary-600 hover:underline"
                  >
                    Open
                  </Link>
                  <Link
                    to={`/hunter/profiles?edit=${profile.id}`}
                    onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
                    aria-label={`Edit ${profile.name}`}
                    className="text-sm font-medium text-primary-600 hover:underline"
                  >
                    Edit
                  </Link>
                  <button
                    type="button"
                    onClick={() => handleDelete(profile)}
                    disabled={deletingId !== null}
                    aria-label={`Delete ${profile.name}`}
                    className="text-sm font-medium text-red-600 hover:underline disabled:opacity-50"
                  >
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
