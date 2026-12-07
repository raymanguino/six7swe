import {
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
  it('uses the preset for a fixed date range, whatever the last search', () => {
    expect(searchWindowSeconds('24h', hoursAgo(72), NOW)).toBe(DAY_SECONDS);
    expect(searchWindowSeconds('week', null, NOW)).toBe(WEEK_SECONDS);
    expect(searchWindowSeconds('month', hoursAgo(1), NOW)).toBe(MONTH_SECONDS);
  });

  describe('since last search', () => {
    it('falls back to a week with no completed search', () => {
      expect(searchWindowSeconds('since_last', null, NOW)).toBe(WEEK_SECONDS);
    });

    it('reaches back to the last completed search, plus an hour of overlap', () => {
      expect(searchWindowSeconds('since_last', hoursAgo(72), NOW)).toBe(
        72 * HOUR_SECONDS + HOUR_SECONDS,
      );
    });

    it('rounds a part second up, so the window never falls short', () => {
      const started = new Date(NOW.getTime() - 1500);
      expect(searchWindowSeconds('since_last', started, NOW)).toBe(2 + HOUR_SECONDS);
    });

    it('is capped at 30 days', () => {
      expect(searchWindowSeconds('since_last', hoursAgo(40 * 24), NOW)).toBe(MONTH_SECONDS);
      // Just under the cap before the overlap is added still stops at the cap.
      expect(searchWindowSeconds('since_last', hoursAgo(30 * 24 - 0.5), NOW)).toBe(MONTH_SECONDS);
    });

    it('is the overlap alone when the last search started in the future (clock skew)', () => {
      expect(searchWindowSeconds('since_last', hoursAgo(-1), NOW)).toBe(HOUR_SECONDS);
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
