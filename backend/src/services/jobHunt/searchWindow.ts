import type { RefreshStatusService } from '../../db/api/refreshStatus';
import type { Profile } from '../../db/schema/jobHunt';
import { searchWindowSeconds, type DatePosted } from '../../domain/jobHunt/searchFilters';

/** A profile's search date range: what a refresh searches, and what the profile page shows. */
export interface ProfileSearchWindow {
  datePosted: DatePosted;
  /** The `f_TPR` window, in seconds, a refresh started at `now` searches. */
  seconds: number;
  /**
   * The last completed search and the window it used, for "since last
   * search" only; null for a preset, and when the profile has none.
   */
  lastSearch: { startedAt: string; windowSeconds: number } | null;
}

/**
 * The one rule for a profile's search window, used by the refresh pipeline
 * when a run starts (`jobRefreshService.ts`) and by the profile read, so the
 * page shows e.g. "since last search (3 days)" for exactly the window the
 * next run searches. Only "since last search" reads the last completed
 * search; a preset never touches the database.
 */
export async function profileSearchWindow(
  profile: Pick<Profile, 'id' | 'datePosted'>,
  refreshStatusService: Pick<RefreshStatusService, 'getLastCompletedSearch'>,
  now: Date = new Date(),
): Promise<ProfileSearchWindow> {
  const lastSearch =
    profile.datePosted === 'since_last'
      ? await refreshStatusService.getLastCompletedSearch(profile.id)
      : null;
  return {
    datePosted: profile.datePosted,
    seconds: searchWindowSeconds(profile.datePosted, lastSearch?.startedAt ?? null, now),
    lastSearch: lastSearch
      ? { startedAt: lastSearch.startedAt.toISOString(), windowSeconds: lastSearch.windowSeconds }
      : null,
  };
}
