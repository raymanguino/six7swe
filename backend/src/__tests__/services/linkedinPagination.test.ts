import {
  classifyMoreBatch,
  countBaseCards,
  collectSearchBatches,
  moreBatchFromJobs,
  type MoreBatch,
} from '../../services/jobFetchers/linkedin/pagination';
import {
  DEFAULT_MAX_EXTRA_BATCHES,
  MAX_EXTRA_BATCHES_CEILING,
  loadLinkedInSearchConfig,
} from '../../config/linkedinSearch';

const jobs = (...ids: Array<string>) => ids.map((source_job_id) => ({ source_job_id }));

function run(batches: Array<MoreBatch>, maxExtraBatches: number, first = jobs('1', '2', '3')) {
  const starts: Array<number> = [];
  const sleeps: Array<number> = [];
  const result = collectSearchBatches({
    firstBatch: first,
    fetchMore: async (start) => {
      starts.push(start);
      return batches[starts.length - 1] ?? { kind: 'empty' };
    },
    maxExtraBatches,
    pauseMs: 7,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  return { result, starts, sleeps };
}

describe('collectSearchBatches', () => {
  it('ends at once, without a pause or request, when the first page had no cards', async () => {
    const fetchMore = jest.fn();
    const sleep = jest.fn();
    const collected = await collectSearchBatches({
      firstBatch: [],
      firstBatchCards: 0,
      fetchMore,
      maxExtraBatches: 3,
      pauseMs: 7,
      sleep,
    });
    expect(fetchMore).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
    expect(collected).toEqual({ jobs: [], extraBatches: 0, endedBecause: 'empty' });
  });

  it('steps start by the cards each request returned and pauses before each one', async () => {
    const { result, starts, sleeps } = run(
      [
        { kind: 'jobs', jobs: jobs('4', '5'), cards: 3 },
        { kind: 'jobs', jobs: jobs('6', '7', '8', '9'), cards: 4 },
      ],
      2,
    );
    const collected = await result;
    // The second batch had 3 cards but only 2 could be read: start counts cards.
    expect(starts).toEqual([3, 6]);
    expect(sleeps).toEqual([7, 7]);
    expect(collected.jobs.map((j) => j.source_job_id)).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
      '7',
      '8',
      '9',
    ]);
    expect(collected.endedBecause).toBe('limit');
  });

  it('stops at the batch limit', async () => {
    const { result, starts } = run(
      [
        { kind: 'jobs', jobs: jobs('4'), cards: 1 },
        { kind: 'jobs', jobs: jobs('5'), cards: 1 },
        { kind: 'jobs', jobs: jobs('6'), cards: 1 },
      ],
      2,
    );
    expect((await result).jobs).toHaveLength(5);
    expect(starts).toHaveLength(2);
  });

  it('loads nothing more when the limit is 0', async () => {
    const { result, starts } = run([], 0);
    expect((await result).jobs).toHaveLength(3);
    expect(starts).toEqual([]);
  });

  it('stops on an empty batch', async () => {
    const { result } = run([{ kind: 'jobs', jobs: jobs('4'), cards: 1 }, { kind: 'empty' }], 5);
    const collected = await result;
    expect(collected.endedBecause).toBe('empty');
    expect(collected.extraBatches).toBe(1);
  });

  it('stops on a sign-in wall and keeps what it has', async () => {
    const { result } = run(
      [
        { kind: 'jobs', jobs: jobs('4'), cards: 1 },
        { kind: 'stopped', reason: 'redirected to /authwall' },
      ],
      5,
    );
    const collected = await result;
    expect(collected.endedBecause).toBe('stopped');
    expect(collected.stopReason).toBe('redirected to /authwall');
    expect(collected.jobs).toHaveLength(4);
  });

  it('stops, keeping what it has, when a batch of cards is unreadable', async () => {
    const snapshot = {
      url: 'https://www.linkedin.com/jobs-guest/x',
      title: '',
      html: '<li><div class="base-card"></div></li>',
    };
    const unreadable = moreBatchFromJobs(snapshot, []);
    expect(unreadable.kind).toBe('stopped');
    const { result } = run([{ kind: 'jobs', jobs: jobs('4'), cards: 1 }, unreadable], 5);
    const collected = await result;
    expect(collected.endedBecause).toBe('stopped');
    expect(collected.stopReason).toBe(
      unreadable.kind === 'stopped' ? unreadable.reason : undefined,
    );
    expect(collected.jobs).toHaveLength(4);
  });

  it('reads a batch with jobs as jobs', () => {
    const snapshot = { url: 'u', title: '', html: '<div class="base-card"></div>' };
    expect(moreBatchFromJobs(snapshot, jobs('9'))).toEqual({
      kind: 'jobs',
      jobs: jobs('9'),
      cards: 1,
    });
  });

  it('drops job ids already seen and stops when a batch adds none', async () => {
    const { result, starts } = run(
      [
        { kind: 'jobs', jobs: jobs('3', '4'), cards: 2 },
        { kind: 'jobs', jobs: jobs('1', '4'), cards: 2 },
        { kind: 'jobs', jobs: jobs('9'), cards: 1 },
      ],
      5,
    );
    const collected = await result;
    expect(collected.jobs.map((j) => j.source_job_id)).toEqual(['1', '2', '3', '4']);
    expect(collected.endedBecause).toBe('duplicates');
    expect(starts).toHaveLength(2);
  });
});

describe('collectSearchBatches start offset', () => {
  it('begins after every card of the first page, readable or not', async () => {
    const starts: Array<number> = [];
    await collectSearchBatches({
      firstBatch: jobs('1', '2'),
      firstBatchCards: 5,
      fetchMore: async (start) => {
        starts.push(start);
        return { kind: 'empty' };
      },
      maxExtraBatches: 1,
      pauseMs: 0,
      sleep: async () => undefined,
    });
    expect(starts).toEqual([5]);
  });
});

describe('countBaseCards', () => {
  it('counts base-card elements, not their parts', () => {
    const html =
      '<li><div class="base-card relative">a</div></li><li><div class="base-card">b</div>' +
      '<a class="base-card__full-link">c</a></li>';
    expect(countBaseCards(html)).toBe(2);
    expect(countBaseCards('<body></body>')).toBe(0);
  });
});

describe('classifyMoreBatch', () => {
  const snap = (
    html: string,
    url = 'https://www.linkedin.com/jobs-guest/jobs/api/x',
    title = '',
  ) => ({
    url,
    title,
    html,
  });

  it('reads cards', () => {
    expect(classifyMoreBatch(snap('<li><div class="base-card">x</div></li>'))).toEqual({
      kind: 'cards',
    });
  });

  it('treats an empty body as the end of the results', () => {
    expect(classifyMoreBatch(snap('<html><head></head><body></body></html>'))).toEqual({
      kind: 'empty',
    });
  });

  it('stops on a throttled or failed response even with an empty body', () => {
    const empty = snap('<html><head></head><body></body></html>');
    expect(classifyMoreBatch(empty, 429)).toEqual({
      kind: 'stopped',
      reason: 'rate limited (HTTP 429)',
    });
    expect(classifyMoreBatch(empty, 500)).toEqual({ kind: 'stopped', reason: 'HTTP 500' });
    expect(classifyMoreBatch(empty, 200)).toEqual({ kind: 'empty' });
  });

  it('stops on an auth wall redirect', () => {
    const outcome = classifyMoreBatch(
      snap('<html></html>', 'https://www.linkedin.com/authwall?x=1'),
    );
    expect(outcome.kind).toBe('stopped');
  });

  it('names a rate limit even when LinkedIn serves its sign-in page with the 429', () => {
    const signIn = snap(
      '<html><body><h1>Welcome to your professional community</h1></body></html>',
      'https://www.linkedin.com/',
      'LinkedIn: Log In or Sign Up',
    );
    expect(classifyMoreBatch(signIn, 429)).toEqual({
      kind: 'stopped',
      reason: 'rate limited (HTTP 429)',
    });
  });

  it('stops on an unrecognised page with text', () => {
    expect(classifyMoreBatch(snap('<body>Something else</body>')).kind).toBe('stopped');
  });
});

describe('loadLinkedInSearchConfig', () => {
  const load = (value?: string) => {
    const warnings: Array<string> = [];
    const config = loadLinkedInSearchConfig({ LINKEDIN_MAX_EXTRA_BATCHES: value }, (m) =>
      warnings.push(m),
    );
    return { max: config.maxExtraBatches, warnings };
  };

  it('defaults silently when unset or blank', () => {
    expect(load(undefined)).toEqual({ max: DEFAULT_MAX_EXTRA_BATCHES, warnings: [] });
    expect(load('  ')).toEqual({ max: DEFAULT_MAX_EXTRA_BATCHES, warnings: [] });
  });

  it('accepts whole numbers, including 0, and clamps to the ceiling', () => {
    expect(load('0')).toEqual({ max: 0, warnings: [] });
    expect(load('3')).toEqual({ max: 3, warnings: [] });
    expect(load('24')).toEqual({ max: 24, warnings: [] });
    expect(load('999')).toEqual({ max: MAX_EXTRA_BATCHES_CEILING, warnings: [] });
  });

  it.each(['-1', 'abc', '2.5', '0x5', '1e1'])('warns and defaults on %s', (value) => {
    const { max, warnings } = load(value);
    expect(max).toBe(DEFAULT_MAX_EXTRA_BATCHES);
    expect(warnings).toHaveLength(1);
  });
});
