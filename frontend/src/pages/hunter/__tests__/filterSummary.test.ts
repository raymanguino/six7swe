import { describe, expect, it } from 'vitest';
import {
  formatWindow,
  summarizeFilters,
  summarizeFiltersLine,
  withFilterDefaults,
} from '../filterSummary';
import type { ProfileSearchFilters, SearchWindow } from '../types';

const DEFAULTS: ProfileSearchFilters = {
  datePosted: '24h',
  experienceLevels: ['4'],
  jobTypes: [],
  workplaceTypes: ['1', '2', '3'],
  verifiedOnly: false,
};

const SINCE_LAST: ProfileSearchFilters = { ...DEFAULTS, datePosted: 'since_last' };

/** The chips for a "since last search" profile, without the filters that never change. */
function sinceLastChips(searchWindow: SearchWindow | null): string[] {
  return summarizeFilters(SINCE_LAST, searchWindow);
}

describe('summarizeFilters', () => {
  it('summarizes the default profile', () => {
    expect(summarizeFilters(DEFAULTS)).toEqual([
      'Mid-Senior',
      'On-site, Remote, Hybrid',
      'Past 24 hours',
    ]);
  });

  it('lists every chosen filter', () => {
    expect(
      summarizeFilters({
        datePosted: 'month',
        experienceLevels: ['4', '5'],
        jobTypes: ['F', 'C'],
        workplaceTypes: ['3'],
        verifiedOnly: true,
      }),
    ).toEqual([
      'Mid-Senior, Director',
      'Full-time, Contract',
      'Hybrid',
      'Verified (best effort)',
      'Past month',
    ]);
  });

  it('tells the internship level from the internship job type', () => {
    expect(summarizeFilters({ ...DEFAULTS, experienceLevels: ['1'], jobTypes: ['I'] })).toEqual([
      'Internship (level)',
      'Internship',
      'On-site, Remote, Hybrid',
      'Past 24 hours',
    ]);
  });

  it('says any when no level or workplace is chosen', () => {
    expect(summarizeFilters({ ...DEFAULTS, experienceLevels: [], workplaceTypes: [] })).toEqual([
      'Any level',
      'Any workplace',
      'Past 24 hours',
    ]);
  });

  it('survives an older response with missing filter fields', () => {
    expect(summarizeFilters({})).toEqual([
      'Mid-Senior',
      'On-site, Remote, Hybrid',
      'Past 24 hours',
    ]);
    expect(withFilterDefaults({})).toEqual(DEFAULTS);
  });

  it('keeps an explicit empty list as any, not the default', () => {
    expect(summarizeFilters({ experienceLevels: [] })[0]).toBe('Any level');
    expect(withFilterDefaults({ workplaceTypes: [] }).workplaceTypes).toEqual([]);
  });

  it('shows the since-last-search window after a prior run', () => {
    const lastRun: SearchWindow = {
      datePosted: 'since_last',
      seconds: 3 * 86400 + 3600, // the backend adds an hour of overlap
      lastSearch: { startedAt: '2026-12-04T10:00:00.000Z', windowSeconds: 86400 },
    };
    expect(sinceLastChips(lastRun)).toEqual([
      'Mid-Senior',
      'On-site, Remote, Hybrid',
      'Since last search (3 days)',
    ]);
  });

  it('shows the week fallback when there is no prior run', () => {
    const noRun: SearchWindow = { datePosted: 'since_last', seconds: 7 * 86400, lastSearch: null };
    expect(sinceLastChips(noRun)).toEqual([
      'Mid-Senior',
      'On-site, Remote, Hybrid',
      'Since last search (no prior run, 7 days)',
    ]);
  });

  it('shows no window when the backend sent none', () => {
    expect(sinceLastChips(null)).toEqual([
      'Mid-Senior',
      'On-site, Remote, Hybrid',
      'Since last search',
    ]);
  });

  it('ignores a window that belongs to another date setting', () => {
    const stale: SearchWindow = { datePosted: '24h', seconds: 86400, lastSearch: null };
    expect(sinceLastChips(stale)).toEqual([
      'Mid-Senior',
      'On-site, Remote, Hybrid',
      'Since last search',
    ]);
  });
});

describe('summarizeFiltersLine', () => {
  it('joins the chips with a middle dot', () => {
    expect(summarizeFiltersLine(DEFAULTS)).toBe(
      'Mid-Senior · On-site, Remote, Hybrid · Past 24 hours',
    );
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
