import { formatWindow } from './filterSummary';
import type { SearchWindow } from './types';

/** The per-run date range; mirrors the backend's `DatePosted` request values. */
export type RefreshDatePosted = 'auto' | '24h' | '2d' | '3d' | '4d' | 'week' | 'month';

/** The select's options, in display order. A run's range is never saved. */
export const REFRESH_DATE_POSTED_OPTIONS: ReadonlyArray<{
  value: RefreshDatePosted;
  label: string;
}> = [
  { value: 'auto', label: 'Auto' },
  { value: '24h', label: 'Past 24 hours' },
  { value: '2d', label: 'Past 2 days' },
  { value: '3d', label: 'Past 3 days' },
  { value: '4d', label: 'Past 4 days' },
  { value: 'week', label: 'Past week' },
  { value: 'month', label: 'Past month' },
];

/** Every refresh starts at Auto. */
export const DEFAULT_REFRESH_DATE_POSTED: RefreshDatePosted = 'auto';

/**
 * The refresh POST body. Always an object: an application/json request with
 * an empty body gets a 400 from the server.
 */
export function refreshRequestBody(datePosted: RefreshDatePosted): {
  datePosted: RefreshDatePosted;
} {
  return { datePosted };
}

/**
 * What Auto searches, for beside the select; null when the backend sent no
 * window (the description is then left out).
 */
export function describeAutoWindow(searchWindow: SearchWindow | null): string | null {
  if (!searchWindow) return null;
  const length = formatWindow(searchWindow.seconds);
  return searchWindow.lastSearch ? `since last run (${length})` : `past week (no prior run)`;
}
