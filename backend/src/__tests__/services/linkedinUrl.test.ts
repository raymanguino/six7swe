import { buildLinkedInJobListUrl } from '../../services/jobFetchers/linkedin/url';
import {
  DAY_SECONDS,
  DEFAULT_LINKEDIN_SEARCH_FILTERS,
  type LinkedInSearchFilters,
} from '../../domain/jobHunt/searchFilters';

/**
 * The LinkedIn search URL is built from a profile's filters. The defaults must
 * search exactly as every profile did before the filters were configurable.
 */

/** The URL every search used before #316, with its hardcoded filters. */
const LEGACY_URL =
  'https://www.linkedin.com/jobs/search/?f_E=4&f_TPR=r86400&f_WT=2%2C1%2C3&geoId=105149290' +
  '&keywords=%22Software+Engineer%22&sortBy=DD&position=1&pageNum=0&refresh=true';

function params(url: string): URLSearchParams {
  return new URL(url).searchParams;
}

/** The URL's parameters with comma-separated values sorted, so value order is ignored. */
function normalised(url: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of params(url)) {
    out[key] = key.startsWith('f_') ? value.split(',').sort().join(',') : value;
  }
  return out;
}

function filters(overrides: Partial<LinkedInSearchFilters> = {}): LinkedInSearchFilters {
  return { ...DEFAULT_LINKEDIN_SEARCH_FILTERS, ...overrides };
}

describe('buildLinkedInJobListUrl', () => {
  it('searches exactly as before with the default filters', () => {
    const url = buildLinkedInJobListUrl(['Software Engineer'], '105149290');

    expect(normalised(url)).toEqual(normalised(LEGACY_URL));
    expect(params(url).has('f_JT')).toBe(false);
    expect(params(url).has('f_VJ')).toBe(false);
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

  it('sends every chosen experience level, and none when no level is chosen', () => {
    const several = buildLinkedInJobListUrl(
      [],
      '1',
      filters({ experienceLevels: ['5', '2', '4'] }),
    );
    expect(params(several).get('f_E')).toBe('2,4,5');

    const none = buildLinkedInJobListUrl([], '1', filters({ experienceLevels: [] }));
    expect(params(none).has('f_E')).toBe(false);
  });

  it('sends f_JT only when employment types are chosen', () => {
    const none = buildLinkedInJobListUrl([], '1', filters({ jobTypes: [] }));
    expect(params(none).has('f_JT')).toBe(false);

    const one = buildLinkedInJobListUrl([], '1', filters({ jobTypes: ['F'] }));
    expect(params(one).get('f_JT')).toBe('F');

    const several = buildLinkedInJobListUrl([], '1', filters({ jobTypes: ['F', 'C', 'C'] }));
    expect(params(several).get('f_JT')).toBe('C,F');
  });

  it('sends f_WT as workplace types, and none when no type is chosen', () => {
    const remote = buildLinkedInJobListUrl([], '1', filters({ workplaceTypes: ['2'] }));
    expect(params(remote).get('f_WT')).toBe('2');

    const none = buildLinkedInJobListUrl([], '1', filters({ workplaceTypes: [] }));
    expect(params(none).has('f_WT')).toBe(false);
  });

  it('sends f_VJ=true only when verified_only is set', () => {
    const off = buildLinkedInJobListUrl([], '1', filters({ verifiedOnly: false }));
    expect(params(off).has('f_VJ')).toBe(false);

    const on = buildLinkedInJobListUrl([], '1', filters({ verifiedOnly: true }));
    expect(params(on).get('f_VJ')).toBe('true');
  });

  it('combines every filter at once', () => {
    const url = buildLinkedInJobListUrl(
      ['Engineer', 'Developer'],
      '101174742',
      {
        postedWithinSeconds: 2_592_000,
        experienceLevels: ['3', '4'],
        jobTypes: ['F', 'C'],
        workplaceTypes: ['2', '3'],
        verifiedOnly: true,
      },
      2,
    );

    expect(Object.fromEntries(params(url))).toEqual({
      f_E: '3,4',
      f_JT: 'C,F',
      f_TPR: 'r2592000',
      f_WT: '2,3',
      f_VJ: 'true',
      geoId: '101174742',
      keywords: '"Engineer","Developer"',
      sortBy: 'DD',
      position: '1',
      pageNum: '2',
      refresh: 'true',
    });
  });

  it('drops a double quote inside a keyword, so it cannot break the quoted query', () => {
    const url = buildLinkedInJobListUrl(['Senior "Staff" Engineer', '"Go"'], '1');
    expect(params(url).get('keywords')).toBe('"Senior Staff Engineer","Go"');
  });
});
