import { describe, expect, it } from 'vitest';
import {
  formatWindow,
  summarizeFilters,
  summarizeFiltersLine,
  withFilterDefaults,
} from '../filterSummary';
import type { ProfileSearchFilters, SearchWindow } from '../types';

const DEFAULTS: ProfileSearchFilters = { datePosted: '24h' };

const SINCE_LAST: ProfileSearchFilters = { datePosted: 'since_last' };

describe('summarizeFilters', () => {
  it('summarizes the default profile as its date posted alone', () => {
    expect(summarizeFilters(DEFAULTS)).toEqual(['Past 24 hours']);
  });

  it('shows the chosen date posted', () => {
    expect(summarizeFilters({ datePosted: 'month' })).toEqual(['Past month']);
  });

  it('does not show the filters LinkedIn ignores, even when the API sends them (#340)', () => {
    const fromApi = {
      datePosted: 'week',
      experienceLevels: ['4'],
      jobTypes: ['F'],
      workplaceTypes: ['2'],
      verifiedOnly: true,
    } as ProfileSearchFilters;
    expect(summarizeFilters(fromApi)).toEqual(['Past week']);
  });

  it('survives an older response with missing filter fields', () => {
    expect(summarizeFilters({})).toEqual(['Past 24 hours']);
    expect(withFilterDefaults({})).toEqual(DEFAULTS);
  });

  it('shows the since-last-search window after a prior run', () => {
    const lastRun: SearchWindow = {
      datePosted: 'since_last',
      seconds: 3 * 86400 + 3600, // the backend adds an hour of overlap
      lastSearch: { startedAt: '2026-12-04T10:00:00.000Z', windowSeconds: 86400 },
    };
    expect(summarizeFilters(SINCE_LAST, lastRun)).toEqual(['Since last search (3 days)']);
  });

  it('shows the week fallback when there is no prior run', () => {
    const noRun: SearchWindow = { datePosted: 'since_last', seconds: 7 * 86400, lastSearch: null };
    expect(summarizeFilters(SINCE_LAST, noRun)).toEqual([
      'Since last search (no prior run, 7 days)',
    ]);
  });

  it('shows no window when the backend sent none', () => {
    expect(summarizeFilters(SINCE_LAST, null)).toEqual(['Since last search']);
  });

  it('ignores a window that belongs to another date setting', () => {
    const stale: SearchWindow = { datePosted: '24h', seconds: 86400, lastSearch: null };
    expect(summarizeFilters(SINCE_LAST, stale)).toEqual(['Since last search']);
  });
});

describe('summarizeFiltersLine', () => {
  it('reads as the date posted', () => {
    expect(summarizeFiltersLine(DEFAULTS)).toBe('Past 24 hours');
  });
});

describe('formatWindow', () => {
  it('rounds days to the nearest so a one-hour overlap does not tip a day', () => {
    expect(formatWindow(0)).toBe('1 hour');
    expect(formatWindow(100)).toBe('1 hour');
    expect(formatWindow(5 * 3600)).toBe('5 hours');
    expect(formatWindow(86399)).toBe('24 hours');
    expect(formatWindow(86400)).toBe('1 day');
    expect(formatWindow(129600)).toBe('2 days');
    expect(formatWindow(3 * 86400 + 3600)).toBe('3 days');
    expect(formatWindow(2592000)).toBe('30 days');
  });
});
