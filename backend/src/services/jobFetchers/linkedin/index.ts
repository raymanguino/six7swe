import { Browser, TimeoutError } from 'puppeteer';
import type { JobInput } from '../../../db/api/job';
import type { JobSearchQuery } from '../../../domain/jobHunt/jobs';
import { retry } from '../../../util';
import { JobFetcher, JobFetcherSearchResults, newBrowser, newPage } from '..';
import { buildLinkedInJobListUrl, sanitizeJobLink } from './url';
import * as scraper from './scraper';
import {
  SEARCH_SETTLED_SELECTOR,
  classifySearchPage,
  combineAttemptFailures,
  navigationFailureMessage,
  searchFailureMessage,
  unreadableCardsMessage,
  type SearchPageSnapshot,
} from './searchPage';

const SEARCH_ATTEMPTS = 2;
/** Most search loads a caller may ask for: more would hammer a page that is walling us. */
const MAX_SEARCH_ATTEMPTS = 3;
const SEARCH_RETRY_DELAY_MS = 2500;

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export interface LinkedInOptions {
  /**
   * Search page loads per `fetchSearchResults` call, each on a fresh page after a short wait.
   * Clamped to 1-3; a non-finite value means the default.
   * The worker keeps the default (2); the filter check (`scripts/linkedin-filter-check.ts`)
   * passes 1 so it never retries around a sign-in wall.
   */
  searchAttempts?: number;
}

export interface LinkedInJobFetcherOptions {
  concurrency?: number;
  retries?: number;
}

/**
 * LinkedIn job fetcher.
 *
 * Holds a single browser for the whole fetch. The previous implementation
 * launched a fresh Chromium for the search and again for every batch, which
 * meant one browser launch per job.
 */
export class LinkedIn implements JobFetcher {
  private browser: Browser | null = null;
  private readonly searchAttempts: number;

  constructor(options: LinkedInOptions = {}) {
    const attempts = options.searchAttempts;
    this.searchAttempts =
      attempts !== undefined && Number.isFinite(attempts)
        ? Math.min(MAX_SEARCH_ATTEMPTS, Math.max(1, Math.floor(attempts)))
        : SEARCH_ATTEMPTS;
  }

  private async getBrowser(): Promise<Browser> {
    if (!this.browser) {
      this.browser = await newBrowser();
    }
    return this.browser;
  }

  async fetchSearchResults(
    query: JobSearchQuery,
    pageNum: number = 0,
  ): Promise<JobFetcherSearchResults> {
    const listUrl = buildLinkedInJobListUrl(query.keywords, query.geoId, query.filters, pageNum);
    const browser = await this.getBrowser();

    // One retry on a fresh page: a block or a half-loaded page is often short-lived.
    const causes: Array<string> = [];
    for (let attempt = 0; attempt < this.searchAttempts; attempt++) {
      if (attempt > 0) await delay(SEARCH_RETRY_DELAY_MS);
      const page = await newPage(browser);
      try {
        await page.goto(listUrl, { waitUntil: 'networkidle2' });
        // Cards or the no-results banner end the wait; a timeout is classified below.
        await page
          .waitForSelector(SEARCH_SETTLED_SELECTOR, { timeout: 10000 })
          .catch((error: unknown) => {
            if (!(error instanceof TimeoutError)) throw error;
          });
        const snapshot: SearchPageSnapshot = {
          url: page.url(),
          title: await page.title(),
          html: await page.content(),
        };
        const outcome = classifySearchPage(snapshot);

        if (outcome.kind === 'no-results') {
          return { source: this.constructor.name, jobs: [] };
        }
        if (outcome.kind === 'cards') {
          const jobs = await scraper.jobListFromPage(page);
          if (jobs.length > 0) {
            for (const job of jobs) {
              if (job.link) {
                job.link = sanitizeJobLink(job.link);
              }
            }
            return { source: this.constructor.name, jobs };
          }
          causes.push(unreadableCardsMessage(snapshot));
        } else {
          causes.push(searchFailureMessage(outcome, snapshot));
        }
      } catch (error) {
        causes.push(navigationFailureMessage(error));
      } finally {
        await page.close().catch(() => undefined);
      }
    }
    throw new Error(combineAttemptFailures(causes));
  }

  async fetchFullJobDetails(
    jobs: Array<Partial<JobInput>>,
    options: LinkedInJobFetcherOptions,
    onJobsFetched: (jobs: Array<JobInput>) => void | Promise<void>,
    onStatus?: (status: string) => void | Promise<void>,
  ): Promise<Array<JobInput>> {
    const { concurrency = 3, retries = 3 } = options;
    const results: Array<JobInput> = [];

    let i = 0;
    while (i < jobs.length) {
      const batch = jobs.slice(i, i + concurrency);

      const fetched = await this.fetchJobs(batch, retries);

      for (const job of batch) {
        job.source_id = this.constructor.name;
      }

      // Awaited: the caller persists and scores the batch, and the fetch must
      // not report progress past work that is still in flight.
      await onJobsFetched(fetched);

      results.push(...fetched);

      i += concurrency;

      await onStatus?.(
        `Fetched ${Math.min(i, jobs.length)}/${jobs.length} jobs from ${this.constructor.name}.`,
      );
    }

    return results;
  }

  async close(): Promise<void> {
    if (this.browser) {
      await this.browser.close();
      this.browser = null;
    }
  }

  private async fetchJobs(
    jobs: Array<Partial<JobInput>>,
    retries: number,
  ): Promise<Array<JobInput>> {
    const browser = await this.getBrowser();
    const results: Array<JobInput> = [];

    await Promise.all(
      jobs.map(async (job) => {
        try {
          await retry(async () => {
            const page = await newPage(browser);
            try {
              const detailedJob = await scraper.jobDetailsFromPage(job, page);
              if (detailedJob) {
                results.push(detailedJob);
              }
            } finally {
              await page.close();
            }
          }, retries);
        } catch {
          // A single posting that cannot be read must not fail the whole
          // refresh; it is simply omitted from this batch.
        }
      }),
    );

    return results;
  }
}
