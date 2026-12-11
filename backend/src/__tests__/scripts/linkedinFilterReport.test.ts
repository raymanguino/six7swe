import { buildLinkedInJobListUrl } from '../../services/jobFetchers/linkedin/url';
import {
  BASELINE_FILTERS,
  FILTER_VARIANTS,
  compareIds,
  isBlockedPage,
  matchFacts,
  parsePostedAgoSeconds,
  verdictFor,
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
  it('spots the sign-in wall by path or title', () => {
    expect(isBlockedPage('https://www.linkedin.com/authwall?trk=bf', 'Sign Up | LinkedIn')).toBe(
      true,
    );
    expect(isBlockedPage('https://www.linkedin.com/', 'Log In or Sign Up | LinkedIn')).toBe(true);
    expect(isBlockedPage('https://www.linkedin.com/jobs/view/123/', 'Engineer | Acme')).toBe(false);
  });
});

describe('verdictFor', () => {
  const baseline = ids(0, 50);

  it('is ignored when the variant overlaps the baseline as much as two baselines do', () => {
    const runs = [run(baseline, 'f_E', ids(2, 50)), run(ids(1, 51), 'f_E', ids(0, 49))];
    expect(verdictFor('f_E', runs, []).verdict).toBe('ignored');
  });

  it('is honoured when the results change and the job pages agree', () => {
    const runs = [run(baseline, 'f_E', ids(100, 110)), run(baseline, 'f_E', ids(100, 111))];
    const result = verdictFor('f_E', runs, ['match', 'match', 'unknown']);
    expect(result.verdict).toBe('honoured');
    expect(result.reason).toContain('2/2 job pages match');
  });

  it('is inconclusive when the results change but the pages contradict the filter', () => {
    const runs = [run(baseline, 'f_E', ids(100, 110))];
    expect(verdictFor('f_E', runs, ['mismatch', 'mismatch', 'match']).verdict).toBe('inconclusive');
  });

  it('is inconclusive when a search was blocked or a run is missing', () => {
    const blocked: RunResult = {
      baseline: { ok: true, ids: baseline },
      variants: { f_VJ: { ok: false, error: 'redirected to /authwall' } },
    };
    expect(verdictFor('f_VJ', [blocked], []).verdict).toBe('inconclusive');
    expect(verdictFor('f_VJ', [run(baseline, 'f_VJ', baseline)], [], 2).verdict).toBe(
      'inconclusive',
    );
    expect(verdictFor('f_VJ', [], []).verdict).toBe('inconclusive');
  });

  it('is inconclusive when the baseline is empty', () => {
    expect(verdictFor('f_JT', [run([], 'f_JT', [])], []).verdict).toBe('inconclusive');
  });
});
