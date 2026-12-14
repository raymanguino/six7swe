import { describe, expect, it } from 'vitest';
import {
  formatWindow,
  summarizeFilters,
  summarizeFiltersLine,
  withFilterDefaults,
} from '../filterSummary';
import type { ProfileSearchFilters } from '../types';

const DEFAULTS: ProfileSearchFilters = {
  experienceLevels: ['4'],
  jobTypes: [],
};

describe('summarizeFilters', () => {
  it('summarizes the default profile', () => {
    expect(summarizeFilters(DEFAULTS)).toEqual(['Mid-Senior']);
  });

  it('lists every chosen filter (#350)', () => {
    expect(summarizeFilters({ experienceLevels: ['4', '5'], jobTypes: ['F', 'O'] })).toEqual([
      'Mid-Senior, Director',
      'Full-time, Other',
    ]);
  });

  it('tells the internship level from the internship job type', () => {
    expect(summarizeFilters({ ...DEFAULTS, experienceLevels: ['1'], jobTypes: ['I'] })).toEqual([
      'Internship (level)',
      'Internship',
    ]);
  });

  it('has no date chip: the range is chosen per refresh (#367)', () => {
    expect(summarizeFilters(DEFAULTS).join(' ')).not.toMatch(/past|since/i);
  });

  it('says any when no level is chosen', () => {
    expect(summarizeFilters({ ...DEFAULTS, experienceLevels: [] })).toEqual(['Any level']);
  });

  it('does not show workplace type or verified, which nothing applies (#340)', () => {
    const fromApi = {
      ...DEFAULTS,
      workplaceTypes: ['2'],
      verifiedOnly: true,
    } as ProfileSearchFilters;
    expect(summarizeFilters(fromApi)).toEqual(['Mid-Senior']);
  });

  it('survives an older response with missing filter fields', () => {
    expect(summarizeFilters({})).toEqual(['Mid-Senior']);
    expect(withFilterDefaults({})).toEqual(DEFAULTS);
  });

  it('keeps an explicit empty list as any, not the default', () => {
    expect(summarizeFilters({ experienceLevels: [] })[0]).toBe('Any level');
    expect(withFilterDefaults({ experienceLevels: [] }).experienceLevels).toEqual([]);
  });
});

describe('summarizeFiltersLine', () => {
  it('joins the chips with a middle dot', () => {
    expect(summarizeFiltersLine(DEFAULTS)).toBe('Mid-Senior');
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
