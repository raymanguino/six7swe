import { Page } from 'puppeteer';
import type { FastifyBaseLogger } from 'fastify';
import type { JobInput } from '../../../db/api/job';
import {
  parseJobCriteria,
  unreadJobCriteria,
  type JobCriterion,
} from '../../../domain/jobHunt/jobCriteria';

/** One row of the job page's criteria list (seniority level, employment type, ...). */
const JOB_CRITERIA_ITEM_SELECTOR = '.description__job-criteria-item';

export async function jobListFromPage(
  page: Page
): Promise<Array<Partial<JobInput>>> {

  const jobCardsSelector = '.base-card';

  const jobs = await page.evaluate((selector) => {
    const attribute = 'data-entity-urn';
    const jobElements = document.querySelectorAll(selector);

    const result: Array<Partial<JobInput>> = [];

    jobElements.forEach(element => {
      const id = element.getAttribute(attribute);
      if (!id) return;

      const jobId = id.split(':').pop() ?? "";
      if (!jobId) return;

      const jobLink = element.querySelector('a');
      if (!jobLink) return;

      result.push({ 
        source_job_id: jobId, 
        link: jobLink?.href ?? "",
      });
    });

    return result;
  }, jobCardsSelector);

  return jobs;
}

export async function jobDetailsFromPage(
  job: Partial<JobInput>,
  page: Page,
  logger?: FastifyBaseLogger,
): Promise<JobInput | null> {
  await page.goto(job.link!, { waitUntil: 'networkidle2' });

  const titleSelector = 'top-card-layout__title';
  await page.waitForSelector(`.${titleSelector}`, { timeout: 10000 });
  const title = await page.$eval(
    `.${titleSelector}`,
    (el) => el.textContent?.trim() ?? ''
  );
  job.title = title;

  const companySelector = 'topcard__org-name-link';
  await page.waitForSelector(`.${companySelector}`, { timeout: 10000 });
  const company = await page.$eval(`.${companySelector}`, el => el.textContent?.trim() ?? '');
  job.company = company;

  const locationSelector = 'topcard__flavor--bullet';
  await page.waitForSelector(`.${locationSelector}`, { timeout: 10000 });
  const location = await page.$eval(`.${locationSelector}`, el => el.textContent?.trim() ?? '');
  job.location = location;

  const datePostedSelector = 'posted-time-ago__text';
  await page.waitForSelector(`.${datePostedSelector}`, { timeout: 10000 });
  const datePosted = await page.$eval(`.${datePostedSelector}`, el => el.textContent?.trim() ?? '');
  job.datePosted = datePosted;

  const descriptionSelector = '.show-more-less-html__markup';
  await page.waitForSelector(descriptionSelector, { timeout: 10000 });
  const description = await page.$eval(descriptionSelector, el => el.textContent?.trim() ?? '');
  job.description = description;

  // The criteria list is on the page already loaded for the description, so
  // reading it costs no request. It is not waited for: a page without it
  // leaves both values unknown, and an unknown value never drops a job (#350).
  const criteria = await page.$$eval(JOB_CRITERIA_ITEM_SELECTOR, (items) =>
    items.map(
      (item): JobCriterion => ({
        header: item.querySelector('.description__job-criteria-subheader')?.textContent ?? '',
        value: item.querySelector('.description__job-criteria-text')?.textContent ?? '',
      }),
    ),
  );
  const unread = unreadJobCriteria(criteria);
  if (unread.length > 0) {
    logger?.warn({ link: job.link, unread }, 'Could not read the job page criteria');
  }
  const { seniorityLevel, employmentType } = parseJobCriteria(criteria);
  job.seniorityLevel = seniorityLevel;
  job.employmentType = employmentType;

  return job as JobInput;
}
