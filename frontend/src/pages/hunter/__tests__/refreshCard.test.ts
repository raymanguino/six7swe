import { describe, expect, it } from 'vitest';
import { chooseRefreshCard, isRunning, relativeTime } from '../refreshCard';
import type { RefreshStatus, RefreshStatusRow } from '../types';

const row = (
  status: RefreshStatus,
  kind: RefreshStatusRow['kind'] = 'REFRESH',
): RefreshStatusRow => ({
  id: 1,
  profileId: 2,
  kind,
  status,
  step: 'PENDING',
  description: null,
  createdAt: null,
  updatedAt: null,
});

describe('chooseRefreshCard', () => {
  it('is none when the profile never ran', () => {
    expect(chooseRefreshCard(null)).toEqual({ state: 'none' });
    expect(isRunning(null)).toBe(false);
  });

  it.each(['PENDING', 'IN_PROGRESS'] as const)('is running for %s', (status) => {
    expect(chooseRefreshCard(row(status)).state).toBe('running');
    expect(isRunning(row(status))).toBe(true);
  });

  it('is completed or failed once finished, and enables the button', () => {
    expect(chooseRefreshCard(row('COMPLETED')).state).toBe('completed');
    expect(chooseRefreshCard(row('FAILED')).state).toBe('failed');
    expect(isRunning(row('COMPLETED'))).toBe(false);
  });

  it('says rescore for a rescore run and refresh otherwise', () => {
    expect(chooseRefreshCard(row('COMPLETED', 'RESCORE'))).toMatchObject({ label: 'Rescore' });
    expect(chooseRefreshCard(row('IN_PROGRESS', 'RESCORE'))).toMatchObject({
      state: 'running',
      label: 'Rescore',
    });
    expect(chooseRefreshCard(row('FAILED'))).toMatchObject({ label: 'Refresh' });
  });
});

describe('relativeTime', () => {
  const now = Date.parse('2026-12-08T12:00:00Z');
  it('formats by magnitude', () => {
    expect(relativeTime('2026-12-08T11:59:40Z', now)).toBe('just now');
    expect(relativeTime('2026-12-08T11:30:00Z', now)).toBe('30 min ago');
    expect(relativeTime('2026-12-08T09:00:00Z', now)).toBe('3 h ago');
    expect(relativeTime('2026-12-06T12:00:00Z', now)).toBe('2 d ago');
  });
  it('rounds down at the boundaries', () => {
    expect(relativeTime('2026-12-08T11:59:01Z', now)).toBe('just now');
    expect(relativeTime('2026-12-08T11:00:30Z', now)).toBe('59 min ago');
    expect(relativeTime('2026-12-08T11:00:00Z', now)).toBe('1 h ago');
    expect(relativeTime('2026-12-07T12:00:30Z', now)).toBe('23 h ago');
    expect(relativeTime('2026-12-07T12:00:00Z', now)).toBe('1 d ago');
  });
  it('is empty without a usable timestamp', () => {
    expect(relativeTime(null, now)).toBe('');
    expect(relativeTime('nope', now)).toBe('');
  });
});
