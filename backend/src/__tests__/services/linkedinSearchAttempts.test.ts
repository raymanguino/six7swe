import { LinkedIn } from '../../services/jobFetchers/linkedin';
import { newBrowser } from '../../services/jobFetchers/browser';
import { newPage } from '../../services/jobFetchers/page';
import { DEFAULT_LINKEDIN_SEARCH_FILTERS } from '../../domain/jobHunt/searchFilters';

jest.mock('../../services/jobFetchers/browser', () => ({
  newBrowser: jest.fn(),
}));
jest.mock('../../services/jobFetchers/page', () => ({
  newPage: jest.fn(),
}));

const query = {
  keywords: ['Software Engineer'],
  geoId: '105149290',
  filters: DEFAULT_LINKEDIN_SEARCH_FILTERS,
};

/** Every page load fails to navigate, so each attempt is spent. */
function failingPages(): void {
  jest.mocked(newBrowser).mockResolvedValue({ close: jest.fn() } as never);
  jest.mocked(newPage).mockImplementation(
    async () =>
      ({
        goto: jest.fn().mockRejectedValue(new Error('net::ERR_FAILED')),
        close: jest.fn().mockResolvedValue(undefined),
      }) as never,
  );
}

describe('LinkedIn search attempts', () => {
  beforeEach(() => {
    jest.mocked(newPage).mockReset();
    failingPages();
  });

  it('loads the search twice by default, as the worker does', async () => {
    const fetcher = new LinkedIn();
    await expect(fetcher.fetchSearchResults(query, 0)).rejects.toThrow('attempt 2');
    expect(newPage).toHaveBeenCalledTimes(2);
    await fetcher.close();
  });

  it('loads it once when asked for a single attempt', async () => {
    const fetcher = new LinkedIn({ searchAttempts: 1 });
    await expect(fetcher.fetchSearchResults(query, 0)).rejects.toThrow('attempt 1');
    expect(newPage).toHaveBeenCalledTimes(1);
    await fetcher.close();
  });

  it.each([
    [0, 1],
    [-5, 1],
    [2.7, 2],
    [10, 3],
    [Number.POSITIVE_INFINITY, 2],
    [Number.NaN, 2],
  ])(
    'clamps searchAttempts %p to %p loads',
    async (searchAttempts, loads) => {
      const fetcher = new LinkedIn({ searchAttempts });
      await expect(fetcher.fetchSearchResults(query, 0)).rejects.toThrow(`attempt ${loads}`);
      expect(newPage).toHaveBeenCalledTimes(loads);
      await fetcher.close();
    },
    20_000,
  );
});
