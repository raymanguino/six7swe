import {
  classifyMoreBatch,
  collectSearchBatches,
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
  it('steps start by the cards each request returned and pauses before each one', async () => {
    const { result, starts, sleeps } = run(
      [
        { kind: 'jobs', jobs: jobs('4', '5') },
        { kind: 'jobs', jobs: jobs('6', '7', '8', '9') },
      ],
      2,
    );
    const collected = await result;
    expect(starts).toEqual([3, 5]);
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
        { kind: 'jobs', jobs: jobs('4') },
        { kind: 'jobs', jobs: jobs('5') },
        { kind: 'jobs', jobs: jobs('6') },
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
    const { result } = run([{ kind: 'jobs', jobs: jobs('4') }, { kind: 'empty' }], 5);
    const collected = await result;
    expect(collected.endedBecause).toBe('empty');
    expect(collected.extraBatches).toBe(1);
  });

  it('stops on a sign-in wall and keeps what it has', async () => {
    const { result } = run(
      [
        { kind: 'jobs', jobs: jobs('4') },
        { kind: 'stopped', reason: 'redirected to /authwall' },
      ],
      5,
    );
    const collected = await result;
    expect(collected.endedBecause).toBe('stopped');
    expect(collected.stopReason).toBe('redirected to /authwall');
    expect(collected.jobs).toHaveLength(4);
  });

  it('drops job ids already seen and stops when a batch adds none', async () => {
    const { result, starts } = run(
      [
        { kind: 'jobs', jobs: jobs('3', '4') },
        { kind: 'jobs', jobs: jobs('1', '4') },
        { kind: 'jobs', jobs: jobs('9') },
      ],
      5,
    );
    const collected = await result;
    expect(collected.jobs.map((j) => j.source_job_id)).toEqual(['1', '2', '3', '4']);
    expect(collected.endedBecause).toBe('duplicates');
    expect(starts).toHaveLength(2);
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

  it('stops on an auth wall redirect', () => {
    const outcome = classifyMoreBatch(
      snap('<html></html>', 'https://www.linkedin.com/authwall?x=1'),
    );
    expect(outcome.kind).toBe('stopped');
  });

  it('stops on an unrecognised page with text', () => {
    expect(classifyMoreBatch(snap('<body>Something else</body>')).kind).toBe('stopped');
  });
});

describe('loadLinkedInSearchConfig', () => {
  it('defaults, accepts 0, clamps, and ignores junk', () => {
    expect(loadLinkedInSearchConfig({}).maxExtraBatches).toBe(DEFAULT_MAX_EXTRA_BATCHES);
    expect(loadLinkedInSearchConfig({ LINKEDIN_MAX_EXTRA_BATCHES: '0' }).maxExtraBatches).toBe(0);
    expect(loadLinkedInSearchConfig({ LINKEDIN_MAX_EXTRA_BATCHES: '3' }).maxExtraBatches).toBe(3);
    expect(loadLinkedInSearchConfig({ LINKEDIN_MAX_EXTRA_BATCHES: '999' }).maxExtraBatches).toBe(
      MAX_EXTRA_BATCHES_CEILING,
    );
    expect(loadLinkedInSearchConfig({ LINKEDIN_MAX_EXTRA_BATCHES: 'x' }).maxExtraBatches).toBe(
      DEFAULT_MAX_EXTRA_BATCHES,
    );
    expect(loadLinkedInSearchConfig({ LINKEDIN_MAX_EXTRA_BATCHES: '-1' }).maxExtraBatches).toBe(
      DEFAULT_MAX_EXTRA_BATCHES,
    );
  });
});
