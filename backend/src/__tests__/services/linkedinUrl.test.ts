import { buildLinkedInJobListUrl, buildLinkedInSeeMoreUrl } from '../../services/jobFetchers/linkedin/url';
import {
  DAY_SECONDS,
  DEFAULT_LINKEDIN_SEARCH_FILTERS,
  type LinkedInSearchFilters,
} from '../../domain/jobHunt/searchFilters';

/**
 * The LinkedIn search URL is built from a profile's filters; only the date range is sent.
 */

/** The default search: only f_TPR is sent, since LinkedIn ignores the other filters (#340). */
const DEFAULT_URL =
  'https://www.linkedin.com/jobs/search/?f_TPR=r86400&geoId=105149290' +
  '&keywords=%22Software+Engineer%22&sortBy=DD&position=1&refresh=true';

function params(url: string): URLSearchParams {
  return new URL(url).searchParams;
}

function filters(overrides: Partial<LinkedInSearchFilters> = {}): LinkedInSearchFilters {
  return { ...DEFAULT_LINKEDIN_SEARCH_FILTERS, ...overrides };
}

describe('buildLinkedInJobListUrl', () => {
  it('builds the default search URL', () => {
    expect(buildLinkedInJobListUrl(['Software Engineer'], '105149290')).toBe(DEFAULT_URL);
  });

  it('builds the same URL from the default filters passed explicitly', () => {
    expect(
      buildLinkedInJobListUrl(['Software Engineer'], '105149290', DEFAULT_LINKEDIN_SEARCH_FILTERS),
    ).toBe(buildLinkedInJobListUrl(['Software Engineer'], '105149290'));
  });

  it('sends the date range as f_TPR in seconds', () => {
    expect(params(buildLinkedInJobListUrl([], '1', filters())).get('f_TPR')).toBe('r86400');
    expect(
      params(
        buildLinkedInJobListUrl([], '1', filters({ postedWithinSeconds: 7 * DAY_SECONDS })),
      ).get('f_TPR'),
    ).toBe('r604800');
    expect(
      params(buildLinkedInJobListUrl([], '1', filters({ postedWithinSeconds: 266_400 }))).get(
        'f_TPR',
      ),
    ).toBe('r266400');
  });

  it('never sends the filters LinkedIn ignores, even when a profile has them set (#340)', () => {
    const url = buildLinkedInJobListUrl(
      ['Engineer', 'Developer'],
      '101174742',
      filters({
        postedWithinSeconds: 2_592_000,
        experienceLevels: ['3', '4'],
        jobTypes: ['F', 'C'],
        workplaceTypes: ['2', '3'],
        verifiedOnly: true,
      }),
    );

    expect(Object.fromEntries(params(url))).toEqual({
      f_TPR: 'r2592000',
      geoId: '101174742',
      keywords: '"Engineer","Developer"',
      sortBy: 'DD',
      position: '1',
      refresh: 'true',
    });
  });

  it('drops a double quote inside a keyword, so it cannot break the quoted query', () => {
    const url = buildLinkedInJobListUrl(['Senior "Staff" Engineer', '"Go"'], '1');
    expect(params(url).get('keywords')).toBe('"Senior Staff Engineer","Go"');
  });
});

describe('buildLinkedInSeeMoreUrl', () => {
  it('asks the guest endpoint for the same search, start results in', () => {
    const url = new URL(
      buildLinkedInSeeMoreUrl(
        ['Software Engineer'],
        '105149290',
        filters({ postedWithinSeconds: 7 * DAY_SECONDS }),
        200,
      ),
    );
    expect(url.origin + url.pathname).toBe(
      'https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search',
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      f_TPR: 'r604800',
      geoId: '105149290',
      keywords: '"Software Engineer"',
      sortBy: 'DD',
      position: '1',
      refresh: 'true',
      start: '200',
    });
  });

  it('never sends a negative or fractional start', () => {
    expect(params(buildLinkedInSeeMoreUrl([], '1', filters(), -5)).get('start')).toBe('0');
    expect(params(buildLinkedInSeeMoreUrl([], '1', filters(), 10.7)).get('start')).toBe('10');
  });
});
