import type { RefreshStatusRow } from './types';

export type RefreshCardState =
  | { state: 'none' }
  | { state: 'running' | 'completed' | 'failed'; label: string; row: RefreshStatusRow };

/** Picks the status card for the profile's latest run (`null` when it never ran). */
export function chooseRefreshCard(row: RefreshStatusRow | null): RefreshCardState {
  if (row === null) return { state: 'none' };
  const label = row.kind === 'RESCORE' ? 'Rescore' : 'Refresh';
  if (row.status === 'PENDING' || row.status === 'IN_PROGRESS') {
    return { state: 'running', label, row };
  }
  return { state: row.status === 'FAILED' ? 'failed' : 'completed', label, row };
}

/** Whether the run is still going, so the refresh button stays disabled. */
export function isRunning(row: RefreshStatusRow | null): boolean {
  return chooseRefreshCard(row).state === 'running';
}

/** "5 min ago" style text for a finished run; empty when there is no usable timestamp. */
export function relativeTime(iso: string | null, now: number = Date.now()): string {
  if (!iso) return '';
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const minutes = Math.max(0, Math.round((now - then) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}
