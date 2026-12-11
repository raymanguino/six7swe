import { Browser, TimeoutError, type Page } from 'puppeteer';
import type { FastifyBaseLogger } from 'fastify';
import type { JobInput } from '../../../db/api/job';
import type { JobSearchQuery } from '../../../domain/jobHunt/jobs';
import { retry } from '../../../util';
import { JobFetcher, JobFetcherSearchResults, newBrowser, newPage } from '..';
import { loadLinkedInSearchConfig } from '../../../config/linkedinSearch';
import { buildLinkedInJobListUrl, buildLinkedInSeeMoreUrl, sanitizeJobLink } from './url';
import {
  classifyMoreBatch,
  collectSearchBatches,
  countBaseCards,
  moreBatchFromJobs,
  type MoreBatch,
} from './pagination';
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
const SEARCH_RETRY_DELAY_MS = 2500;

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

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

  constructor(private readonly logger?: FastifyBaseLogger) {}

  private async getBrowser(): Promise<Browser> {
    if (!this.browser) {
      this.browser = await newBrowser();
    }
    return this.browser;
  }

  /**
   * The first search page, then up to `LINKEDIN_MAX_EXTRA_BATCHES` more from
   * "See more jobs" (#351). Only the first page can fail the search: a later
   * batch that is blocked, empty or unreadable (cards the scraper could not
   * read are a stop, not the end of the results) ends the loading and keeps
   * what was already found.
   */
  async fetchSearchResults(query: JobSearchQuery): Promise<JobFetcherSearchResults> {
    const first = await this.fetchFirstPage(query);
    const { maxExtraBatches, pauseMs } = loadLinkedInSearchConfig(process.env, (message) =>
      this.logger?.warn(message),
    );
    const collected = await collectSearchBatches({
      firstBatch: first.jobs,
      firstBatchCards: first.cards,
      fetchMore: (start) => this.fetchMoreBatch(query, start),
      maxExtraBatches,
      pauseMs,
      sleep: delay,
    });
    this.logger?.info(
      {
        found: collected.jobs.length,
        extraBatches: collected.extraBatches,
        endedBecause: collected.endedBecause,
        stopReason: collected.stopReason,
      },
      'LinkedIn search results loaded',
    );
    return { source: this.constructor.name, jobs: collected.jobs };
  }

  /** One "See more jobs" request: a single attempt, never throws. */
  private async fetchMoreBatch(query: JobSearchQuery, start: number): Promise<MoreBatch> {
    const url = buildLinkedInSeeMoreUrl(query.keywords, query.geoId, query.filters, start);
    const closeFailed = (err: unknown) =>
      this.logger?.warn({ err }, 'LinkedIn: closing a search page failed');
    let page: Page | undefined;
    try {
      page = await newPage(await this.getBrowser());
      const response = await page.goto(url, { waitUntil: 'networkidle2' });
      const snapshot: SearchPageSnapshot = {
        url: page.url(),
        title: await page.title(),
        html: await page.content(),
      };
      const outcome = classifyMoreBatch(snapshot, response?.status());
      if (outcome.kind !== 'cards') return outcome;
      const jobs = await scraper.jobListFromPage(page);
      for (const job of jobs) {
        if (job.link) job.link = sanitizeJobLink(job.link);
      }
      return moreBatchFromJobs(snapshot, jobs);
    } catch (error) {
      return { kind: 'stopped', reason: navigationFailureMessage(error) };
    } finally {
      await page?.close().catch(closeFailed);
    }
  }

  private async fetchFirstPage(
    query: JobSearchQuery,
  ): Promise<{ jobs: Array<Partial<JobInput>>; cards: number }> {
    const listUrl = buildLinkedInJobListUrl(query.keywords, query.geoId, query.filters);
    const browser = await this.getBrowser();

    // One retry on a fresh page: a block or a half-loaded page is often short-lived.
    const causes: Array<string> = [];
    for (let attempt = 0; attempt < SEARCH_ATTEMPTS; attempt++) {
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
          return { jobs: [], cards: 0 };
        }
        if (outcome.kind === 'cards') {
          const jobs = await scraper.jobListFromPage(page);
          if (jobs.length > 0) {
            for (const job of jobs) {
              if (job.link) {
                job.link = sanitizeJobLink(job.link);
              }
            }
            return { jobs, cards: countBaseCards(snapshot.html) };
          }
          causes.push(unreadableCardsMessage(snapshot));
        } else {
          causes.push(searchFailureMessage(outcome, snapshot));
        }
      } catch (error) {
        causes.push(navigationFailureMessage(error));
      } finally {
        await page
          .close()
          .catch((err: unknown) =>
            this.logger?.warn({ err }, 'LinkedIn: closing a search page failed'),
          );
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
              const detailedJob = await scraper.jobDetailsFromPage(job, page, this.logger);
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
