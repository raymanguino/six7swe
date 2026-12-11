import { useState } from 'react';
import Chip from '../../components/Chip';
import { geoLocationErrorMessage, type GeoLocation } from './geoLocations';
import type { GeoLocations } from './useGeoLocations';

const INPUT =
  'rounded-lg border border-gray-300 px-3 py-1 text-sm dark:border-gray-600 dark:bg-gray-700 dark:text-white';
const LINK = 'text-sm font-medium text-primary-600 hover:underline disabled:opacity-50';

/** The user's named locations, with rename and delete. A deleted name only reverts to the id. */
export default function GeoLocationsManager({ geo }: { geo: GeoLocations }) {
  const [editingId, setEditingId] = useState<number | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (geo.locations.length === 0 && geo.loadError === null) return null;

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(geoLocationErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const saveRename = (location: GeoLocation) =>
    run(async () => {
      const name = draft.trim();
      if (name && name !== location.name) await geo.rename(location.id, name);
      setEditingId(null);
    });

  return (
    <section className="space-y-3">
      <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Named locations</h3>
      <p className="text-xs text-gray-500 dark:text-gray-400">
        Names only change how a geo id is shown; searches still use the id.
      </p>
      {error && (
        <p role="alert" className="text-xs text-red-600 dark:text-red-300">
          {error}
        </p>
      )}
      {geo.loadError !== null && (
        <p className="text-xs text-red-600 dark:text-red-300">
          Couldn&apos;t load saved names: {geo.loadError}.{' '}
          <button type="button" onClick={() => void geo.reload()} className="underline">
            Retry
          </button>
        </p>
      )}
      <ul className="space-y-2">
        {geo.locations.map((location) => (
          <li
            key={location.id}
            className="flex items-center justify-between gap-3 rounded-xl border border-gray-200 bg-white p-3 dark:border-gray-700 dark:bg-gray-800"
          >
            {editingId === location.id ? (
              <input
                aria-label={`New name for ${location.name}`}
                value={draft}
                maxLength={255}
                autoFocus
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void saveRename(location);
                  if (e.key === 'Escape') setEditingId(null);
                }}
                className={`${INPUT} flex-1`}
              />
            ) : (
              <p className="flex items-center gap-2 text-sm text-gray-900 dark:text-white">
                {location.name}
                <Chip>geo {location.geoId}</Chip>
              </p>
            )}
            <div className="flex items-center gap-3">
              {editingId === location.id ? (
                <>
                  <button
                    type="button"
                    onClick={() => void saveRename(location)}
                    disabled={busy}
                    className={LINK}
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingId(null)}
                    disabled={busy}
                    className={LINK}
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingId(location.id);
                      setDraft(location.name);
                      setError(null);
                    }}
                    aria-label={`Rename ${location.name}`}
                    className={LINK}
                  >
                    Rename
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void run(async () => {
                        await geo.remove(location.id);
                        setEditingId((current) => (current === location.id ? null : current));
                      })
                    }
                    disabled={busy}
                    aria-label={`Delete ${location.name}`}
                    className="text-sm font-medium text-red-600 hover:underline disabled:opacity-50"
                  >
                    Delete
                  </button>
                </>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
