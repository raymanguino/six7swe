import type { RefreshStatusService } from '../../db/api/refreshStatus';
import { searchWindowSeconds, type DatePosted } from '../../domain/jobHunt/searchFilters';

/** A search date range resolved for a run started now. */
export interface SearchWindow {
  /** The `f_TPR` window, in seconds, a refresh started at `now` searches. */
  seconds: number;
  /**
   * The profile's last completed search and the window it used, which an
   * `auto` window reaches back to. `startedAt` is when that run started (its
   * claim), not when it was queued. Null when the profile has none, and for a
   * preset, which never reads it.
   */
  lastSearch: { startedAt: string; windowSeconds: number } | null;
}

/**
 * The one rule for a run's search window, used by the worker when it starts a
 * queued refresh (`jobRefreshService.ts`) and by the profile read, which
 * always describes `auto`, so the page shows e.g. "since last run (3 days)"
 * for exactly the window an auto run started now searches. Only `auto` reads
 * the last completed search; a preset never touches the database.
 */
export async function resolveSearchWindow(
  datePosted: DatePosted,
  profileId: number,
  refreshStatusService: Pick<RefreshStatusService, 'getLastCompletedSearch'>,
  now: Date = new Date(),
): Promise<SearchWindow> {
  const lastSearch =
    datePosted === 'auto' ? await refreshStatusService.getLastCompletedSearch(profileId) : null;
  return {
    seconds: searchWindowSeconds(datePosted, lastSearch?.startedAt ?? null, now),
    lastSearch: lastSearch
      ? { startedAt: lastSearch.startedAt.toISOString(), windowSeconds: lastSearch.windowSeconds }
      : null,
  };
}
