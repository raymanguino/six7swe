import { useState } from 'react';
import { apiRequest } from '../../utils/api';
import type { SearchProfile } from './types';
import {
  changedProfileFields,
  emptyProfileForm,
  formFromProfile,
  toProfilePayload,
  type ProfileFormValues,
} from './profileForm';
import ProfileFormFields from './ProfileFormFields';
import { validateKeywords } from './keywords';
import type { GeoLocations } from './useGeoLocations';

const ERROR_BOX =
  'rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-900/40 dark:text-red-200';

interface ProfileEditFormProps {
  /** The profile being edited; null for a new one. */
  saved: SearchProfile | null;
  onCreated: () => Promise<void>;
  onSaved: (updated: SearchProfile) => void;
  onCancel: () => void;
  geo: GeoLocations;
}

/** Creates a profile, or edits `saved` and PATCHes only the fields that changed. */
export default function ProfileEditForm({
  saved,
  onCreated,
  onSaved,
  onCancel,
  geo,
}: ProfileEditFormProps) {
  const [values, setValues] = useState<ProfileFormValues>(() =>
    saved ? formFromProfile(saved) : emptyProfileForm(),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [keywordError, setKeywordError] = useState<string | null>(null);

  const changes = saved ? changedProfileFields(saved, values) : null;
  const canSubmit =
    !submitting &&
    values.name.trim() !== '' &&
    (changes === null || Object.keys(changes).length > 0);

  const handleChange = (patch: Partial<ProfileFormValues>) => {
    setValues((current) => ({ ...current, ...patch }));
    setNotice(null);
    if (patch.keywords !== undefined) setKeywordError(null);
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    setNotice(null);
    setError(null);
    // Only keywords that will be sent are checked, so a legacy over-limit list does not block other edits.
    const problem =
      changes === null || changes.keywords !== undefined ? validateKeywords(values.keywords) : null;
    setKeywordError(problem);
    if (problem) return;
    setSubmitting(true);

    try {
      if (saved && changes) {
        const data = await apiRequest<{ profile: SearchProfile }>(
          `/job-hunt/profiles/${saved.id}`,
          {
            method: 'PATCH',
            body: JSON.stringify(changes),
          },
        );
        const updated = data.profile;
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

      {error && (
        <p role="alert" className={ERROR_BOX}>
          {error}
        </p>
      )}
      {notice && (
        <p
          role="status"
          className="rounded-lg bg-green-50 p-3 text-sm text-green-700 dark:bg-green-900/40 dark:text-green-200"
        >
          {notice}
        </p>
      )}

      {/* Locked while saving, so the response never overwrites what was typed meanwhile. */}
      <fieldset disabled={submitting} className="min-w-0">
        <ProfileFormFields
          values={values}
          onChange={handleChange}
          keywordError={keywordError}
          geo={geo}
        />
      </fieldset>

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
