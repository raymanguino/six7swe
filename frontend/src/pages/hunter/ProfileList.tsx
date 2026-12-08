import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiRequest } from '../../utils/api';
import type { SearchProfile } from './types';
import { summarizeFiltersLine } from './filterSummary';
import { parseNumericParam } from './params';
import {
  changedProfileFields,
  emptyProfileForm,
  formFromProfile,
  toProfilePayload,
  type ProfileFormValues,
} from './profileForm';
import ProfileFormFields from './ProfileFormFields';
import KnowledgeBackgroundCard from './KnowledgeBackgroundCard';

const ERROR_BOX =
  'rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-900/40 dark:text-red-200';

/**
 * Lists the signed-in user's search profiles, with one form that creates a
 * profile or, under `?edit=<id>`, edits one.
 */
export default function ProfileList() {
  const [searchParams, setSearchParams] = useSearchParams();
  const editParam = searchParams.get('edit');
  const editId = editParam === null ? null : parseNumericParam(editParam);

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
      const data = await apiRequest('/job-hunt/profiles');
      if (request !== latestLoad.current) return;
      setProfiles((data.profiles ?? []) as SearchProfile[]);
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

  const stopEditing = () => setSearchParams({});

  const handleSaved = (updated: SearchProfile) =>
    setProfiles((current) =>
      current.map((profile) => (profile.id === updated.id ? updated : profile)),
    );

  const handleDelete = async (profile: SearchProfile) => {
    setError(null);
    try {
      await apiRequest(`/job-hunt/profiles/${profile.id}`, { method: 'DELETE' });
      if (profile.id === editId) stopEditing();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete profile');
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

      {error && <p className={ERROR_BOX}>{error}</p>}

      <section className="space-y-6 rounded-xl border border-gray-200 bg-white p-6 dark:border-gray-700 dark:bg-gray-800">
        {badEdit && (
          <p className={ERROR_BOX}>That profile was not found, so this form creates a new one.</p>
        )}
        {waitingForEdit ? (
          <p className="text-sm text-gray-500">Loading profile...</p>
        ) : (
          // Keyed so switching profiles, or back to a new one, starts from a clean form.
          <ProfileForm
            key={editing?.id ?? 'new'}
            saved={editing}
            onCreated={load}
            onSaved={handleSaved}
            onCancel={stopEditing}
          />
        )}
        <KnowledgeBackgroundCard />
      </section>

      <section>
        {loading && profiles.length === 0 ? (
          <p className="text-sm text-gray-500">Loading profiles...</p>
        ) : profiles.length === 0 ? (
          <p className="rounded-xl border border-dashed border-gray-300 p-8 text-center text-sm text-gray-500 dark:border-gray-600">
            No profiles yet. Create one above to start a job search.
          </p>
        ) : (
          <ul className="space-y-3">
            {profiles.map((profile) => {
              const isEditing = profile.id === editing?.id;
              return (
                <li
                  key={profile.id}
                  aria-current={isEditing ? 'true' : undefined}
                  className={`flex items-center justify-between rounded-xl border bg-white p-4 dark:bg-gray-800 ${
                    isEditing
                      ? 'border-primary-500 ring-1 ring-primary-500'
                      : 'border-gray-200 dark:border-gray-700'
                  }`}
                >
                  <div>
                    <p className="font-semibold text-gray-900 dark:text-white">{profile.name}</p>
                    <p className="text-sm text-gray-600 dark:text-gray-300">
                      {(profile.keywords ?? []).join(', ') || 'No keywords'}
                      {profile.location ? ` · geo ${profile.location}` : ''}
                    </p>
                    <p className="text-xs text-gray-500 dark:text-gray-400">
                      {summarizeFiltersLine(profile)}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <Link
                      to={`/hunter/profiles/${profile.id}`}
                      className="text-sm font-medium text-primary-600 hover:underline"
                    >
                      Open
                    </Link>
                    <Link
                      to={`/hunter/profiles?edit=${profile.id}`}
                      onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
                      className="text-sm font-medium text-primary-600 hover:underline"
                    >
                      Edit
                    </Link>
                    <button
                      type="button"
                      onClick={() => handleDelete(profile)}
                      className="text-sm font-medium text-red-600 hover:underline"
                    >
                      Delete
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

interface ProfileFormProps {
  /** The profile being edited; null for a new one. */
  saved: SearchProfile | null;
  onCreated: () => Promise<void>;
  onSaved: (updated: SearchProfile) => void;
  onCancel: () => void;
}

/** Creates a profile, or edits `saved` and PATCHes only the fields that changed. */
function ProfileForm({ saved, onCreated, onSaved, onCancel }: ProfileFormProps) {
  const [values, setValues] = useState<ProfileFormValues>(() =>
    saved ? formFromProfile(saved) : emptyProfileForm(),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const changes = saved ? changedProfileFields(saved, values) : null;
  const canSubmit =
    !submitting &&
    values.name.trim() !== '' &&
    (changes === null || Object.keys(changes).length > 0);

  const handleChange = (patch: Partial<ProfileFormValues>) => {
    setValues((current) => ({ ...current, ...patch }));
    setNotice(null);
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    setNotice(null);

    try {
      if (saved && changes) {
        const data = await apiRequest(`/job-hunt/profiles/${saved.id}`, {
          method: 'PATCH',
          body: JSON.stringify(changes),
        });
        const updated = data.profile as SearchProfile;
        // The response is for this form's profile; never show another one's values.
        if (updated.id !== saved.id) throw new Error('Saved a different profile than expected');
        setValues(formFromProfile(updated));
        setNotice('Saved.');
        onSaved(updated);
      } else {
        await apiRequest('/job-hunt/profiles', {
          method: 'POST',
          body: JSON.stringify(toProfilePayload(values)),
        });
        setValues(emptyProfileForm());
        setNotice('Profile created.');
        await onCreated();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save profile');
    } finally {
      setSubmitting(false);
    }
  };

  const busyLabel = saved ? 'Saving...' : 'Creating...';
  const idleLabel = saved ? 'Save' : 'Create profile';

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <h3 className="text-lg font-semibold text-gray-900 dark:text-white">
        {saved ? 'Edit profile' : 'New profile'}
      </h3>

      {error && <p className={ERROR_BOX}>{error}</p>}
      {notice && (
        <p className="rounded-lg bg-green-50 p-3 text-sm text-green-700 dark:bg-green-900/40 dark:text-green-200">
          {notice}
        </p>
      )}

      <ProfileFormFields values={values} onChange={handleChange} />

      <div className="flex items-center gap-4">
        <button
          type="submit"
          disabled={!canSubmit}
          className="rounded-lg bg-primary-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-primary-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitting ? busyLabel : idleLabel}
        </button>
        {saved && (
          <button
            type="button"
            onClick={onCancel}
            className="text-sm font-medium text-gray-600 hover:underline dark:text-gray-300"
          >
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
