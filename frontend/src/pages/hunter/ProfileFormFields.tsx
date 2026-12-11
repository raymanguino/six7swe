import type { ProfileSearchFilters } from './types';
import { DATE_POSTED_OPTIONS } from './filterSummary';
import type { ProfileFormValues } from './profileForm';

const LABEL = 'mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300';
const INPUT =
  'w-full rounded-lg border border-gray-300 px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-700 dark:text-white';

interface ProfileFormFieldsProps {
  values: ProfileFormValues;
  onChange: (patch: Partial<ProfileFormValues>) => void;
  /** Why the keywords cannot be saved, shown under the keywords input. */
  keywordError?: string | null;
}

/** Every input a search profile has, search filters included; the parent owns the form. */
export default function ProfileFormFields({
  values,
  onChange,
  keywordError,
}: ProfileFormFieldsProps) {
  const setFilter = (patch: Partial<ProfileSearchFilters>) =>
    onChange({ filters: { ...values.filters, ...patch } });
  const { filters } = values;

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <label htmlFor="profile-name" className={LABEL}>
            Name
          </label>
          <input
            id="profile-name"
            required
            value={values.name}
            onChange={(e) => onChange({ name: e.target.value })}
            placeholder="Senior Backend"
            className={INPUT}
          />
        </div>

        <div>
          <label htmlFor="profile-keywords" className={LABEL}>
            Keywords (comma separated)
          </label>
          <input
            id="profile-keywords"
            value={values.keywords}
            onChange={(e) => onChange({ keywords: e.target.value })}
            placeholder="Go, Kubernetes"
            aria-invalid={keywordError ? true : undefined}
            aria-describedby={keywordError ? 'profile-keywords-error' : undefined}
            className={INPUT}
          />
          {keywordError && (
            <p
              id="profile-keywords-error"
              role="alert"
              className="mt-1 text-xs text-red-600 dark:text-red-300"
            >
              {keywordError}
            </p>
          )}
        </div>

        <div>
          <label htmlFor="profile-geo" className={LABEL}>
            LinkedIn geo id
          </label>
          <input
            id="profile-geo"
            value={values.geoId}
            onChange={(e) => onChange({ geoId: e.target.value })}
            placeholder="105149290"
            pattern="[0-9]*"
            inputMode="numeric"
            aria-describedby="profile-geo-hint"
            className={INPUT}
          />
          <p id="profile-geo-hint" className="mt-1 text-xs text-gray-500 dark:text-gray-400">
            Numeric region id, not a city name.
          </p>
        </div>
      </div>

      <div>
        <label htmlFor="profile-context" className={LABEL}>
          Additional context
        </label>
        <textarea
          id="profile-context"
          value={values.additionalContext}
          onChange={(e) => onChange({ additionalContext: e.target.value })}
          rows={3}
          className={INPUT}
        />
      </div>

      <fieldset className="space-y-5 rounded-xl border border-gray-200 p-4 dark:border-gray-700">
        <legend className="px-1 text-base font-semibold text-gray-900 dark:text-white">
          Search filters
        </legend>

        <div>
          <label htmlFor="profile-date-posted" className={LABEL}>
            Date posted
          </label>
          <select
            id="profile-date-posted"
            value={filters.datePosted}
            onChange={(e) => {
              const option = DATE_POSTED_OPTIONS.find((o) => o.value === e.target.value);
              if (option) setFilter({ datePosted: option.value });
            }}
            className={INPUT}
          >
            {DATE_POSTED_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          {filters.datePosted === 'since_last' && (
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
              Searches back to your last completed search, or a week when there is none.
            </p>
          )}
        </div>
      </fieldset>
    </div>
  );
}
