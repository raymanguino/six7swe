import { writeFileSync } from 'node:fs';
import type { Browser } from 'puppeteer';
import { buildJobSearchQuery } from '../src/domain/jobHunt/jobs';
import { LinkedIn, newBrowser, newPage } from '../src/services/jobFetchers';
import { buildLinkedInJobListUrl } from '../src/services/jobFetchers/linkedin/url';
import { describeError } from '../src/util/describeError';
import {
  BASELINE_FILTERS,
  FILTER_VARIANTS,
  compareIds,
  isBlockedPage,
  matchFacts,
  verdictFor,
  type FactMatch,
  type FilterParam,
  type JobPageFacts,
  type RunResult,
  type SearchOutcome,
} from './linkedin-filter-report';

/**
 * Checks which LinkedIn filters the logged-out job search honours (#340).
 *
 * Runs the scraper worker's own search (`LinkedIn.fetchSearchResults`: headless Chrome, logged
 * out, the URL from `buildLinkedInJobListUrl`) for a baseline and for the baseline plus one
 * filter at a time, compares the job ids, then opens a few job pages per variant to see whether
 * they match the filter. Method and results: docs/linkedin-logged-out-filters.md.
 *
 * Polite by design: one page at a time, a delay between page loads, and it stops at the first
 * sign-in wall or challenge rather than retrying around it (the affected filters are reported
 * inconclusive).
 *
 * Usage: pnpm --filter @six7swe/backend linkedin:filters -- [--keyword "Software Engineer"]...
 *   [--geo 105149290] [--runs 2] [--details 5] [--delay-ms 8000] [--only f_VJ]... [--out file.json]
 */

interface Args {
  keywords: string[];
  geoId: string;
  runs: number;
  details: number;
  delayMs: number;
  only: FilterParam[];
  out: string | null;
}

const PARAMS: readonly FilterParam[] = FILTER_VARIANTS.map((variant) => variant.param);

function positiveInt(flag: string, value: string | undefined, min: number): number {
  const parsed = Number(value);
  if (!value || !Number.isInteger(parsed) || parsed < min) {
    throw new Error(`${flag} requires an integer >= ${min}, got "${value ?? ''}"`);
  }
  return parsed;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    keywords: [],
    geoId: '105149290',
    runs: 2,
    details: 5,
    delayMs: 8000,
    only: [],
    out: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = argv[i + 1];
    switch (arg) {
      case '--keyword':
        if (!value) throw new Error('--keyword requires a value');
        args.keywords.push(value);
        break;
      case '--geo':
        if (!value) throw new Error('--geo requires a value');
        args.geoId = value;
        break;
      case '--runs':
        args.runs = positiveInt(arg, value, 1);
        break;
      case '--details':
        args.details = positiveInt(arg, value, 0);
        break;
      case '--delay-ms':
        // Never faster than 3 s between page loads.
        args.delayMs = positiveInt(arg, value, 3000);
        break;
      case '--only':
        if (!PARAMS.includes(value as FilterParam)) {
          throw new Error(`--only must be one of ${PARAMS.join(', ')}, got "${value ?? ''}"`);
        }
        args.only.push(value as FilterParam);
        break;
      case '--out':
        if (!value) throw new Error('--out requires a file path');
        args.out = value;
        break;
      default:
        throw new Error(`Unknown argument "${arg}"`);
    }
    i += 1;
  }
  if (args.keywords.length === 0) args.keywords.push('Software Engineer');
  return args;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function log(line: string): void {
  process.stdout.write(`${line}\n`);
}

/** Raised at the first sign-in wall or challenge: the whole check stops there. */
class BlockedError extends Error {}

async function search(args: Args, filters: typeof BASELINE_FILTERS): Promise<SearchOutcome> {
  const query = buildJobSearchQuery({ keywords: args.keywords, geoId: args.geoId, filters });
  const fetcher = new LinkedIn();
  try {
    const { jobs } = await fetcher.fetchSearchResults(query, 0);
    return { ok: true, ids: jobs.flatMap((job) => (job.source_job_id ? [job.source_job_id] : [])) };
  } catch (error) {
    return { ok: false, error: describeError(error) };
  } finally {
    await fetcher.close();
  }
}

/** Reads what a logged-out job page shows about the filters. */
async function readJobPage(browser: Browser, id: string): Promise<JobPageFacts> {
  const page = await newPage(browser);
  try {
    await page.goto(`https://www.linkedin.com/jobs/view/${id}/`, { waitUntil: 'networkidle2' });
    const title = await page.title();
    if (isBlockedPage(page.url(), title)) {
      throw new BlockedError(
        `job ${id}: LinkedIn served "${title}" at ${new URL(page.url()).pathname}`,
      );
    }
    return await page.evaluate(() => {
      const text = (selector: string): string =>
        document.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
      const criteria: Record<string, string> = {};
      document.querySelectorAll('.description__job-criteria-item').forEach((item) => {
        const key = item.querySelector('.description__job-criteria-subheader')?.textContent?.trim();
        const value = item.querySelector('.description__job-criteria-text')?.textContent?.trim();
        if (key && value) criteria[key] = value;
      });
      const topCard = document.querySelector('.top-card-layout');
      return {
        criteria,
        location: text('.topcard__flavor--bullet'),
        title: text('.top-card-layout__title'),
        postedAgo: text('.posted-time-ago__text'),
        verifiedShown:
          !!topCard?.querySelector('[class*="verif"], [aria-label*="erified"]') ||
          /\bverified\b/i.test(topCard?.textContent ?? ''),
      };
    });
  } finally {
    await page.close().catch(() => undefined);
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const variants = FILTER_VARIANTS.filter(
    (variant) => args.only.length === 0 || args.only.includes(variant.param),
  );
  log(`Keywords ${JSON.stringify(args.keywords)}, geoId ${args.geoId}, ${args.runs} run(s).`);
  log(`Baseline: ${buildLinkedInJobListUrl(args.keywords, args.geoId, BASELINE_FILTERS)}`);

  const runs: RunResult[] = [];
  const matches: Partial<Record<FilterParam, FactMatch[]>> = {};
  const pages: Record<string, JobPageFacts> = {};
  let stopped: string | null = null;

  try {
    for (let r = 0; r < args.runs; r += 1) {
      log(`\nRun ${r + 1}`);
      const baseline = await search(args, BASELINE_FILTERS);
      const run: RunResult = { baseline, variants: {} };
      runs.push(run);
      if (!baseline.ok) throw new BlockedError(`baseline: ${baseline.error}`);
      log(`  baseline: ${baseline.ids.length} jobs`);

      for (const variant of variants) {
        await sleep(args.delayMs);
        const outcome = await search(args, variant.filters);
        run.variants[variant.param] = outcome;
        if (!outcome.ok) throw new BlockedError(`${variant.param}: ${outcome.error}`);
        const c = compareIds(baseline.ids, outcome.ids);
        log(
          `  ${variant.description}: ${c.variantCount} jobs, ${c.shared} shared with the ` +
            `baseline (overlap ${c.jaccard.toFixed(2)})`,
        );
      }
      await sleep(args.delayMs);
    }

    if (args.details > 0) {
      const browser = await newBrowser();
      try {
        const last = runs[runs.length - 1];
        for (const variant of variants) {
          const outcome = last?.variants[variant.param];
          const ids = outcome?.ok ? outcome.ids.slice(0, args.details) : [];
          const found: FactMatch[] = (matches[variant.param] = []);
          for (const id of ids) {
            const facts = pages[id] ?? (await readJobPage(browser, id));
            pages[id] = facts;
            found.push(matchFacts(variant.param, facts));
            await sleep(args.delayMs);
          }
          log(`  ${variant.param} job pages: ${found.join(', ') || 'none read'}`);
        }
      } finally {
        await browser.close();
      }
    }
  } catch (error) {
    if (!(error instanceof BlockedError)) throw error;
    stopped = error.message;
    log(`\nStopped: LinkedIn blocked or failed a request (${stopped}). No retry was made.`);
  }

  log('\nVerdicts');
  const verdicts = variants.map((variant) =>
    verdictFor(variant.param, runs, matches[variant.param] ?? [], args.runs),
  );
  for (const v of verdicts) log(`  ${v.param}: ${v.verdict} (${v.reason})`);

  if (args.out) {
    writeFileSync(
      args.out,
      JSON.stringify({ args, stopped, runs, matches, pages, verdicts }, null, 2),
      'utf8',
    );
    log(`\nWrote ${args.out}`);
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${describeError(error)}\n`);
  process.exitCode = 1;
});
