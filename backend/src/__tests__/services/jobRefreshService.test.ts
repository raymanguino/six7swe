import {
  createJobRefreshService,
  createJobRefreshRunner,
  RefreshInProgressError,
  ProfileNotFoundError,
  InvalidProfileLocationError,
} from '../../services/jobHunt/jobRefreshService';
import {
  ActiveRefreshExistsError,
  DAY_SECONDS,
  HOUR_SECONDS,
  WEEK_SECONDS,
  matchesJobCriteria,
  type DatePosted,
} from '../../domain/jobHunt';
import type { JobSearchQuery } from '../../domain/jobHunt/jobs';
import type { Job, Profile, RefreshStatus } from '../../db/schema/jobHunt';
import type { JobInput } from '../../db/api/job';
import type { FastifyBaseLogger } from 'fastify';
import type { JobKnowledgeSource } from '../../services/jobHunt/knowledgeSource';
import { matchJob } from '../../services/ai/jobMatch';
import { makeProfile } from '../fixtures/profile';

jest.mock('../../services/ai/jobMatch', () => ({ matchJob: jest.fn() }));

const matchJobMock = matchJob as jest.MockedFunction<typeof matchJob>;

/**
 * Guards the refresh single-flight contract.
 *
 * Two refreshes for the same profile would score the same jobs twice and
 * race on the status row, so a profile may only have one active refresh.
 * The check-then-insert sequence in the service is only a fast path; the
 * database rejects a second concurrent insert, and the service turns that
 * rejection into the same error the fast path raises.
 */

const logger = {
  error: () => undefined,
  warn: () => undefined,
  info: () => undefined,
  debug: () => undefined,
} as unknown as FastifyBaseLogger;

/**
 * A row the queue handed to `claimedBy`, asking for `requestedDatePosted`: a
 * preset by default, so the run never reads the last completed search.
 */
function claimedRow(
  claimedBy = 'worker-1',
  requestedDatePosted: DatePosted = '24h',
): RefreshStatus {
  return {
    id: 42,
    profileId: 1,
    status: 'PENDING',
    step: 'PENDING',
    description: '',
    createdAt: new Date(),
    updatedAt: new Date(),
    claimedBy,
    claimedAt: new Date(),
    heartbeatAt: new Date(),
    requestedDatePosted,
    searchWindowSeconds: null,
    kind: 'REFRESH',
  };
}

interface Stubs {
  getActiveRefreshForProfile: jest.Mock;
  enqueueRefresh: jest.Mock;
  getProfileById: jest.Mock;
}

/** The API's service: no job fetcher. */
function buildService(stubs: Stubs) {
  return createJobRefreshService({
    jobService: {} as never,
    profileJobService: {} as never,
    profileService: { getProfileById: stubs.getProfileById } as never,
    refreshStatusService: {
      getActiveRefreshForProfile: stubs.getActiveRefreshForProfile,
      enqueueRefresh: stubs.enqueueRefresh,
    } as never,
    knowledge: { source: null, ownerAuthId: null },
    logger,
  });
}

function makeStubs(overrides: Partial<Stubs> = {}): Stubs {
  return {
    getActiveRefreshForProfile: jest.fn().mockResolvedValue(null),
    enqueueRefresh: jest.fn().mockResolvedValue({ id: 42 }),
    getProfileById: jest.fn().mockResolvedValue(makeProfile()),
    ...overrides,
  };
}

describe('job refresh single-flight', () => {
  it('queues a refresh when the profile has none active', async () => {
    const stubs = makeStubs();
    const service = buildService(stubs);

    const result = await service.enqueue({ profileId: 1, datePosted: 'auto' });

    expect(result).toEqual({ refreshStatusId: 42 });
    expect(stubs.enqueueRefresh).toHaveBeenCalledWith(1, 'auto');
    // The API's service only queues: it cannot run a refresh.
    expect(service).not.toHaveProperty('runQueued');
  });

  it('rejects a second refresh while one is already active', async () => {
    const stubs = makeStubs({
      getActiveRefreshForProfile: jest.fn().mockResolvedValue({ id: 7, status: 'IN_PROGRESS' }),
    });
    const service = buildService(stubs);

    await expect(service.enqueue({ profileId: 1, datePosted: 'auto' })).rejects.toBeInstanceOf(
      RefreshInProgressError,
    );
    expect(stubs.enqueueRefresh).not.toHaveBeenCalled();
  });

  it('rejects a refresh that loses the insert race', async () => {
    // The check saw no active refresh, but another request inserted first.
    // The database rejected this insert, and the service must report it the
    // same way as the fast path.
    const stubs = makeStubs({
      enqueueRefresh: jest.fn().mockRejectedValue(new ActiveRefreshExistsError(1)),
    });
    const service = buildService(stubs);

    await expect(service.enqueue({ profileId: 1, datePosted: 'auto' })).rejects.toBeInstanceOf(
      RefreshInProgressError,
    );
  });

  it('does not swallow unrelated insert failures', async () => {
    const stubs = makeStubs({
      enqueueRefresh: jest.fn().mockRejectedValue(new Error('connection lost')),
    });
    const service = buildService(stubs);

    await expect(service.enqueue({ profileId: 1, datePosted: 'auto' })).rejects.toThrow(
      'connection lost',
    );
  });

  it('rejects a refresh for a profile that does not exist', async () => {
    const stubs = makeStubs({ getProfileById: jest.fn().mockResolvedValue(null) });
    const service = buildService(stubs);

    await expect(service.enqueue({ profileId: 99, datePosted: 'auto' })).rejects.toBeInstanceOf(
      ProfileNotFoundError,
    );
    expect(stubs.enqueueRefresh).not.toHaveBeenCalled();
  });
});

describe('job refresh geo id validation', () => {
  it('rejects a profile whose location is a city name', async () => {
    const stubs = makeStubs({
      getProfileById: jest.fn().mockResolvedValue(makeProfile({ location: 'Toronto, Ontario' })),
    });
    const service = buildService(stubs);

    await expect(service.enqueue({ profileId: 1, datePosted: 'auto' })).rejects.toBeInstanceOf(
      InvalidProfileLocationError,
    );
    expect(stubs.enqueueRefresh).not.toHaveBeenCalled();
  });

  it('rejects a profile with no location at all', async () => {
    const stubs = makeStubs({
      getProfileById: jest.fn().mockResolvedValue(makeProfile({ location: null })),
    });
    const service = buildService(stubs);

    await expect(service.enqueue({ profileId: 1, datePosted: 'auto' })).rejects.toBeInstanceOf(
      InvalidProfileLocationError,
    );
    expect(stubs.enqueueRefresh).not.toHaveBeenCalled();
  });

  it('accepts a numeric region id', async () => {
    const stubs = makeStubs();
    const service = buildService(stubs);

    await expect(service.enqueue({ profileId: 1, datePosted: 'auto' })).resolves.toEqual({
      refreshStatusId: 42,
    });
  });
});

describe('job refresh heartbeat', () => {
  it('heartbeats the claimed row as its claimant until the run ends', async () => {
    let finishFetch: () => void = () => undefined;
    const fetchDone = new Promise<void>((resolve) => {
      finishFetch = resolve;
    });
    const heartbeats: Array<[number, string]> = [];
    let beat: () => void = () => undefined;
    const beaten = new Promise<void>((resolve) => {
      beat = resolve;
    });
    const updates: string[] = [];
    const service = createJobRefreshRunner({
      // A long run that writes no status while it lasts, like a scoring phase.
      jobFetchService: { runJobFetch: () => fetchDone },
      jobService: {} as never,
      profileJobService: { pruneExcludedMatches: async () => undefined } as never,
      profileService: { getProfileById: jest.fn().mockResolvedValue(makeProfile()) } as never,
      refreshStatusService: {
        updateRefreshStatus: async (_id: number, by: string, options: { status?: string }) => {
          if (options.status) updates.push(`${by}:${options.status}`);
          return true;
        },
        heartbeatRefresh: async (id: number, claimedBy: string) => {
          heartbeats.push([id, claimedBy]);
          beat();
          return true;
        },
      } as never,
      knowledge: { source: null, ownerAuthId: null },
      logger,
      claimant: 'worker-1',
      heartbeatMs: 5,
    });

    const run = service.runQueued(claimedRow('worker-1'));

    await beaten;
    expect(heartbeats[0]).toEqual([42, 'worker-1']);

    finishFetch();
    await run;
    expect(updates).toContain('worker-1:COMPLETED');
    const afterRun = heartbeats.length;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(heartbeats).toHaveLength(afterRun);
  });
});

describe('job refresh claim fencing', () => {
  it('stops writing once the row is no longer its claim', async () => {
    const writes: Array<{ status?: string }> = [];
    let ended: () => void = () => undefined;
    const runEnded = new Promise<void>((resolve) => {
      ended = resolve;
    });
    const service = createJobRefreshRunner({
      jobFetchService: { runJobFetch: async () => ended() },
      jobService: {} as never,
      profileJobService: {} as never,
      profileService: { getProfileById: jest.fn().mockResolvedValue(makeProfile()) } as never,
      refreshStatusService: {
        // Reaped: every fenced write matches no row.
        updateRefreshStatus: async (_id: number, _by: string, options: { status?: string }) => {
          writes.push(options);
          return false;
        },
      } as never,
      knowledge: { source: null, ownerAuthId: null },
      logger,
      claimant: 'worker-1',
    });

    await service.runQueued(claimedRow());
    // The first write (STARTED) found the claim gone: no fetch, no FAILED write.
    expect(writes).toEqual([expect.objectContaining({ status: 'IN_PROGRESS' })]);
    await expect(Promise.race([runEnded.then(() => 'fetched'), 'not fetched'])).resolves.toBe(
      'not fetched',
    );
  });
});

describe('job refresh claim loss', () => {
  const OWNER_SUB = 'owner-sub';
  const MATCH = {
    score: 80,
    band: 'TOP' as const,
    analysis: 'Strong fit',
    matchedSkills: ['TypeScript'],
    gaps: [],
    summary: 'Good match',
  };

  function makeJob(id: number): Job {
    return {
      id,
      sourceId: 'LINKEDIN',
      sourceJobId: `src-${id}`,
      link: `https://example.com/jobs/${id}`,
      company: 'Acme',
      position: `Engineer ${id}`,
      description: 'Build TypeScript services',
      location: 'Remote',
      datePosted: null,
      hash: `hash-${id}`,
      requirements: null,
      requirementsHash: null,
      seniorityLevel: null,
      employmentType: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  }

  const jobs = [1, 2, 3, 4].map(makeJob);

  function makeKnowledge(version: number): JobKnowledgeSource {
    return {
      getVersion: jest.fn().mockResolvedValue(version),
      retrieve: jest.fn().mockResolvedValue({ version, chunks: [] }),
      getBackgroundSummary: jest.fn().mockResolvedValue([]),
      getSummary: jest.fn().mockResolvedValue({ documentCount: 1, updatedAt: null }),
    };
  }

  /**
   * A run whose heartbeat finds the row reaped while the second of four jobs
   * is being scored: the first job scores normally, and the second's
   * evaluation only returns once the loss has been reported.
   */
  function build() {
    let reportLoss: () => void = () => undefined;
    const lost = new Promise<void>((resolve) => {
      reportLoss = resolve;
    });
    let endRun: () => void = () => undefined;
    const runEnded = new Promise<void>((resolve) => {
      endRun = resolve;
    });
    const statuses: string[] = [];
    const bulkInsertProfileJobs = jest.fn(async () => []);

    matchJobMock.mockReset();
    matchJobMock
      .mockResolvedValueOnce(MATCH)
      .mockImplementationOnce(async () => {
        await lost;
        // Lets the heartbeat's loss handler run before the evaluation returns.
        await new Promise((resolve) => setTimeout(resolve, 0));
        return MATCH;
      })
      .mockResolvedValue(MATCH);

    const service = createJobRefreshRunner({
      jobFetchService: {
        runJobFetch: async (_query, onJobsFetched) => {
          await onJobsFetched(jobs as unknown as JobInput[]);
        },
      },
      jobService: {
        bulkInsertJobs: async () => jobs,
        getJobsByIds: async (ids: number[]) => jobs.filter((job) => ids.includes(job.id)),
      } as never,
      profileJobService: {
        // Every job was scored against an older corpus, so a rescore redoes them all.
        pruneExcludedMatches: async () => undefined,
        getMatchKeysForProfile: async () =>
          jobs.map((job) => ({ jobId: job.id, jobHash: 'old', knowledgeVersion: 1 })),
        bulkInsertProfileJobs,
      } as never,
      profileService: {
        getProfileById: async () => makeProfile(),
        getProfileOwnerAuthId: async () => OWNER_SUB,
      } as never,
      refreshStatusService: {
        getActiveRefreshForProfile: async () => null,
        newProfileRefreshStatus: async () => ({ id: 42 }),
        updateRefreshStatus: async (_id: number, _by: string, options: { status?: string }) => {
          if (options.status) statuses.push(options.status);
          return true;
        },
        heartbeatRefresh: async () => {
          // Holds the claim until the second job is being scored, then finds it reaped.
          if (matchJobMock.mock.calls.length < 2) return true;
          reportLoss();
          return false;
        },
      } as never,
      knowledge: { source: makeKnowledge(2), ownerAuthId: OWNER_SUB },
      logger: {
        ...logger,
        error: (_obj: object, msg: string) => {
          if (msg === 'Job refresh failed' || msg === 'Job rescore failed') endRun();
        },
      } as unknown as FastifyBaseLogger,
      matchConcurrency: 1,
      heartbeatMs: 5,
      claimant: 'worker-1',
    });

    return { service, runEnded, statuses, bulkInsertProfileJobs };
  }

  it('stops scoring a refresh and stores nothing once the claim is lost', async () => {
    const { service, runEnded, statuses, bulkInsertProfileJobs } = build();

    await service.runQueued(claimedRow());
    await runEnded;

    // Jobs 3 and 4 are never evaluated.
    expect(matchJobMock).toHaveBeenCalledTimes(2);
    expect(bulkInsertProfileJobs).not.toHaveBeenCalled();
    expect(statuses).not.toContain('FAILED');
    expect(statuses).not.toContain('COMPLETED');
  });

  it('stops a rescore the same way', async () => {
    const { service, runEnded, statuses, bulkInsertProfileJobs } = build();

    await expect(service.rescore({ profileId: 1 })).resolves.toEqual({ refreshStatusId: 42 });
    await runEnded;

    expect(matchJobMock).toHaveBeenCalledTimes(2);
    expect(bulkInsertProfileJobs).not.toHaveBeenCalled();
    expect(statuses).not.toContain('FAILED');
    expect(statuses).not.toContain('COMPLETED');
  });
});

describe('a filter narrowed while a rescore is scoring (#355)', () => {
  const OWNER_SUB = 'owner-sub';
  const MATCH = {
    score: 80,
    band: 'TOP' as const,
    analysis: 'Strong fit',
    matchedSkills: ['TypeScript'],
    gaps: [],
    summary: 'Good match',
  };

  const job = (id: number, seniorityLevel: Job['seniorityLevel']): Job =>
    ({
      id,
      sourceId: 'LINKEDIN',
      sourceJobId: `src-${id}`,
      link: `https://example.com/jobs/${id}`,
      company: 'Acme',
      position: `Engineer ${id}`,
      description: 'Build TypeScript services',
      location: 'Remote',
      datePosted: null,
      hash: `hash-${id}`,
      requirements: null,
      requirementsHash: null,
      seniorityLevel,
      employmentType: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    }) as Job;

  /** A rescore of `jobs`, all stale; `profileAfter` is what the profile reads once scoring starts. */
  async function runRescore(
    jobs: Job[],
    profileAfter: (narrowed: boolean) => ReturnType<typeof makeProfile> | null,
  ) {
    let narrowed = false;
    matchJobMock.mockReset();
    matchJobMock.mockImplementation(async () => {
      // The user narrows the filter while the model is scoring.
      narrowed = true;
      return MATCH;
    });
    const bulkInsertProfileJobs = jest.fn(async () => []);
    const pruneExcludedMatches = jest.fn(async () => undefined);
    let ended: () => void = () => undefined;
    const done = new Promise<void>((resolve) => {
      ended = resolve;
    });
    const service = createJobRefreshRunner({
      jobFetchService: { runJobFetch: async () => undefined },
      jobService: { getJobsByIds: async () => jobs } as never,
      profileJobService: {
        pruneExcludedMatches,
        getMatchKeysForProfile: async () =>
          jobs.map((j) => ({ jobId: j.id, jobHash: j.hash, knowledgeVersion: 1 })),
        bulkInsertProfileJobs,
      } as never,
      profileService: {
        getProfileById: async () => profileAfter(narrowed),
        getProfileOwnerAuthId: async () => OWNER_SUB,
      } as never,
      refreshStatusService: {
        getActiveRefreshForProfile: async () => null,
        newProfileRefreshStatus: async () => ({ id: 42 }),
        updateRefreshStatus: async (_id: number, _by: string, options: { status?: string }) => {
          if (options.status === 'COMPLETED' || options.status === 'FAILED') ended();
          return true;
        },
        heartbeatRefresh: async () => true,
      } as never,
      knowledge: {
        source: {
          getVersion: jest.fn().mockResolvedValue(2),
          retrieve: jest.fn().mockResolvedValue({ version: 2, chunks: [] }),
          getBackgroundSummary: jest.fn().mockResolvedValue([]),
          getSummary: jest.fn().mockResolvedValue({ documentCount: 1, updatedAt: null }),
        },
        ownerAuthId: OWNER_SUB,
      },
      logger,
      matchConcurrency: 1,
      heartbeatMs: 5,
      claimant: 'worker-1',
    });

    await service.rescore({ profileId: 1 });
    await done;
    return { bulkInsertProfileJobs, pruneExcludedMatches };
  }

  it('does not write back a match the profile now excludes', async () => {
    const { bulkInsertProfileJobs } = await runRescore([job(1, '5'), job(2, '4')], (narrowed) =>
      makeProfile(narrowed ? { experienceLevels: ['4'] } : {}),
    );

    expect(bulkInsertProfileJobs).toHaveBeenCalledTimes(1);
    const rows = (bulkInsertProfileJobs.mock.calls[0] as unknown as [{ job_id: number }[]])[0];
    expect(rows.map((row) => row.job_id)).toEqual([2]);
  });

  it('prunes excluded matches before it looks for stale ones, on the start and in the run', async () => {
    const { pruneExcludedMatches } = await runRescore([job(1, '4')], () => makeProfile());

    expect(pruneExcludedMatches).toHaveBeenCalledTimes(2);
    expect(pruneExcludedMatches).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }));
  });

  it('writes nothing, and does not throw, when the profile was deleted while scoring', async () => {
    const { bulkInsertProfileJobs } = await runRescore([job(1, '4')], (narrowed) =>
      narrowed ? null : makeProfile(),
    );

    expect(bulkInsertProfileJobs).not.toHaveBeenCalled();
  });
});

describe('pruning excluded matches against the current profile (#389)', () => {
  const OWNER_SUB = 'owner-sub';

  /** A stored match: its job's seniority level, as the prune reads it. */
  interface StoredMatch {
    jobId: number;
    seniorityLevel: Job['seniorityLevel'];
  }

  /** Deletes the matches `profile` excludes, by the rule the database query applies. */
  function fakeProfileJobs(matches: StoredMatch[], events: string[] = []) {
    const pruneExcludedMatches = jest.fn(
      async (profile: Pick<Profile, 'id' | 'experienceLevels' | 'jobTypes'>) => {
        events.push('prune');
        const kept = matches.filter((match) =>
          matchesJobCriteria(
            { seniorityLevel: match.seniorityLevel, employmentType: null },
            profile,
          ),
        );
        matches.splice(0, matches.length, ...kept);
      },
    );
    return {
      pruneExcludedMatches,
      // Every match is current, so a rescore has nothing to score.
      getMatchKeysForProfile: async () =>
        matches.map((match) => ({ jobId: match.jobId, jobHash: 'hash', knowledgeVersion: 2 })),
      bulkInsertProfileJobs: jest.fn(async () => []),
    };
  }

  /** Records the run's statuses, and in `events` the order of statuses and prunes. */
  function statusRecorder() {
    const statuses: string[] = [];
    const events: string[] = [];
    let ended: () => void = () => undefined;
    const done = new Promise<void>((resolve) => {
      ended = resolve;
    });
    return {
      statuses,
      events,
      done,
      updateRefreshStatus: async (_id: number, _by: string, options: { status?: string }) => {
        if (options.status) {
          statuses.push(options.status);
          events.push(options.status);
        }
        if (options.status === 'COMPLETED' || options.status === 'FAILED') ended();
        return true;
      },
    };
  }

  /**
   * A refresh of a profile with a Director match (job 1) and a mid-senior one
   * (job 2). The profile wanted both levels when the run started, and was
   * narrowed to mid-senior while it fetched, so the prune must read the
   * profile again.
   */
  async function runNarrowedRefresh() {
    const matches: StoredMatch[] = [
      { jobId: 1, seniorityLevel: '5' },
      { jobId: 2, seniorityLevel: '4' },
    ];
    const recorder = statusRecorder();
    const profileJobs = fakeProfileJobs(matches, recorder.events);
    let fetched = false;
    const service = createJobRefreshRunner({
      jobFetchService: {
        runJobFetch: async () => {
          fetched = true;
        },
      },
      jobService: {} as never,
      profileJobService: profileJobs as never,
      profileService: {
        getProfileById: async () => makeProfile({ experienceLevels: fetched ? ['4'] : ['4', '5'] }),
      } as never,
      refreshStatusService: {
        updateRefreshStatus: recorder.updateRefreshStatus,
        heartbeatRefresh: async () => true,
      } as never,
      knowledge: { source: null, ownerAuthId: null },
      logger,
      claimant: 'worker-1',
      heartbeatMs: 1000,
    });

    await service.runQueued(claimedRow());
    return { matches, profileJobs, recorder };
  }

  it('removes, at the end of a refresh, a match the profile now excludes', async () => {
    const { matches, profileJobs, recorder } = await runNarrowedRefresh();

    expect(recorder.statuses).toEqual(['IN_PROGRESS', 'COMPLETED']);
    expect(profileJobs.pruneExcludedMatches).toHaveBeenCalledTimes(1);
    expect(profileJobs.pruneExcludedMatches).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1, experienceLevels: ['4'] }),
    );
    expect(matches.map((match) => match.jobId)).toEqual([2]);
  });

  it('prunes a refresh before it marks the run COMPLETED', async () => {
    const { recorder } = await runNarrowedRefresh();

    expect(recorder.events).toEqual(['IN_PROGRESS', 'prune', 'COMPLETED']);
  });

  it('prunes a rescore with nothing stale with the profile as edited during the knowledge calls', async () => {
    const matches: StoredMatch[] = [
      { jobId: 1, seniorityLevel: '5' },
      { jobId: 2, seniorityLevel: '4' },
    ];
    // Every match is current, so the rescore returns without claiming a row.
    const profileJobs = fakeProfileJobs(matches);
    const newProfileRefreshStatus = jest.fn(async () => ({ id: 42 }));
    let edited = false;
    const service = createJobRefreshRunner({
      jobFetchService: { runJobFetch: async () => undefined },
      jobService: {} as never,
      profileJobService: profileJobs as never,
      profileService: {
        getProfileById: async () => makeProfile({ experienceLevels: edited ? ['4'] : ['4', '5'] }),
        getProfileOwnerAuthId: async () => OWNER_SUB,
      } as never,
      refreshStatusService: {
        getActiveRefreshForProfile: async () => null,
        newProfileRefreshStatus,
      } as never,
      knowledge: {
        source: {
          // The user narrows the filter while the version is read.
          getVersion: jest.fn(async () => {
            edited = true;
            return 2;
          }),
          retrieve: jest.fn().mockResolvedValue({ version: 2, chunks: [] }),
          getBackgroundSummary: jest.fn().mockResolvedValue([]),
          getSummary: jest.fn().mockResolvedValue({ documentCount: 1, updatedAt: null }),
        },
        ownerAuthId: OWNER_SUB,
      },
      logger,
      claimant: 'worker-1',
      heartbeatMs: 1000,
    });

    await expect(service.rescore({ profileId: 1 })).resolves.toEqual({ refreshStatusId: null });

    expect(newProfileRefreshStatus).not.toHaveBeenCalled();
    expect(profileJobs.pruneExcludedMatches).toHaveBeenCalledTimes(1);
    expect(profileJobs.pruneExcludedMatches).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1, experienceLevels: ['4'] }),
    );
    expect(matches.map((match) => match.jobId)).toEqual([2]);
  });

  it('prunes a rescore with the profile as edited while the background loaded', async () => {
    const matches: StoredMatch[] = [
      { jobId: 1, seniorityLevel: '5' },
      { jobId: 2, seniorityLevel: '4' },
    ];
    const profileJobs = fakeProfileJobs(matches);
    let edited = false;
    const recorder = statusRecorder();
    const service = createJobRefreshRunner({
      jobFetchService: { runJobFetch: async () => undefined },
      jobService: { getJobsByIds: async () => [] } as never,
      profileJobService: {
        ...profileJobs,
        // One stale match, so the rescore claims a row and runs.
        getMatchKeysForProfile: async () =>
          matches.map((match) => ({ jobId: match.jobId, jobHash: 'hash', knowledgeVersion: 1 })),
      } as never,
      profileService: {
        getProfileById: async () => makeProfile({ experienceLevels: edited ? ['4'] : ['4', '5'] }),
        getProfileOwnerAuthId: async () => OWNER_SUB,
      } as never,
      refreshStatusService: {
        getActiveRefreshForProfile: async () => null,
        newProfileRefreshStatus: async () => ({ id: 42 }),
        updateRefreshStatus: recorder.updateRefreshStatus,
        heartbeatRefresh: async () => true,
      } as never,
      knowledge: {
        source: {
          getVersion: jest.fn().mockResolvedValue(2),
          retrieve: jest.fn().mockResolvedValue({ version: 2, chunks: [] }),
          // The user narrows the filter while the run reads the background.
          getBackgroundSummary: jest.fn(async () => {
            edited = true;
            return [];
          }),
          getSummary: jest.fn().mockResolvedValue({ documentCount: 1, updatedAt: null }),
        },
        ownerAuthId: OWNER_SUB,
      },
      logger,
      claimant: 'worker-1',
      heartbeatMs: 1000,
    });

    await expect(service.rescore({ profileId: 1 })).resolves.toEqual({ refreshStatusId: 42 });
    await recorder.done;

    expect(recorder.statuses).toContain('COMPLETED');
    // Once on the start, with the profile as it was (keeping both); once in
    // the run, as edited.
    expect(profileJobs.pruneExcludedMatches).toHaveBeenCalledTimes(2);
    expect(profileJobs.pruneExcludedMatches).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 1, experienceLevels: ['4'] }),
    );
    expect(matches.map((match) => match.jobId)).toEqual([2]);
  });
});

describe('the worker: running a claimed refresh', () => {
  const claimed = claimedRow('worker-1');

  function buildRunner(profile: Profile | null = makeProfile(), fetchError?: Error) {
    const writes: Array<[number, string, { status?: string; description?: string }]> = [];
    const heartbeats: Array<[number, string]> = [];
    const runJobFetch = jest.fn(async () => {
      // Long enough for a heartbeat.
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (fetchError) throw fetchError;
    });
    const stubs = {
      newProfileRefreshStatus: jest.fn(),
      enqueueRefresh: jest.fn(),
      updateRefreshStatus: async (
        id: number,
        by: string,
        options: { status?: string; description?: string },
      ) => {
        writes.push([id, by, options]);
        return true;
      },
      heartbeatRefresh: async (id: number, by: string) => {
        heartbeats.push([id, by]);
        return true;
      },
    };
    const service = createJobRefreshRunner({
      jobFetchService: { runJobFetch },
      jobService: {} as never,
      profileJobService: { pruneExcludedMatches: async () => undefined } as never,
      profileService: { getProfileById: async () => profile } as never,
      refreshStatusService: stubs as never,
      knowledge: { source: null, ownerAuthId: null },
      logger,
      claimant: 'worker-1',
      heartbeatMs: 5,
    });
    return { service, stubs, writes, heartbeats, runJobFetch };
  }

  it('runs on the claimed row, fenced by its claim, inserting nothing', async () => {
    const { service, stubs, writes, heartbeats, runJobFetch } = buildRunner();

    await service.runQueued(claimed);

    expect(runJobFetch).toHaveBeenCalledTimes(1);
    expect(stubs.newProfileRefreshStatus).not.toHaveBeenCalled();
    expect(stubs.enqueueRefresh).not.toHaveBeenCalled();
    expect(writes.every(([id, by]) => id === 42 && by === 'worker-1')).toBe(true);
    expect(writes.flatMap(([, , options]) => options.status ?? [])).toEqual([
      'IN_PROGRESS',
      'COMPLETED',
    ]);
    expect(heartbeats.length).toBeGreaterThan(0);
    expect(heartbeats.every(([id, by]) => id === 42 && by === 'worker-1')).toBe(true);
  });

  it('stores a failure description without the bound params or credentials', async () => {
    const error = new Error(
      'Failed query: insert into jobs values ($1)\nparams: hunter2-s3cret,postgres://u:hunter2-s3cret@db/x',
    );
    const { service, writes } = buildRunner(makeProfile(), error);

    await service.runQueued(claimed);

    const failed = writes.find(([, , options]) => options.status === 'FAILED');
    expect(failed?.[2].description).toBe('Failed query: insert into jobs values ($1)');
    expect(JSON.stringify(writes)).not.toContain('hunter2-s3cret');
  });

  it('fails the row, without fetching, when the profile changed since it was queued', async () => {
    const { service, writes, runJobFetch } = buildRunner(makeProfile({ location: 'Toronto' }));

    await service.runQueued(claimed);

    expect(runJobFetch).not.toHaveBeenCalled();
    expect(writes).toEqual([[42, 'worker-1', expect.objectContaining({ status: 'FAILED' })]]);
  });

  it('refuses a row that is still queued, or claimed by another process', async () => {
    const { service, writes, runJobFetch } = buildRunner();

    await expect(service.runQueued({ ...claimed, claimedBy: null })).rejects.toThrow(
      /not claimed by this process/,
    );
    await expect(service.runQueued(claimedRow('worker-2'))).rejects.toThrow(
      /not claimed by this process/,
    );
    expect(runJobFetch).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });
});

describe('the worker: searching with the profile filters and the requested window', () => {
  const NOW = new Date('2026-12-07T12:00:00Z');

  function buildSearchRunner(
    profile: Profile,
    lastSearch: { startedAt: Date; windowSeconds: number } | null = null,
  ) {
    const writes: Array<Record<string, unknown>> = [];
    const queries: JobSearchQuery[] = [];
    const getLastCompletedSearch = jest.fn(async () => lastSearch);
    const service = createJobRefreshRunner({
      jobFetchService: {
        runJobFetch: async (query) => {
          queries.push(query);
        },
      },
      jobService: {} as never,
      profileJobService: { pruneExcludedMatches: async () => undefined } as never,
      profileService: { getProfileById: async () => profile } as never,
      refreshStatusService: {
        getLastCompletedSearch,
        updateRefreshStatus: async (_id: number, _by: string, options: Record<string, unknown>) => {
          writes.push(options);
          return true;
        },
        heartbeatRefresh: async () => true,
      } as never,
      knowledge: { source: null, ownerAuthId: null },
      logger,
      claimant: 'worker-1',
      heartbeatMs: 1000,
      now: () => NOW,
    });
    return { service, writes, queries, getLastCompletedSearch };
  }

  it('searches the stored filters over the requested preset, and records the window on the STARTED write', async () => {
    const { service, writes, queries, getLastCompletedSearch } = buildSearchRunner(
      makeProfile({
        experienceLevels: ['2', '3'],
        jobTypes: ['F'],
        workplaceTypes: ['2'],
        verifiedOnly: true,
      }),
    );

    await service.runQueued(claimedRow('worker-1', '3d'));

    // A preset never reads the last search.
    expect(getLastCompletedSearch).not.toHaveBeenCalled();
    expect(queries).toHaveLength(1);
    expect(queries[0]?.filters).toEqual({
      postedWithinSeconds: 3 * DAY_SECONDS,
      experienceLevels: ['2', '3'],
      jobTypes: ['F'],
      workplaceTypes: ['2'],
      verifiedOnly: true,
    });
    expect(writes[0]).toMatchObject({
      status: 'IN_PROGRESS',
      searchWindowSeconds: 3 * DAY_SECONDS,
    });
  });

  it('resolves auto at the run start to since the last completed search, plus an hour', async () => {
    const startedAt = new Date(NOW.getTime() - 3 * DAY_SECONDS * 1000);
    const { service, writes, queries, getLastCompletedSearch } = buildSearchRunner(makeProfile(), {
      startedAt,
      windowSeconds: DAY_SECONDS,
    });

    await service.runQueued(claimedRow('worker-1', 'auto'));

    expect(getLastCompletedSearch).toHaveBeenCalledWith(1);
    expect(queries[0]?.filters.postedWithinSeconds).toBe(3 * DAY_SECONDS + HOUR_SECONDS);
    expect(writes[0]).toMatchObject({ searchWindowSeconds: 3 * DAY_SECONDS + HOUR_SECONDS });
  });

  it('resolves auto to the past week when the profile has no completed search', async () => {
    const { service, queries } = buildSearchRunner(makeProfile());

    await service.runQueued(claimedRow('worker-1', 'auto'));

    expect(queries[0]?.filters.postedWithinSeconds).toBe(WEEK_SECONDS);
  });
});
