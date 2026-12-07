import { describe, expect, it } from 'vitest';
import { formatWindow, summarizeFilters, summarizeFiltersLine } from '../filterSummary';
import type { ProfileSearchFilters, SearchWindow } from '../types';

const DEFAULTS: ProfileSearchFilters = {
  datePosted: '24h',
  experienceLevels: ['4'],
  jobTypes: [],
  workplaceTypes: ['1', '2', '3'],
  verifiedOnly: false,
};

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
    ).toEqual(['Mid-Senior, Director', 'Full-time, Contract', 'Hybrid', 'Verified', 'Past month']);
  });

  it('says any when no level or workplace is chosen', () => {
    expect(summarizeFilters({ ...DEFAULTS, experienceLevels: [], workplaceTypes: [] })).toEqual([
      'Any level',
      'Any workplace',
      'Past 24 hours',
    ]);
  });

  it('shows the since-last-search window after a prior run', () => {
    const window: SearchWindow = {
      datePosted: 'since_last',
      seconds: 3 * 86400 + 3600,
      lastSearch: { startedAt: '2026-12-04T10:00:00.000Z', windowSeconds: 86400 },
    };
    expect(summarizeFilters({ ...DEFAULTS, datePosted: 'since_last' }, window).slice(-1)[0]).toBe(
      'Since last search (3 days)',
    );
  });

  it('shows the week fallback when there is no prior run', () => {
    const window: SearchWindow = { datePosted: 'since_last', seconds: 7 * 86400, lastSearch: null };
    expect(summarizeFilters({ ...DEFAULTS, datePosted: 'since_last' }, window).slice(-1)[0]).toBe(
      'Since last search (no prior run, 7 days)',
    );
  });

  it('shows no window when the backend sent none', () => {
    expect(summarizeFilters({ ...DEFAULTS, datePosted: 'since_last' }, null).slice(-1)[0]).toBe(
      'Since last search',
    );
  });

  it('ignores a window that belongs to another date setting', () => {
    const stale: SearchWindow = { datePosted: '24h', seconds: 86400, lastSearch: null };
    expect(summarizeFilters({ ...DEFAULTS, datePosted: 'since_last' }, stale).slice(-1)[0]).toBe(
      'Since last search',
    );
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
  it('uses days, singular for one, and hours under a day', () => {
    expect(formatWindow(86400)).toBe('1 day');
    expect(formatWindow(5 * 3600)).toBe('5 hours');
    expect(formatWindow(100)).toBe('1 hour');
  });
});
