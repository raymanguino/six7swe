import { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from '../../utils/api';
import { chooseRefreshCard, isRunning, relativeTime } from './refreshCard';
import {
  DEFAULT_REFRESH_DATE_POSTED,
  REFRESH_DATE_POSTED_OPTIONS,
  describeAutoWindow,
  refreshRequestBody,
  type RefreshDatePosted,
} from './refreshDatePosted';
import type { RefreshStatusRow, SearchWindow } from './types';

const POLL_INTERVAL_MS = 3000;
/** Consecutive failed status polls before the panel stops watching the run. */
const MAX_POLL_FAILURES = 3;

/**
 * Starts a job refresh and shows the profile's latest run: one in progress
 * (started here or elsewhere), or the outcome of the last one.
 *
 * The refresh runs on the server, so the panel polls the status endpoint
 * until a run it is watching reaches a terminal state, then calls `onFinished`.
 *
 * Every watch gets a generation number. Unmounting, a new profile, a new start
 * or a new poll bumps it, and each step checks it after every await, so an
 * abandoned poll or a stale read can never update the card, reschedule itself
 * or call `onFinished`.
 */
export default function RefreshPanel({
  profileId,
  searchWindow,
  onFinished,
}: {
  profileId: number;
  /** What an Auto run started now would search; the parent refetches it when a run finishes. */
  searchWindow: SearchWindow | null;
  onFinished: () => void;
}) {
  const [status, setStatus] = useState<RefreshStatusRow | null>(null);
  const [starting, setStarting] = useState(false);
  // Starts at Auto on every visit and is never saved.
  const [datePosted, setDatePosted] = useState<RefreshDatePosted>(DEFAULT_REFRESH_DATE_POSTED);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);
  const generationRef = useRef(0);
  const [loadingLatest, setLoadingLatest] = useState(true);
  const onFinishedRef = useRef(onFinished);
  useEffect(() => {
    onFinishedRef.current = onFinished;
  }, [onFinished]);

  /** Ends any watch in flight; returns a check for whether a new one is still current. */
  const cancel = useCallback(() => {
    generationRef.current += 1;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const generation = generationRef.current;
    return () => generationRef.current === generation;
  }, []);

  useEffect(() => {
    return () => {
      cancel();
    };
  }, [profileId, cancel]);

  const poll = useCallback(
    (refreshId: number) => {
      const live = cancel();
      let failures = 0;
      const schedule = () => {
        if (!live()) return;
        timerRef.current = window.setTimeout(() => void tick(), POLL_INTERVAL_MS);
      };
      const tick = async () => {
        if (!live()) return;
        let next: RefreshStatusRow;
        try {
          const data = await apiRequest<{ refreshStatus: RefreshStatusRow }>(
            `/job-hunt/profiles/${profileId}/jobs/refresh/${refreshId}`,
          );
          next = data.refreshStatus;
        } catch (err) {
          if (!live()) return;
          failures += 1;
          if (failures >= MAX_POLL_FAILURES) {
            // Stop watching, and drop the stale running card so the button works again.
            setError(err instanceof Error ? err.message : 'Failed to read refresh status');
            setStatus(null);
            onFinishedRef.current();
            return;
          }
          schedule();
          return;
        }
        if (!live()) return;
        failures = 0;
        setStatus(next);
        if (next.status === 'COMPLETED' || next.status === 'FAILED') {
          onFinishedRef.current();
          return;
        }
        schedule();
      };
      schedule();
    },
    [profileId, cancel],
  );

  /** Reads the latest run, and keeps watching it when it is still going. */
  const readLatest = useCallback(
    (live: () => boolean) => {
      apiRequest<{ refresh?: RefreshStatusRow | null }>(
        `/job-hunt/profiles/${profileId}/jobs/refresh/latest`,
      )
        .then((data) => {
          if (!live()) return;
          const latest = data.refresh ?? null;
          setLoadError(null);
          setStatus(latest);
          if (latest !== null && isRunning(latest)) poll(latest.id);
        })
        .catch((err: unknown) => {
          if (!live()) return;
          setLoadError(err instanceof Error ? err.message : 'Failed to read the latest refresh');
        })
        .finally(() => {
          setLoadingLatest(false);
        });
    },
    [profileId, poll],
  );

  useEffect(() => {
    // A start or a profile change moves the generation, which drops this read.
    readLatest(cancel());
  }, [readLatest, cancel]);

  const handleStart = async () => {
    const live = cancel();
    setStarting(true);
    setError(null);
    setLoadError(null);

    try {
      const data = await apiRequest<{ refreshStatusId: number }>(
        `/job-hunt/profiles/${profileId}/jobs/refresh`,
        {
          method: 'POST',
          body: JSON.stringify(refreshRequestBody(datePosted)),
        },
      );
      if (!live()) return;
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
      poll(data.refreshStatusId);
    } catch (err) {
      if (!live()) return;
      setError(err instanceof Error ? err.message : 'Failed to start refresh');
      // A run queued from elsewhere may be why the start failed: adopt it.
      setLoadingLatest(true);
      readLatest(live);
    } finally {
      setStarting(false);
    }
  };

  const card = chooseRefreshCard(status);
  const running = card.state === 'running';
  const autoDescription = datePosted === 'auto' ? describeAutoWindow(searchWindow) : null;

  return (
    <section className="rounded-xl border border-gray-200 bg-white p-6 dark:border-gray-700 dark:bg-gray-800">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Job refresh</h3>
          <p className="text-sm text-gray-600 dark:text-gray-300">
            Scrapes new postings and scores them against this profile.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-3">
          <label htmlFor="refresh-date-posted" className="sr-only">
            Date posted
          </label>
          <select
            id="refresh-date-posted"
            value={datePosted}
            onChange={(e) => {
              const option = REFRESH_DATE_POSTED_OPTIONS.find((o) => o.value === e.target.value);
              if (option) setDatePosted(option.value);
            }}
            disabled={starting || running}
            className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-white"
          >
            {REFRESH_DATE_POSTED_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          {autoDescription && (
            <span className="text-sm text-gray-500 dark:text-gray-400">{autoDescription}</span>
          )}
          <button
            type="button"
            onClick={handleStart}
            disabled={starting || running || loadingLatest}
            className="rounded-lg bg-primary-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-primary-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {starting ? 'Starting...' : running ? 'Running...' : 'Start refresh'}
          </button>
        </div>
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
              <span className="text-gray-500 dark:text-gray-400">· step {card.row.step}</span>
            ) : (
              card.row.updatedAt && (
                <span
                  className="text-gray-500 dark:text-gray-400"
                  title={new Date(card.row.updatedAt).toLocaleString()}
                >
                  · {relativeTime(card.row.updatedAt)} (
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
