import { useId, useState } from 'react';
import {
  GEO_ID_PATTERN,
  geoLocationErrorMessage,
  enterSelection,
  matchingLocations,
  nextActiveIndex,
  type GeoLocation,
} from './geoLocations';
import type { GeoLocations } from './useGeoLocations';

const LABEL = 'mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300';
const INPUT =
  'w-full rounded-lg border border-gray-300 px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-700 dark:text-white';

interface GeoIdFieldProps {
  value: string;
  onChange: (geoId: string) => void;
  geo: GeoLocations;
}

/**
 * The profile's LinkedIn geo id: a combobox over the user's saved names. Picking a name fills in
 * its id, a numeric id can be typed, and an id without a name can be named in place.
 */
export default function GeoIdField({ value, onChange, geo }: GeoIdFieldProps) {
  const uid = useId();
  const listId = `${uid}-list`;
  const hintId = `${uid}-hint`;
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [naming, setNaming] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const typed = value.trim();
  const name = geo.names.get(typed);
  const options = matchingLocations(geo.locations, typed);
  const expanded = open && options.length > 0;
  const invalid = typed !== '' && !GEO_ID_PATTERN.test(typed);
  const canName = GEO_ID_PATTERN.test(typed) && name === undefined;

  const pick = (location: GeoLocation) => {
    onChange(location.geoId);
    setOpen(false);
    setActive(-1);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (options.length === 0) return;
      setOpen(true);
      const key = event.key;
      setActive((current) => nextActiveIndex(current, key, options.length));
    } else if (event.key === 'Enter' && expanded) {
      const choice = enterSelection(options, active, typed);
      if (choice) {
        event.preventDefault();
        pick(choice);
      }
    } else if (event.key === 'Escape' && expanded) {
      event.preventDefault();
      setOpen(false);
    }
  };

  const save = async () => {
    const trimmed = draft.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    setError(null);
    try {
      await geo.add(typed, trimmed);
      setNaming(false);
      setDraft('');
    } catch (err) {
      setError(geoLocationErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="relative">
      <label htmlFor={`${uid}-input`} className={LABEL}>
        LinkedIn geo id
      </label>
      <input
        id={`${uid}-input`}
        role="combobox"
        aria-expanded={expanded}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={expanded && active >= 0 ? `${uid}-opt-${active}` : undefined}
        pattern="[0-9]*"
        title="Pick a saved name or type a numeric id"
        aria-invalid={invalid ? true : undefined}
        aria-describedby={hintId}
        autoComplete="off"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
          setActive(-1);
          setNaming(false);
          setError(null);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
        placeholder="105149290 or a saved name"
        className={INPUT}
      />
      <ul
        id={listId}
        role="listbox"
        aria-label="Saved locations"
        hidden={!expanded}
        className="absolute z-10 mt-1 max-h-48 w-full overflow-auto rounded-lg border border-gray-200 bg-white text-sm shadow-lg dark:border-gray-600 dark:bg-gray-800"
      >
        {options.map((location, index) => (
          <li
            key={location.id}
            id={`${uid}-opt-${index}`}
            role="option"
            aria-selected={index === active}
            // Mouse down, not click: the input's blur would close the list first.
            onMouseDown={(e) => {
              e.preventDefault();
              pick(location);
            }}
            className={`cursor-pointer px-3 py-2 text-gray-800 dark:text-gray-100 ${index === active ? 'bg-primary-50 dark:bg-gray-700' : ''}`}
          >
            {location.name} <span className="text-xs text-gray-500">({location.geoId})</span>
          </li>
        ))}
      </ul>

      <p id={hintId} className="mt-1 text-xs text-gray-500 dark:text-gray-400">
        {name
          ? `Named: ${name}`
          : invalid
            ? 'Pick a saved name or type a numeric id.'
            : 'Numeric region id, not a city name.'}
        {canName && !naming && (
          <>
            {' '}
            <button
              type="button"
              onClick={() => setNaming(true)}
              className="font-medium text-primary-600 hover:underline"
            >
              Name this location
            </button>
          </>
        )}
      </p>

      {canName && naming && (
        <div className="mt-2 flex gap-2">
          <input
            aria-label={`Name for geo id ${typed}`}
            value={draft}
            maxLength={255}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // Enter names the location; it must not submit the profile form.
              if (e.key === 'Enter') {
                e.preventDefault();
                void save();
              }
            }}
            placeholder="Lisbon, Portugal"
            className={INPUT}
          />
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving || draft.trim() === ''}
            className="rounded-lg bg-primary-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save'}
          </button>
        </div>
      )}
      {geo.loadError !== null && (
        <p className="mt-1 text-xs text-red-600 dark:text-red-300">
          Couldn&apos;t load saved names: {geo.loadError}.{' '}
          <button type="button" onClick={() => void geo.reload()} className="underline">
            Retry
          </button>
        </p>
      )}
      {error && (
        <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}
