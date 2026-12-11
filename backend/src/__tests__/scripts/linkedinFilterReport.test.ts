import { buildLinkedInJobListUrl } from '../../services/jobFetchers/linkedin/url';
import {
  BASELINE_FILTERS,
  FILTER_VARIANTS,
  compareIds,
  isBlockedPage,
  classifyJobPage,
  matchFacts,
  parseArgs,
  parsePostedAgoSeconds,
  verdictFor,
  type FactMatch,
  type FilterParam,
  type JobPageFacts,
  type RunResult,
} from '../../../scripts/linkedin-filter-report';

const FILTER_PARAMS = ['f_VJ', 'f_E', 'f_WT', 'f_JT', 'f_TPR'];

function filterParams(url: string): Record<string, string> {
  const params = new URL(url).searchParams;
  return Object.fromEntries(
    FILTER_PARAMS.flatMap((p) => {
      const value = params.get(p);
      return value === null ? [] : [[p, value]];
    }),
  );
}

function facts(overrides: Partial<JobPageFacts> = {}): JobPageFacts {
  return {
    criteria: {},
    location: 'Toronto, ON',
    title: 'Software Engineer',
    postedAgo: '',
    verifiedShown: false,
    bodyTextLength: 2000,
    ...overrides,
  };
}

function run(baseline: string[], param: FilterParam, variant: string[]): RunResult {
  return {
    baseline: { ok: true, ids: baseline },
    variants: { [param]: { ok: true, ids: variant } },
  };
}

const ids = (from: number, to: number): string[] =>
  Array.from({ length: to - from }, (_, i) => String(from + i));

describe('FILTER_VARIANTS', () => {
  it('sends only f_TPR for the baseline', () => {
    expect(filterParams(buildLinkedInJobListUrl(['x'], '1', BASELINE_FILTERS))).toEqual({
      f_TPR: 'r604800',
    });
  });

  it('changes exactly one filter parameter from the baseline per variant', () => {
    expect(FILTER_VARIANTS.map((v) => v.param)).toEqual(['f_VJ', 'f_E', 'f_WT', 'f_JT', 'f_TPR']);
    for (const variant of FILTER_VARIANTS) {
      const sent = filterParams(buildLinkedInJobListUrl(['x'], '1', variant.filters));
      const changed = FILTER_PARAMS.filter(
        (p) => sent[p] !== (p === 'f_TPR' ? 'r604800' : undefined),
      );
      expect(changed).toEqual([variant.param]);
    }
  });
});

describe('compareIds', () => {
  it('counts shared ids and the overlap', () => {
    expect(compareIds(['1', '2', '3'], ['2', '3', '4', '4'])).toEqual({
      baselineCount: 3,
      variantCount: 2 + 1,
      shared: 2,
      jaccard: 0.5,
    });
  });

  it('treats two empty sets as identical', () => {
    expect(compareIds([], []).jaccard).toBe(1);
  });
});

describe('parsePostedAgoSeconds', () => {
  it.each([
    ['3 hours ago', 3 * 3600],
    ['1 minute ago', 60],
    ['2 weeks ago', 14 * 86400],
    ['Reposted 5 days ago', 5 * 86400],
    ['just now', null],
  ])('%s', (text, expected) => {
    expect(parsePostedAgoSeconds(text)).toBe(expected);
  });
});

describe('matchFacts', () => {
  it('reads the experience level and employment type from the criteria list', () => {
    expect(matchFacts('f_E', facts({ criteria: { 'Seniority level': 'Internship' } }))).toBe(
      'match',
    );
    expect(matchFacts('f_E', facts({ criteria: { 'Seniority level': 'Mid-Senior level' } }))).toBe(
      'mismatch',
    );
    expect(matchFacts('f_E', facts())).toBe('unknown');
    expect(matchFacts('f_JT', facts({ criteria: { 'Employment type': 'Contract' } }))).toBe(
      'match',
    );
    expect(matchFacts('f_JT', facts({ criteria: { 'Employment type': 'Full-time' } }))).toBe(
      'mismatch',
    );
  });

  it('counts remote only when the page says so, and never as a mismatch', () => {
    expect(matchFacts('f_WT', facts({ location: 'Canada (Remote)' }))).toBe('match');
    expect(matchFacts('f_WT', facts())).toBe('unknown');
  });

  it('allows an hour of slack on the one-hour window', () => {
    expect(matchFacts('f_TPR', facts({ postedAgo: '45 minutes ago' }))).toBe('match');
    expect(matchFacts('f_TPR', facts({ postedAgo: '2 hours ago' }))).toBe('match');
    expect(matchFacts('f_TPR', facts({ postedAgo: '3 days ago' }))).toBe('mismatch');
    expect(matchFacts('f_TPR', facts())).toBe('unknown');
  });

  it('counts verified only when a badge is shown', () => {
    expect(matchFacts('f_VJ', facts({ verifiedShown: true }))).toBe('match');
    expect(matchFacts('f_VJ', facts())).toBe('unknown');
  });
});

describe('isBlockedPage', () => {
  it('spots the sign-in wall by path', () => {
    expect(isBlockedPage('https://www.linkedin.com/authwall?trk=bf', '')).toBe(true);
    expect(isBlockedPage('https://www.linkedin.com/checkpoint/challenge/x', '')).toBe(true);
    expect(isBlockedPage('https://www.linkedin.com/jobs/view/123/', 'Engineer | Acme')).toBe(false);
  });

  it.each([
    'Sign Up | LinkedIn',
    'Log In or Sign Up | LinkedIn',
    'LinkedIn: Log In or Sign Up',
    'Security Verification | LinkedIn',
    'LinkedIn Login, Sign in | LinkedIn',
  ])('spots the wall title "%s"', (title) => {
    expect(isBlockedPage('https://www.linkedin.com/', title)).toBe(true);
  });

  it.each(['Login Engineer | Acme', 'Sign In Flow Developer at Acme | LinkedIn', 'Log In'])(
    'does not mistake the job title "%s" for a wall',
    (title) => {
      expect(isBlockedPage('https://www.linkedin.com/jobs/view/123/', title)).toBe(false);
    },
  );
});

describe('classifyJobPage', () => {
  const jobUrl = 'https://www.linkedin.com/jobs/view/123/';
  const none = { title: '', criteria: {} };

  it('reads a page with a top card title or a criteria list as a job', () => {
    expect(classifyJobPage(jobUrl, 'Engineer | Acme', facts())).toBe('job');
    expect(
      classifyJobPage(
        jobUrl,
        '',
        facts({ title: '', criteria: { 'Seniority level': 'Internship' } }),
      ),
    ).toBe('job');
  });

  it('blocks on a wall, or a page with neither that looks like a challenge', () => {
    expect(
      classifyJobPage('https://www.linkedin.com/authwall', 'Sign Up | LinkedIn', facts()),
    ).toBe('blocked');
    // The script challenge: no visible text at the job URL.
    expect(classifyJobPage(jobUrl, '', facts({ ...none, bodyTextLength: 0 }))).toBe('blocked');
    // Sent away from /jobs/view/.
    expect(classifyJobPage('https://www.linkedin.com/', 'LinkedIn', facts(none))).toBe('blocked');
  });

  it('skips a closed or removed posting instead of stopping', () => {
    expect(classifyJobPage(jobUrl, 'Acme | LinkedIn', facts(none))).toBe('unreadable');
  });
});

describe('parseArgs', () => {
  it('skips the leading -- that pnpm passes through', () => {
    const args = parseArgs(['--', '--runs', '3', '--only', 'f_VJ', '--keyword', 'Go']);
    expect(args).toMatchObject({ runs: 3, only: ['f_VJ'], keywords: ['Go'] });
  });

  it('defaults to two runs and Software Engineer', () => {
    expect(parseArgs([])).toMatchObject({ runs: 2, details: 5, keywords: ['Software Engineer'] });
  });

  it('refuses fewer than two runs, a delay under 3 s and unknown filters', () => {
    expect(() => parseArgs(['--runs', '1'])).toThrow('--runs');
    expect(() => parseArgs(['--delay-ms', '1000'])).toThrow('--delay-ms');
    expect(() => parseArgs(['--only', 'f_XX'])).toThrow('--only');
    expect(() => parseArgs(['--bogus'])).toThrow('Unknown argument');
  });
});

describe('verdictFor', () => {
  const baseline = ids(0, 50);
  const changed = [run(baseline, 'f_E', ids(100, 110)), run(baseline, 'f_E', ids(100, 111))];

  it('is ignored when the variant overlaps the baseline as much as two baselines do', () => {
    const runs = [run(baseline, 'f_E', ids(2, 50)), run(ids(1, 51), 'f_E', ids(0, 49))];
    expect(verdictFor('f_E', runs, [], 'complete').verdict).toBe('ignored');
    expect(verdictFor('f_E', runs, [], 'not-requested').verdict).toBe('ignored');
  });

  it('is honoured when the results change and the job pages agree', () => {
    const result = verdictFor('f_E', changed, ['match', 'match', 'unknown'], 'complete');
    expect(result.verdict).toBe('honoured');
    expect(result.reason).toContain('2 of 3 readable job pages match, 2 show the value');
  });

  it('is unconfirmed, not honoured, when no job page shows a match', () => {
    for (const [matches, details] of [
      [['unknown', 'unknown'], 'complete'],
      [[], 'complete'],
      [[], 'not-requested'],
    ] as const) {
      const result = verdictFor('f_E', changed, matches, details);
      expect(result.verdict).toBe('inconclusive');
      expect(result.reason).toContain('results changed, unconfirmed');
    }
  });

  it('is inconclusive when the results change but the pages contradict the filter', () => {
    expect(verdictFor('f_E', changed, ['mismatch', 'mismatch', 'match'], 'complete').verdict).toBe(
      'inconclusive',
    );
  });

  it('still reports ignored when a block stopped the check during its job pages', () => {
    const runs = [run(baseline, 'f_E', ids(2, 50)), run(ids(1, 51), 'f_E', ids(0, 49))];
    expect(verdictFor('f_E', runs, [], 'stopped').verdict).toBe('ignored');
  });

  it('is inconclusive when the results changed but a block stopped the check before its pages', () => {
    const result = verdictFor('f_E', changed, ['match'], 'stopped');
    expect(result.verdict).toBe('inconclusive');
    expect(result.reason).toContain('stopped before its job pages');
  });

  it('leaves unreadable pages out', () => {
    const result = verdictFor('f_E', changed, ['match', 'unreadable', 'unreadable'], 'complete');
    expect(result.verdict).toBe('honoured');
    expect(result.reason).toContain('1 of 1 readable');
  });

  it.each(['f_WT', 'f_VJ'] as const)(
    'needs two matches and a majority of readable pages for %s, whose pages cannot contradict it',
    (param) => {
      const changedFor = [run(baseline, param, ids(100, 110)), run(baseline, param, ids(100, 111))];
      const verdict = (matches: FactMatch[]) =>
        verdictFor(param, changedFor, matches, 'complete').verdict;
      expect(verdict(['match', 'unknown', 'unknown', 'unknown', 'unknown'])).toBe('inconclusive');
      expect(verdict(['match', 'match', 'unknown', 'unknown', 'unknown'])).toBe('inconclusive');
      expect(verdict(['match', 'match', 'unknown', 'unknown'])).toBe('inconclusive');
      expect(verdict(['match', 'match', 'match', 'unknown', 'unreadable'])).toBe('honoured');
      expect(verdict(['match'])).toBe('inconclusive');
    },
  );

  it('says when a variant returned no jobs', () => {
    const runs = [run(baseline, 'f_E', []), run(baseline, 'f_E', ids(100, 101))];
    expect(verdictFor('f_E', runs, [], 'complete').reason).toContain(
      'the variant returned no jobs in run 1',
    );
  });

  it('needs two runs to measure the noise floor', () => {
    const result = verdictFor('f_E', [run(baseline, 'f_E', ids(100, 110))], ['match'], 'complete');
    expect(result.verdict).toBe('inconclusive');
    expect(result.reason).toContain('at least 2 runs');
  });

  it('is inconclusive when a search was blocked or a run is missing', () => {
    const blocked: RunResult = {
      baseline: { ok: true, ids: baseline },
      variants: { f_VJ: { ok: false, error: 'redirected to /authwall' } },
    };
    expect(verdictFor('f_VJ', [blocked, blocked], [], 'complete').verdict).toBe('inconclusive');
    expect(verdictFor('f_VJ', [run(baseline, 'f_VJ', baseline)], [], 'complete', 2).verdict).toBe(
      'inconclusive',
    );
    expect(verdictFor('f_VJ', [], [], 'complete').verdict).toBe('inconclusive');
  });

  it('is inconclusive when the baseline is empty', () => {
    const runs = [run([], 'f_JT', []), run([], 'f_JT', [])];
    expect(verdictFor('f_JT', runs, [], 'complete').verdict).toBe('inconclusive');
  });
});
