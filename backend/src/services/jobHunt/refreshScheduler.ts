import type { RefreshStatus } from '../../db/schema/jobHunt';
import type { WorkerConfig } from '../../config/worker';
import {
  InvalidProfileLocationError,
  ProfileNotFoundError,
  RefreshInProgressError,
  type JobRefreshService,
} from './jobRefreshService';

/**
 * The worker's scheduled refresh: it queues at most one at a time, and the
 * worker runs it from the queue like any other (`refreshWorker.ts`). A profile
 * is due when its latest `refresh_status` row is older than the interval. A
 * permanent queueing error waits out the interval; others retry next tick.
 */

interface Logger {
  info(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface RefreshSchedulerDeps {
  service: Pick<JobRefreshService, 'enqueue'>;
  getLatestRefreshStartedAt(profileId: number): Promise<Date | null>;
  getRefreshStatus(id: number): Promise<Pick<RefreshStatus, 'status'> | null>;
  logger: Logger;
  now?: () => number;
}

export interface RefreshScheduler {
  /** Queues the next due refresh, if any. Returns the refresh id it queued, or null. */
  tick(): Promise<number | null>;
}

export function createRefreshScheduler(
  config: WorkerConfig,
  deps: RefreshSchedulerDeps,
): RefreshScheduler {
  const now = deps.now ?? Date.now;
  /** The refresh this worker queued last, while it may still be queued or running. */
  let running: number | null = null;
  /** When a refresh could not be started, by profile. */
  const attempted = new Map<number, number>();

  async function stillRunning(): Promise<boolean> {
    if (running === null) return false;
    const row = await deps.getRefreshStatus(running);
    if (row && (row.status === 'PENDING' || row.status === 'IN_PROGRESS')) return true;
    running = null;
    return false;
  }

  async function isDue(profileId: number): Promise<boolean> {
    const last = await deps.getLatestRefreshStartedAt(profileId);
    const since = Math.max(last?.getTime() ?? 0, attempted.get(profileId) ?? 0);
    return now() - since >= config.intervalMs;
  }

  async function tick(): Promise<number | null> {
    if (config.profileIds.length === 0 || (await stillRunning())) return null;

    for (const profileId of config.profileIds) {
      if (!(await isDue(profileId))) continue;
      try {
        // Scheduled refreshes always search since the last run.
        const { refreshStatusId } = await deps.service.enqueue({ profileId, datePosted: 'auto' });
        running = refreshStatusId;
        deps.logger.info({ profileId, refreshStatusId }, 'Queued scheduled refresh');
        return refreshStatusId;
      } catch (error) {
        // Another process holds the profile's refresh: it is not due, and its row resets the clock.
        if (error instanceof RefreshInProgressError) continue;
        if (error instanceof ProfileNotFoundError || error instanceof InvalidProfileLocationError) {
          attempted.set(profileId, now());
        }
        deps.logger.error({ err: error, profileId }, 'Could not queue scheduled refresh');
      }
    }
    return null;
  }

  return { tick };
}
