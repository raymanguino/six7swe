import { describe, expect, it } from 'vitest';
import {
  DEFAULT_REFRESH_DATE_POSTED,
  REFRESH_DATE_POSTED_OPTIONS,
  describeAutoWindow,
  refreshRequestBody,
} from '../refreshDatePosted';

describe('describeAutoWindow', () => {
  it('names the window since the last run', () => {
    expect(
      describeAutoWindow({
        seconds: 3 * 86400 + 3600, // the backend adds an hour of overlap
        lastSearch: { startedAt: '2026-12-04T10:00:00.000Z', windowSeconds: 86400 },
      }),
    ).toBe('since last run (3 days)');
  });

  it('falls back to a week when there is no prior run', () => {
    expect(describeAutoWindow({ seconds: 7 * 86400, lastSearch: null })).toBe(
      'past week (no prior run)',
    );
  });

  it('says nothing when the backend sent no window', () => {
    expect(describeAutoWindow(null)).toBeNull();
  });
});

describe('refresh date posted', () => {
  it('starts at Auto and lists the options in order', () => {
    expect(DEFAULT_REFRESH_DATE_POSTED).toBe('auto');
    expect(REFRESH_DATE_POSTED_OPTIONS.map((o) => o.label)).toEqual([
      'Auto',
      'Past 24 hours',
      'Past 2 days',
      'Past 3 days',
      'Past 4 days',
      'Past week',
      'Past month',
    ]);
  });

  it('sends a JSON object body, never an empty one', () => {
    expect(JSON.stringify(refreshRequestBody('auto'))).toBe('{"datePosted":"auto"}');
    expect(refreshRequestBody('3d')).toEqual({ datePosted: '3d' });
  });
});
