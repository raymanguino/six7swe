import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { RetrieveResponse, RetrievedChunkDto } from '@six7swe/knowledge-types';
import {
  createJobRefreshRunner,
  KnowledgeNotConfiguredError,
  KnowledgeUnavailableError,
} from '../../services/jobHunt/jobRefreshService';
import type { JobKnowledgeSource } from '../../services/jobHunt/knowledgeSource';
import type { RoleRequirementsExtractor } from '../../services/ai/roleRequirements';
import type { InsertProfileJobInput, MatchKey } from '../../db/api/profileJob';
import type { JobInput } from '../../db/api/job';
import type { Job, Profile, RefreshStatus } from '../../db/schema/jobHunt';
import { matchJob } from '../../services/ai/jobMatch';
import { chatCompletion } from '../../services/minimaxService';

jest.mock('../../services/ai/jobMatch', () => ({ matchJob: jest.fn() }));
jest.mock('../../services/minimaxService', () => ({
  ...jest.requireActual('../../services/minimaxService'),
  chatCompletion: jest.fn(async () => 'Go'),
}));

/**
 * Job matching against the knowledge base: each job is scored with chunks
 * retrieved for its description, the row records the corpus version and the
 * documents used, and a rescore re-evaluates only the stale matches.
 */

const matchJobMock = matchJob as jest.MockedFunction<typeof matchJob>;

const loggerError = jest.fn();
const logger = {
  error: loggerError,
  warn: () => undefined,
  info: () => undefined,
  debug: () => undefined,
} as unknown as FastifyBaseLogger;

const DOC_A = '11111111-1111-4111-8111-111111111111';
const DOC_B = '22222222-2222-4222-8222-222222222222';

const profile: Profile = {
  id: 1,
  userId: 1,
  name: 'default',
  keywords: ['TypeScript'],
  location: '105149290',
  additionalContext: 'Remote only',
  datePosted: '24h',
  experienceLevels: ['4'],
  jobTypes: [],
  workplaceTypes: ['1', '2', '3'],
  verifiedOnly: false,
  createdAt: new Date(),
  updatedAt: new Date(),
};

/** The row the worker claimed for this profile. */
const CLAIMED: RefreshStatus = {
  id: 42,
  profileId: 1,
  status: 'PENDING',
  step: 'PENDING',
  description: '',
  createdAt: new Date(),
  updatedAt: new Date(),
  claimedBy: 'worker-1',
  claimedAt: new Date(),
  heartbeatAt: new Date(),
  // A preset, so the run never reads the last completed search.
  requestedDatePosted: '24h',
  searchWindowSeconds: null,
  kind: 'REFRESH',
};

function chunk(documentId: string, filename: string, content: string): RetrievedChunkDto {
  return {
    chunkId: randomUUID(),
    documentId,
    filename,
    heading: null,
    content,
    similarity: 0.8,
  };
}

function makeJob(id: number, hash: string): Job {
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
    hash,
    requirements: null,
    requirementsHash: null,
    seniorityLevel: null,
    employmentType: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

/** An existing match: the job row (with its current hash) and the match's scoring key. */
interface ExistingMatch {
  job: Job;
  key: MatchKey;
}

/** `scoredHash` is the hash the match was scored at; the job row holds its current one. */
function makeMatch(
  job: Job,
  knowledgeVersion: number | null,
  scoredHash: string = job.hash,
): ExistingMatch {
  return { job, key: { jobId: job.id, jobHash: scoredHash, knowledgeVersion } };
}

const OWNER_SUB = 'owner-sub';

function makeKnowledge(
  version: number,
  retrieve?: RetrieveResponse,
): jest.Mocked<JobKnowledgeSource> {
  return {
    getVersion: jest.fn().mockResolvedValue(version),
    retrieve: jest.fn().mockResolvedValue(
      retrieve ?? {
        version,
        chunks: [
          chunk(DOC_A, 'resume.pdf', 'Led a TypeScript platform team'),
          chunk(DOC_B, 'projects.md', 'Built a RAG service'),
          chunk(DOC_A, 'resume.pdf', 'Five years of Node.js'),
        ],
      },
    ),
    getBackgroundSummary: jest
      .fn()
      .mockResolvedValue([chunk(DOC_A, 'resume.pdf', 'Staff engineer. Builds platforms')]),
    getSummary: jest.fn().mockResolvedValue({ documentCount: 2, updatedAt: null }),
  };
}

/**
 * Resolves once the background run has written (or tried to write) a
 * terminal status. With `failTerminalWrite` that write rejects, as when the
 * database drops out.
 */
function terminalStatus(failTerminalWrite: boolean): { update: jest.Mock; done: Promise<string> } {
  let resolve: (description: string) => void = () => undefined;
  const done = new Promise<string>((r) => {
    resolve = r;
  });
  const update = jest.fn(
    async (_id: number, _by: string, patch: { status?: string; description?: string }) => {
      if (patch.status === 'COMPLETED' || patch.status === 'FAILED') {
        resolve(`${patch.status}: ${patch.description ?? ''}`);
        if (failTerminalWrite) throw new Error('database unavailable');
      }
      return true;
    },
  );
  return { update, done };
}

function build(options: {
  knowledge: JobKnowledgeSource | null;
  fetched?: Job[];
  existing?: ExistingMatch[];
  failTerminalWrite?: boolean;
  /** The auth subject of the profile's user; the knowledge owner by default. */
  profileAuthId?: string | null;
  /** Extracts nothing by default, so every query is the plain description. */
  requirementsExtractor?: RoleRequirementsExtractor | 'default';
  /** The profile being refreshed; the mid-senior default profile when omitted. */
  profile?: Profile;
}) {
  const status = terminalStatus(options.failTerminalWrite ?? false);
  const newProfileRefreshStatus = jest.fn(async () => ({ id: 42 }));
  const inserted: InsertProfileJobInput[] = [];
  const existing = options.existing ?? [];
  const jobsById = new Map(existing.map((match) => [match.job.id, match.job]));
  const setJobRequirements = jest.fn(async () => undefined);
  const service = createJobRefreshRunner({
    jobFetchService: {
      runJobFetch: async (_query, onJobsFetched) => {
        await onJobsFetched((options.fetched ?? []) as unknown as JobInput[]);
      },
    },
    jobService: {
      bulkInsertJobs: async () => options.fetched ?? [],
      getJobsByIds: async (ids: number[]) =>
        ids.map((id) => jobsById.get(id)).filter((job): job is Job => job !== undefined),
      setJobRequirements,
    } as never,
    profileJobService: {
      pruneExcludedMatches: async () => undefined,
      getMatchKeysForProfile: async () => existing.map((match) => match.key),
      bulkInsertProfileJobs: async (rows: InsertProfileJobInput[]) => {
        inserted.push(...rows);
        return [];
      },
    } as never,
    profileService: {
      getProfileById: async () => options.profile ?? profile,
      getProfileOwnerAuthId: async () =>
        options.profileAuthId === undefined ? OWNER_SUB : options.profileAuthId,
    } as never,
    refreshStatusService: {
      getActiveRefreshForProfile: async () => null,
      newProfileRefreshStatus,
      updateRefreshStatus: status.update,
    } as never,
    knowledge: { source: options.knowledge, ownerAuthId: OWNER_SUB },
    logger,
    claimant: 'worker-1',
    requirementsExtractor:
      options.requirementsExtractor === 'default'
        ? undefined
        : (options.requirementsExtractor ?? { extract: async () => null }),
  });
  return { service, inserted, done: status.done, newProfileRefreshStatus, setJobRequirements };
}

/** Lets the background run's remaining microtasks settle. */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  loggerError.mockReset();
  matchJobMock.mockReset();
  matchJobMock.mockResolvedValue({
    score: 80,
    band: 'TOP',
    analysis: 'Strong fit',
    matchedSkills: ['TypeScript'],
    gaps: [],
    summary: 'Good match',
  });
});

describe('refresh scoring against the knowledge base', () => {
  it('scores with retrieved chunks and records the version and cited documents', async () => {
    const knowledge = makeKnowledge(7);
    const job = makeJob(1, 'h1');
    const { service, inserted, done } = build({ knowledge, fetched: [job] });

    await service.runQueued(CLAIMED);
    expect(await done).toMatch(/^COMPLETED/);

    expect(knowledge.retrieve).toHaveBeenCalledWith(
      expect.stringContaining('Build TypeScript services'),
    );
    const context = matchJobMock.mock.calls[0][0].profileContext;
    expect(context).toContain('Builds platforms');
    expect(context).toContain('Led a TypeScript platform team');
    expect(context).toContain('[2] projects.md');

    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({
      job_id: 1,
      knowledge_version: 7,
      evidence: [
        { documentId: DOC_A, filename: 'resume.pdf' },
        { documentId: DOC_B, filename: 'projects.md' },
      ],
    });
  });

  it('rescores an unchanged job whose score is stale', async () => {
    const knowledge = makeKnowledge(8);
    const fresh = makeJob(1, 'h1');
    const stale = makeJob(2, 'h2');
    const { service, inserted, done } = build({
      knowledge,
      fetched: [fresh, stale],
      existing: [makeMatch(fresh, 8), makeMatch(stale, 7)],
    });

    await service.runQueued(CLAIMED);
    await done;

    expect(inserted.map((row) => row.job_id)).toEqual([2]);
  });

  it('fails the refresh when the knowledge version cannot be read', async () => {
    const knowledge = makeKnowledge(1);
    knowledge.getVersion.mockRejectedValue(new Error('Knowledge service /version timed out'));
    const { service, inserted, done } = build({ knowledge, fetched: [makeJob(1, 'h1')] });

    await service.runQueued(CLAIMED);

    expect(await done).toBe('FAILED: Knowledge service /version timed out');
    expect(inserted).toEqual([]);
  });

  it('fails only the job whose background cannot be retrieved', async () => {
    const knowledge = makeKnowledge(3);
    knowledge.retrieve
      .mockRejectedValueOnce(new Error('retrieve failed'))
      .mockResolvedValueOnce({ version: 3, chunks: [] });
    const { service, inserted, done } = build({
      knowledge,
      fetched: [makeJob(1, 'h1'), makeJob(2, 'h2')],
    });

    await service.runQueued(CLAIMED);

    expect(await done).toMatch(/Scored 1 job\(s\), 1 failed/);
    expect(inserted).toHaveLength(1);
  });

  it('scores without background when the knowledge service is not configured', async () => {
    const { service, inserted, done } = build({ knowledge: null, fetched: [makeJob(1, 'h1')] });

    await service.runQueued(CLAIMED);
    await done;

    expect(inserted[0]).toMatchObject({ knowledge_version: null, evidence: [] });
    expect(matchJobMock.mock.calls[0][0].profileContext).toContain(
      'No background documents are available.',
    );
  });
});

describe('experience level and employment type filters (#350)', () => {
  function withCriteria(
    id: number,
    seniorityLevel: Job['seniorityLevel'],
    employmentType: Job['employmentType'],
  ): Job {
    return { ...makeJob(id, `h${id}`), seniorityLevel, employmentType };
  }

  it('scores only the jobs whose known values the profile chose, keeping unknown ones', async () => {
    const { service, inserted, done } = build({
      knowledge: null,
      profile: { ...profile, experienceLevels: ['3', '4'], jobTypes: ['F'] },
      fetched: [
        withCriteria(1, '4', 'F'),
        withCriteria(2, '2', 'F'), // entry level: dropped
        withCriteria(3, '4', 'C'), // contract: dropped
        withCriteria(4, null, null), // not shown on the page: kept
        withCriteria(5, '3', null),
      ],
    });

    await service.runQueued(CLAIMED);

    expect(await done).toBe(
      "COMPLETED: Refresh completed. Scored 3 job(s), 0 failed to evaluate. Skipped 2 outside the profile's experience level or employment type.",
    );
    expect(inserted.map((row) => row.job_id)).toEqual([1, 4, 5]);
  });

  it('scores every job when the profile chose no level and no type', async () => {
    const { service, inserted, done } = build({
      knowledge: null,
      profile: { ...profile, experienceLevels: [], jobTypes: [] },
      fetched: [withCriteria(1, '1', 'I'), withCriteria(2, '6', 'O')],
    });

    await service.runQueued(CLAIMED);

    expect(await done).toBe('COMPLETED: Refresh completed. Scored 2 job(s), 0 failed to evaluate.');
    expect(inserted.map((row) => row.job_id)).toEqual([1, 2]);
  });
});

describe('owner-only knowledge', () => {
  it.each([
    ['another user', 'someone-else'],
    ['a user with no auth subject', null],
  ])('scores %s on profile fields alone, with no knowledge calls', async (_label, authId) => {
    const knowledge = makeKnowledge(9);
    const { service, inserted, done } = build({
      knowledge,
      fetched: [makeJob(1, 'h1')],
      // A stale-looking key must not trigger a rescore for a non-owner either.
      existing: [makeMatch(makeJob(1, 'h1'), 3)],
      profileAuthId: authId,
    });

    await service.runQueued(CLAIMED);
    expect(await done).toMatch(/^COMPLETED/);

    expect(knowledge.getVersion).not.toHaveBeenCalled();
    expect(knowledge.retrieve).not.toHaveBeenCalled();
    expect(knowledge.getBackgroundSummary).not.toHaveBeenCalled();
    expect(inserted).toEqual([]);
  });

  it('stores no knowledge version or evidence for a non-owner new job', async () => {
    const knowledge = makeKnowledge(9);
    const { service, inserted, done } = build({
      knowledge,
      fetched: [makeJob(1, 'h1')],
      profileAuthId: 'someone-else',
    });

    await service.runQueued(CLAIMED);
    await done;

    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ knowledge_version: null, evidence: [] });
    const context = matchJobMock.mock.calls[0][0].profileContext;
    expect(context).not.toContain('Builds platforms');
    expect(context).toContain('No background documents are available.');
  });

  it('refuses a non-owner rescore like an unconfigured service', async () => {
    const knowledge = makeKnowledge(9);
    const { service, newProfileRefreshStatus } = build({
      knowledge,
      existing: [makeMatch(makeJob(1, 'h1'), 3)],
      profileAuthId: 'someone-else',
    });

    await expect(service.rescore({ profileId: 1 })).rejects.toBeInstanceOf(
      KnowledgeNotConfiguredError,
    );
    expect(knowledge.getVersion).not.toHaveBeenCalled();
    expect(newProfileRefreshStatus).not.toHaveBeenCalled();
  });
});

describe('degraded runs and failed status writes', () => {
  it('stores no knowledge version when the overall background cannot be read', async () => {
    const knowledge = makeKnowledge(6);
    knowledge.getBackgroundSummary.mockRejectedValue(new Error('/retrieve answered 500'));
    const { service, inserted, done } = build({ knowledge, fetched: [makeJob(1, 'h1')] });

    await service.runQueued(CLAIMED);
    expect(await done).toMatch(/^COMPLETED/);

    // Scored, but left stale so a later run redoes it with the summary.
    expect(inserted[0]).toMatchObject({ job_id: 1, knowledge_version: null });
  });

  it('logs, and never rejects, when the FAILED status cannot be written', async () => {
    const knowledge = makeKnowledge(1);
    knowledge.getVersion.mockRejectedValue(new Error('version down'));
    const { service, done } = build({
      knowledge,
      fetched: [makeJob(1, 'h1')],
      failTerminalWrite: true,
    });
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);

    try {
      await service.runQueued(CLAIMED);
      expect(await done).toBe('FAILED: version down');
      await settle();

      expect(unhandled).not.toHaveBeenCalled();
      expect(loggerError).toHaveBeenCalledWith(
        expect.objectContaining({ refreshId: 42, profileId: 1 }),
        'Could not mark the refresh as failed',
      );
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('logs, and never rejects, when a rescore cannot write its terminal status', async () => {
    const knowledge = makeKnowledge(5);
    const { service, done } = build({
      knowledge,
      existing: [makeMatch(makeJob(1, 'h1'), 4)],
      failTerminalWrite: true,
    });
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);

    try {
      await service.rescore({ profileId: 1 });
      await done;
      await settle();
      await settle();

      expect(unhandled).not.toHaveBeenCalled();
      expect(loggerError).toHaveBeenCalledWith(
        expect.anything(),
        'Could not mark the refresh as failed',
      );
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});

describe('rescore', () => {
  it('rescores only stale matches with the current job hash', async () => {
    const knowledge = makeKnowledge(5);
    const fresh = makeJob(1, 'h1');
    // Scored at hash 'old2'; the posting has since changed to 'h2'.
    const older = makeJob(2, 'h2');
    const preKnowledge = makeJob(3, 'h3');
    const { service, inserted, done, newProfileRefreshStatus } = build({
      knowledge,
      existing: [makeMatch(fresh, 5), makeMatch(older, 4, 'old2'), makeMatch(preKnowledge, null)],
    });

    await expect(service.rescore({ profileId: 1 })).resolves.toEqual({ refreshStatusId: 42 });
    // The row is recorded as a rescore, not a refresh.
    expect(newProfileRefreshStatus).toHaveBeenCalledWith(
      expect.any(Number),
      expect.any(String),
      'RESCORE',
    );

    expect(await done).toMatch(/^COMPLETED: Rescore completed. Rescored 2 match/);
    expect(inserted.map((row) => [row.job_id, row.job_hash, row.knowledge_version])).toEqual([
      [2, 'h2', 5],
      [3, 'h3', 5],
    ]);
  });

  it('starts nothing when no match is stale', async () => {
    const knowledge = makeKnowledge(5);
    const { service, newProfileRefreshStatus } = build({
      knowledge,
      existing: [makeMatch(makeJob(1, 'h1'), 5)],
    });

    await expect(service.rescore({ profileId: 1 })).resolves.toEqual({ refreshStatusId: null });
    expect(newProfileRefreshStatus).not.toHaveBeenCalled();
    expect(matchJobMock).not.toHaveBeenCalled();
  });

  it('fails the rescore when every stale match fails to evaluate', async () => {
    const knowledge = makeKnowledge(5);
    matchJobMock.mockRejectedValue(new Error('model unavailable'));
    const { service, inserted, done } = build({
      knowledge,
      existing: [makeMatch(makeJob(1, 'h1'), 4), makeMatch(makeJob(2, 'h2'), null)],
    });

    await service.rescore({ profileId: 1 });

    expect(await done).toBe(
      'FAILED: Rescore failed: none of the 2 stale match(es) could be evaluated.',
    );
    expect(inserted).toEqual([]);
  });

  it('is refused with a distinct error when the knowledge service does not answer', async () => {
    const knowledge = makeKnowledge(9);
    knowledge.getVersion.mockRejectedValue(new Error('connect ECONNREFUSED'));
    const { service, newProfileRefreshStatus } = build({
      knowledge,
      existing: [makeMatch(makeJob(1, 'h1'), 3)],
    });

    await expect(service.rescore({ profileId: 1 })).rejects.toBeInstanceOf(
      KnowledgeUnavailableError,
    );
    expect(newProfileRefreshStatus).not.toHaveBeenCalled();
  });

  it('is refused when the knowledge service is not configured', async () => {
    const { service } = build({ knowledge: null });

    await expect(service.rescore({ profileId: 1 })).rejects.toBeInstanceOf(
      KnowledgeNotConfiguredError,
    );
  });
});

describe('requirements extracted for the retrieval query', () => {
  const REQUIREMENTS = 'Go, end-to-end ownership, testing, distributed systems';

  /** A posting whose requirements come after the query limit's cut. */
  function makeLongJob(id: number, hash: string, stored?: { text: string; hash: string }): Job {
    return {
      ...makeJob(id, hash),
      description: `${'About us, our mission and funding. '.repeat(80)}What we look for: Go.`,
      requirements: stored?.text ?? null,
      requirementsHash: stored?.hash ?? null,
    };
  }

  function extractor(result: string | null = REQUIREMENTS): jest.Mocked<RoleRequirementsExtractor> {
    return { extract: jest.fn().mockResolvedValue(result) };
  }

  it('extracts once on first scoring, stores it with the hash, and retrieves with it', async () => {
    const knowledge = makeKnowledge(7);
    const requirementsExtractor = extractor();
    const job = makeLongJob(1, 'h1');
    const { service, inserted, done, setJobRequirements } = build({
      knowledge,
      fetched: [job],
      requirementsExtractor,
    });

    await service.runQueued(CLAIMED);
    expect(await done).toMatch(/^COMPLETED/);

    expect(inserted[0]).toMatchObject({ knowledge_version: 7 });
    expect(requirementsExtractor.extract).toHaveBeenCalledTimes(1);
    expect(requirementsExtractor.extract).toHaveBeenCalledWith(job.description, {
      log: logger,
      prefixChars: job.position.length + 1,
    });
    expect(setJobRequirements).toHaveBeenCalledWith(1, 'h1', REQUIREMENTS);
    expect(knowledge.retrieve).toHaveBeenCalledWith(`Engineer 1\n${REQUIREMENTS}`);
  });

  it('gives the default extractor the job hunter deadline of 30 s', async () => {
    const { service, done } = build({
      knowledge: makeKnowledge(7),
      fetched: [makeLongJob(1, 'h1')],
      requirementsExtractor: 'default',
    });

    await service.runQueued(CLAIMED);
    expect(await done).toMatch(/^COMPLETED/);

    expect(chatCompletion).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ timeoutMs: 30_000 }),
    );
  });

  it('reuses the stored extraction on a rescore, with no new call', async () => {
    const knowledge = makeKnowledge(5);
    const requirementsExtractor = extractor('should not be used');
    const job = makeLongJob(1, 'h1', { text: REQUIREMENTS, hash: 'h1' });
    const { service, done, setJobRequirements } = build({
      knowledge,
      existing: [makeMatch(job, 4)],
      requirementsExtractor,
    });

    await service.rescore({ profileId: 1 });
    expect(await done).toMatch(/^COMPLETED/);

    expect(requirementsExtractor.extract).not.toHaveBeenCalled();
    expect(setJobRequirements).not.toHaveBeenCalled();
    expect(knowledge.retrieve).toHaveBeenCalledWith(`Engineer 1\n${REQUIREMENTS}`);
  });

  it('extracts again when the job hash no longer matches the stored extraction', async () => {
    const knowledge = makeKnowledge(5);
    const requirementsExtractor = extractor('Rust, Kafka');
    // Rescraped in place: the row's hash moved on, the extraction did not.
    const job = makeLongJob(1, 'h2', { text: REQUIREMENTS, hash: 'h1' });
    const { service, done, setJobRequirements } = build({
      knowledge,
      existing: [makeMatch(job, 4, 'h1')],
      requirementsExtractor,
    });

    await service.rescore({ profileId: 1 });
    expect(await done).toMatch(/^COMPLETED/);

    expect(requirementsExtractor.extract).toHaveBeenCalledTimes(1);
    expect(setJobRequirements).toHaveBeenCalledWith(1, 'h2', 'Rust, Kafka');
    expect(knowledge.retrieve).toHaveBeenCalledWith('Engineer 1\nRust, Kafka');
  });

  it('writes a normal row when the posting fits and no extraction is needed', async () => {
    const knowledge = makeKnowledge(7);
    const { service, inserted, done } = build({
      knowledge,
      fetched: [makeJob(1, 'h1')],
      requirementsExtractor: extractor(null),
    });

    await service.runQueued(CLAIMED);
    expect(await done).toMatch(/^COMPLETED/);

    expect(inserted[0]).toMatchObject({ knowledge_version: 7 });
  });

  it('falls back to the plain description, storing nothing, when extraction fails', async () => {
    const knowledge = makeKnowledge(7);
    const requirementsExtractor = extractor(null);
    const job = makeLongJob(1, 'h1');
    const { service, inserted, done, setJobRequirements } = build({
      knowledge,
      fetched: [job],
      requirementsExtractor,
    });

    await service.runQueued(CLAIMED);
    expect(await done).toMatch(/^COMPLETED/);

    expect(setJobRequirements).not.toHaveBeenCalled();
    expect(knowledge.retrieve).toHaveBeenCalledWith(`Engineer 1\n${job.description}`);
    // Degraded: left stale, so the next rescore retries the extraction.
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ knowledge_version: null });
  });

  it('still scores the job when the extraction cannot be stored', async () => {
    const knowledge = makeKnowledge(7);
    const { service, inserted, done, setJobRequirements } = build({
      knowledge,
      fetched: [makeLongJob(1, 'h1')],
      requirementsExtractor: extractor(),
    });
    setJobRequirements.mockRejectedValue(new Error('database unavailable'));

    await service.runQueued(CLAIMED);
    expect(await done).toMatch(/^COMPLETED/);

    expect(knowledge.retrieve).toHaveBeenCalledWith(`Engineer 1\n${REQUIREMENTS}`);
    expect(inserted).toHaveLength(1);
  });
});
