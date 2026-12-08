import { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from '../../utils/api';
import { chooseRefreshCard, isRunning, relativeTime } from './refreshCard';
import type { RefreshStatusRow } from './types';

const POLL_INTERVAL_MS = 3000;

/**
 * Starts a job refresh and shows the profile's latest run: one in progress
 * (started here or elsewhere), or the outcome of the last one.
 *
 * The refresh runs on the server, so the panel polls the status endpoint
 * until a run it is watching reaches a terminal state, then calls `onFinished`.
 */
export default function RefreshPanel({
  profileId,
  onFinished,
}: {
  profileId: number;
  onFinished: () => void;
}) {
  const [status, setStatus] = useState<RefreshStatusRow | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);
  const onFinishedRef = useRef(onFinished);
  onFinishedRef.current = onFinished;

  const stopPolling = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => stopPolling, [stopPolling]);

  const poll = useCallback(
    (refreshId: number) => {
      const tick = async () => {
        try {
          const data = await apiRequest(
            `/job-hunt/profiles/${profileId}/jobs/refresh/${refreshId}`,
          );
          const next = data.refreshStatus as RefreshStatusRow;
          setStatus(next);

          if (next.status === 'COMPLETED' || next.status === 'FAILED') {
            stopPolling();
            onFinishedRef.current();
            return;
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Failed to read refresh status');
          stopPolling();
          return;
        }

        timerRef.current = window.setTimeout(() => void tick(), POLL_INTERVAL_MS);
      };

      timerRef.current = window.setTimeout(() => void tick(), POLL_INTERVAL_MS);
    },
    [profileId, stopPolling],
  );

  // Show where the latest run stands, and keep watching it when it is still going.
  useEffect(() => {
    let cancelled = false;
    apiRequest(`/job-hunt/profiles/${profileId}/jobs/refresh/latest`)
      .then((data) => {
        if (cancelled) return;
        const latest = (data.refresh ?? null) as RefreshStatusRow | null;
        setStatus(latest);
        if (latest !== null && isRunning(latest)) poll(latest.id);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : 'Failed to read the latest refresh');
      });
    return () => {
      cancelled = true;
    };
  }, [profileId, poll]);

  const handleStart = async () => {
    setStarting(true);
    setError(null);
    setLoadError(null);
    stopPolling();

    try {
      const data = await apiRequest(`/job-hunt/profiles/${profileId}/jobs/refresh`, {
        method: 'POST',
      });
      setStatus({
        id: data.refreshStatusId,
        profileId,
        kind: 'REFRESH',
        status: 'PENDING',
        step: 'PENDING',
        description: 'Refresh queued.',
        createdAt: null,
        updatedAt: null,
      });
      poll(data.refreshStatusId as number);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start refresh');
    } finally {
      setStarting(false);
    }
  };

  const card = chooseRefreshCard(status);
  const running = card.state === 'running';

  return (
    <section className="rounded-xl border border-gray-200 bg-white p-6 dark:border-gray-700 dark:bg-gray-800">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Job refresh</h3>
          <p className="text-sm text-gray-600 dark:text-gray-300">
            Scrapes new postings and scores them against this profile.
          </p>
        </div>
        <button
          type="button"
          onClick={handleStart}
          disabled={starting || running}
          className="rounded-lg bg-primary-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-primary-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {starting ? 'Starting...' : running ? 'Running...' : 'Start refresh'}
        </button>
      </div>

      {error && (
        <p className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-900/40 dark:text-red-200">
          {error}
        </p>
      )}

      {loadError && (
        <p className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-900/40 dark:text-red-200">
          Could not read the latest refresh: {loadError}
        </p>
      )}

      {card.state !== 'none' && (
        <div className="mt-4 rounded-lg bg-gray-50 p-4 dark:bg-gray-700/50">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-semibold text-gray-900 dark:text-white">{card.label}:</span>
            <span
              className={
                card.state === 'completed'
                  ? 'text-green-600 dark:text-green-400'
                  : card.state === 'failed'
                    ? 'text-red-600 dark:text-red-400'
                    : 'text-yellow-600 dark:text-yellow-400'
              }
            >
              {card.row.status}
            </span>
            {card.state === 'running' ? (
              <span className="text-gray-500 dark:text-gray-400">� step {card.row.step}</span>
            ) : (
              card.row.updatedAt && (
                <span
                  className="text-gray-500 dark:text-gray-400"
                  title={new Date(card.row.updatedAt).toLocaleString()}
                >
                  � {relativeTime(card.row.updatedAt)} (
                  {new Date(card.row.updatedAt).toLocaleString()})
                </span>
              )
            )}
          </div>
          {card.row.description && (
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-300">{card.row.description}</p>
          )}
        </div>
      )}
    </section>
  );
}
