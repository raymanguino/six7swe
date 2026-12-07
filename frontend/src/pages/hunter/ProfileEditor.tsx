import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { apiRequest } from '../../utils/api';
import type {
  DatePosted,
  ExperienceLevel,
  JobType,
  SearchProfile,
  WorkplaceType,
} from './types';
import {
  DATE_POSTED_OPTIONS,
  EXPERIENCE_LEVEL_OPTIONS,
  JOB_TYPE_OPTIONS,
  WORKPLACE_TYPE_OPTIONS,
} from './filterSummary';
import { parseNumericParam } from './params';
import KnowledgeBackgroundCard from './KnowledgeBackgroundCard';

/** Adds or removes `value`, keeping the list in the order of `order`. */
function toggled<T extends string>(order: ReadonlyArray<{ value: T }>, current: T[], value: T) {
  const next = current.includes(value)
    ? current.filter((item) => item !== value)
    : [...current, value];
  return order.map((option) => option.value).filter((item) => next.includes(item));
}

interface CheckboxGroupProps<T extends string> {
  legend: string;
  hint?: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  selected: T[];
  onChange: (next: T[]) => void;
}

function CheckboxGroup<T extends string>({
  legend,
  hint,
  options,
  selected,
  onChange,
}: CheckboxGroupProps<T>) {
  return (
    <fieldset>
      <legend className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">
        {legend}
      </legend>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {options.map((option) => (
          <label
            key={option.value}
            className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300"
          >
            <input
              type="checkbox"
              checked={selected.includes(option.value)}
              onChange={() => onChange(toggled(options, selected, option.value))}
            />
            {option.label}
          </label>
        ))}
      </div>
      {hint && <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">{hint}</p>}
    </fieldset>
  );
}

/** Edits a single search profile. */
export default function ProfileEditor() {
  const { profileId } = useParams<{ profileId: string }>();
  const numericId = parseNumericParam(profileId);
  const [profile, setProfile] = useState<SearchProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const [name, setName] = useState('');
  const [keywords, setKeywords] = useState('');
  const [geoId, setGeoId] = useState('');
  const [additionalContext, setAdditionalContext] = useState('');
  const [datePosted, setDatePosted] = useState<DatePosted>('24h');
  const [experienceLevels, setExperienceLevels] = useState<ExperienceLevel[]>([]);
  const [jobTypes, setJobTypes] = useState<JobType[]>([]);
  const [workplaceTypes, setWorkplaceTypes] = useState<WorkplaceType[]>([]);
  const [verifiedOnly, setVerifiedOnly] = useState(false);

  const load = useCallback(async () => {
    if (numericId === null) return;
    try {
      setLoading(true);
      setError(null);
      const data = await apiRequest(`/job-hunt/profiles/${numericId}`);
      const loaded = data.profile as SearchProfile;
      setProfile(loaded);
      setName(loaded.name);
      setKeywords((loaded.keywords ?? []).join(', '));
      setGeoId(loaded.location ?? '');
      setAdditionalContext(loaded.additionalContext ?? '');
      setDatePosted(loaded.datePosted);
      setExperienceLevels(loaded.experienceLevels);
      setJobTypes(loaded.jobTypes);
      setWorkplaceTypes(loaded.workplaceTypes);
      setVerifiedOnly(loaded.verifiedOnly);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load profile');
    } finally {
      setLoading(false);
    }
  }, [numericId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setSaved(false);

    try {
      const data = await apiRequest(`/job-hunt/profiles/${numericId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: name.trim(),
          keywords: keywords
            .split(',')
            .map((keyword) => keyword.trim())
            .filter(Boolean),
          location: geoId.trim() || null,
          additionalContext: additionalContext.trim() || null,
          datePosted,
          experienceLevels,
          jobTypes,
          workplaceTypes,
          verifiedOnly,
        }),
      });
      setProfile(data.profile as SearchProfile);
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save profile');
    } finally {
      setSaving(false);
    }
  };

  if (numericId === null) {
    return (
      <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-900/40 dark:text-red-200">
        This profile link is not valid.
      </p>
    );
  }

  if (loading) {
    return <p className="text-sm text-gray-500">Loading profile...</p>;
  }

  if (!profile) {
    return (
      <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-900/40 dark:text-red-200">
        {error ?? 'Profile not found.'}
      </p>
    );
  }

  return (
    <form onSubmit={handleSave} className="max-w-2xl space-y-6">
      <h2 className="text-2xl font-bold text-gray-900 dark:text-white">Edit profile</h2>

      {error && (
        <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-900/40 dark:text-red-200">
          {error}
        </p>
      )}
      {saved && (
        <p className="rounded-lg bg-green-50 p-3 text-sm text-green-700 dark:bg-green-900/40 dark:text-green-200">
          Saved.
        </p>
      )}

      <div>
        <label
          htmlFor="edit-name"
          className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300"
        >
          Name
        </label>
        <input
          id="edit-name"
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-700 dark:text-white"
        />
      </div>

      <div>
        <label
          htmlFor="edit-keywords"
          className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300"
        >
          Keywords (comma separated)
        </label>
        <input
          id="edit-keywords"
          value={keywords}
          onChange={(e) => setKeywords(e.target.value)}
          className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-700 dark:text-white"
        />
      </div>

      <div>
        <label
          htmlFor="edit-geo"
          className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300"
        >
          LinkedIn geo id
        </label>
        <input
          id="edit-geo"
          value={geoId}
          onChange={(e) => setGeoId(e.target.value)}
          placeholder="105149290"
          pattern="[0-9]*"
          title="Numeric region id, not a city name."
          className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-700 dark:text-white"
        />
      </div>

      <div>
        <label
          htmlFor="edit-context"
          className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300"
        >
          Additional context
        </label>
        <textarea
          id="edit-context"
          value={additionalContext}
          onChange={(e) => setAdditionalContext(e.target.value)}
          rows={4}
          className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-700 dark:text-white"
        />
      </div>

      <section className="space-y-5 rounded-xl border border-gray-200 p-4 dark:border-gray-700">
        <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Search filters</h3>

        <div>
          <label
            htmlFor="edit-date-posted"
            className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300"
          >
            Date posted
          </label>
          <select
            id="edit-date-posted"
            value={datePosted}
            onChange={(e) => setDatePosted(e.target.value as DatePosted)}
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-700 dark:text-white"
          >
            {DATE_POSTED_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          {datePosted === 'since_last' && (
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
              Searches back to your last completed search, or a week when there is none.
            </p>
          )}
        </div>

        <CheckboxGroup
          legend="Experience level"
          hint="Leave all unchecked for any level."
          options={EXPERIENCE_LEVEL_OPTIONS}
          selected={experienceLevels}
          onChange={setExperienceLevels}
        />
        <CheckboxGroup
          legend="Employment type"
          hint="Leave all unchecked for any type."
          options={JOB_TYPE_OPTIONS}
          selected={jobTypes}
          onChange={setJobTypes}
        />
        <CheckboxGroup
          legend="Workplace type"
          hint="Leave all unchecked for any workplace."
          options={WORKPLACE_TYPE_OPTIONS}
          selected={workplaceTypes}
          onChange={setWorkplaceTypes}
        />

        <div>
          <label className="flex items-center gap-2 text-sm font-medium text-gray-700 dark:text-gray-300">
            <input
              type="checkbox"
              checked={verifiedOnly}
              onChange={(e) => setVerifiedOnly(e.target.checked)}
            />
            Verified jobs only (best effort)
          </label>
          <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
            Asks LinkedIn for verified postings, but its logged-out search may ignore this.
          </p>
        </div>
      </section>

      <KnowledgeBackgroundCard />

      <button
        type="submit"
        disabled={saving}
        className="rounded-lg bg-primary-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-primary-700 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {saving ? 'Saving...' : 'Save changes'}
      </button>
    </form>
  );
}
