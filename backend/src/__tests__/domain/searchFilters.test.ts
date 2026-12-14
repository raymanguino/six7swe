import {
  DATE_POSTED_VALUES,
  DAY_SECONDS,
  DEFAULT_PROFILE_SEARCH_FILTERS,
  HOUR_SECONDS,
  MONTH_SECONDS,
  WEEK_SECONDS,
  resolveSearchFilters,
  searchWindowSeconds,
} from '../../domain/jobHunt/searchFilters';

const NOW = new Date('2026-12-07T12:00:00Z');

function hoursAgo(hours: number): Date {
  return new Date(NOW.getTime() - hours * HOUR_SECONDS * 1000);
}

describe('searchWindowSeconds', () => {
  it.each([
    ['24h', DAY_SECONDS],
    ['2d', 2 * DAY_SECONDS],
    ['3d', 3 * DAY_SECONDS],
    ['4d', 4 * DAY_SECONDS],
    ['week', WEEK_SECONDS],
    ['month', MONTH_SECONDS],
  ] as const)('uses the fixed window for %s, whatever the last search', (preset, seconds) => {
    expect(searchWindowSeconds(preset, null, NOW)).toBe(seconds);
    expect(searchWindowSeconds(preset, hoursAgo(1), NOW)).toBe(seconds);
    expect(searchWindowSeconds(preset, hoursAgo(40 * 24), NOW)).toBe(seconds);
  });

  it('offers every per-run choice, auto first', () => {
    expect(DATE_POSTED_VALUES).toEqual(['auto', '24h', '2d', '3d', '4d', 'week', 'month']);
  });

  describe('auto', () => {
    it('falls back to a week with no completed search', () => {
      expect(searchWindowSeconds('auto', null, NOW)).toBe(WEEK_SECONDS);
    });

    it('reaches back to the last completed search, plus an hour of overlap', () => {
      expect(searchWindowSeconds('auto', hoursAgo(72), NOW)).toBe(72 * HOUR_SECONDS + HOUR_SECONDS);
    });

    it('rounds a part second up, so the window never falls short', () => {
      const started = new Date(NOW.getTime() - 1500);
      expect(searchWindowSeconds('auto', started, NOW)).toBe(2 + HOUR_SECONDS);
    });

    it('is capped at a week when the last search is older', () => {
      expect(searchWindowSeconds('auto', hoursAgo(10 * 24), NOW)).toBe(WEEK_SECONDS);
      expect(searchWindowSeconds('auto', hoursAgo(40 * 24), NOW)).toBe(WEEK_SECONDS);
      // Just under the cap before the overlap is added still stops at the cap.
      expect(searchWindowSeconds('auto', hoursAgo(7 * 24 - 0.5), NOW)).toBe(WEEK_SECONDS);
    });

    it('is the overlap alone when the last search started in the future (clock skew)', () => {
      expect(searchWindowSeconds('auto', hoursAgo(-1), NOW)).toBe(HOUR_SECONDS);
    });
  });
});

describe('resolveSearchFilters', () => {
  it('carries the stored filters with the computed window', () => {
    expect(resolveSearchFilters(DEFAULT_PROFILE_SEARCH_FILTERS, 1234)).toEqual({
      postedWithinSeconds: 1234,
      experienceLevels: ['4'],
      jobTypes: [],
      workplaceTypes: ['1', '2', '3'],
      verifiedOnly: false,
    });
  });
});
