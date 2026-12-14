import type { RetrievedChunkDto } from '@six7swe/knowledge-types';
import type { FastifyBaseLogger } from 'fastify';
import type { JobService, JobInput } from '../../db/api/job';
import type { ProfileJobService, InsertProfileJobInput } from '../../db/api/profileJob';
import type { ProfileService } from '../../db/api/profile';
import type { RefreshStatusService, RefreshStatusWrite } from '../../db/api/refreshStatus';
import type { Job, Profile, RefreshStatus } from '../../db/schema/jobHunt';
import type { JobFetchService } from '../jobFetchers';
// Imported directly rather than through the `../ai` barrel: the barrel also
// exports the chat and fitcheck agents, which pull the portfolio database
// client in and would make this service untestable without a database.
import { matchJob } from '../ai/jobMatch';
import {
  createRoleRequirementsExtractor,
  fitsRetrieveQuery,
  JOB_REQUIREMENTS_TIMEOUT_MS,
  type RoleRequirementsExtractor,
} from '../ai/roleRequirements';
import { mapWithConcurrency } from '../../util';
import { scrub } from '../../util/describeError';
import {
  buildJobSearchQuery,
  isValidGeoId,
  isScoreStale,
  matchesJobCriteria,
  nextRefreshState,
  resolveSearchFilters,
  selectJobsToScore,
  INITIAL_REFRESH_STATE,
  type DatePosted,
  type RefreshEvent,
  type RefreshState,
} from '../../domain/jobHunt';
import {
  buildSearchProfileContext,
  buildJobDescription,
  buildJobRetrievalQuery,
  retrievalPrefix,
  evidenceFromChunks,
  type JobForMatching,
} from './profileContext';
import { resolveSearchWindow } from './searchWindow';
import {
  knowledgeForProfile,
  type JobKnowledgeAccess,
  type JobKnowledgeSource,
} from './knowledgeSource';
import {
  ClaimLostError,
  createRefreshQueue,
  processClaimant,
  recordActiveRefresh,
  startHeartbeat,
  REFRESH_HEARTBEAT_MS,
} from './refreshQueue';

export { RefreshInProgressError } from './refreshQueue';

/** How many jobs are scored at the same time. */
const DEFAULT_MATCH_CONCURRENCY = 3;

/** What the API does with refreshes; neither launches Chrome (see `refreshWorker.ts`). */
export interface JobRefreshService {
  /**
   * Queues a refresh for a worker to claim and returns the id of the refresh
   * row the caller can poll. Nothing runs here. The row records `datePosted`,
   * the date range the run searches; the worker resolves it when the run
   * starts. Scheduled refreshes and `pnpm jobs:refresh` pass `auto`.
   */
  enqueue(input: {
    profileId: number;
    datePosted: DatePosted;
  }): Promise<{ refreshStatusId: number }>;
  /**
   * Rescores the profile's stale matches (scored against another knowledge
   * version) without fetching new postings. Runs in the background and is
   * tracked by a refresh row, like a refresh. Returns a null id, and claims no
   * row, when no match is stale.
   */
  rescore(input: { profileId: number }): Promise<{ refreshStatusId: number | null }>;
}

/** What the scraper worker adds: running refreshes. */
export interface JobRefreshRunner {
  /**
   * Runs a refresh this process claimed from the queue (`claimNext`) on that
   * row, without inserting another, and resolves once the run has ended.
   * Failures, including a profile that changed since it was queued, end the
   * row as FAILED.
   */
  runQueued(refresh: RefreshStatus): Promise<void>;
}

/** Thrown when the profile does not exist. */
export class ProfileNotFoundError extends Error {
  constructor(profileId: number) {
    super(`Profile ${profileId} not found`);
    this.name = 'ProfileNotFoundError';
  }
}

/**
 * Thrown when the profile has no usable LinkedIn geo id.
 *
 * A refresh needs a numeric region id. Without one the search would silently
 * return nothing, so the refresh is rejected up front instead of failing
 * partway through.
 */
export class InvalidProfileLocationError extends Error {
  constructor(profileId: number, location: string | null) {
    super(
      `Profile ${profileId} has an invalid LinkedIn geo id: ${JSON.stringify(location ?? null)}`,
    );
    this.name = 'InvalidProfileLocationError';
  }
}

/** Thrown when a rescore is asked for but the knowledge service is not configured. */
export class KnowledgeNotConfiguredError extends Error {
  constructor() {
    super('The knowledge service is not configured, so there is nothing to rescore against');
    this.name = 'KnowledgeNotConfiguredError';
  }
}

/** Thrown when a rescore is asked for but the configured knowledge service does not answer. */
export class KnowledgeUnavailableError extends Error {
  readonly cause: unknown;

  constructor(options?: { cause?: unknown }) {
    super('The knowledge service did not answer, so the rescore could not start');
    this.cause = options?.cause;
    this.name = 'KnowledgeUnavailableError';
  }
}

export interface JobRefreshServiceOptions {
  jobService: JobService;
  profileJobService: ProfileJobService;
  profileService: ProfileService;
  refreshStatusService: RefreshStatusService;
  /**
   * The owner's background and who the owner is. Only profiles whose user is
   * the knowledge owner are scored against it; every other profile, and
   * every profile when the service is not configured, is scored on its own
   * fields alone.
   */
  knowledge: JobKnowledgeAccess;
  logger: FastifyBaseLogger;
  matchConcurrency?: number;
  /** Who this process's runs are claimed by; this process's id by default. */
  claimant?: string;
  /** How often a running refresh heartbeats (`REFRESH_HEARTBEAT_MS` by default). */
  heartbeatMs?: number;
  /**
   * Extracts a long posting's requirements for its retrieval query; the
   * MiniMax extractor by default. The result is stored on the job row.
   */
  requirementsExtractor?: RoleRequirementsExtractor;
  /** The clock a run resolves its search window against; the system clock by default. */
  now?: () => Date;
}

export interface JobRefreshRunnerOptions extends JobRefreshServiceOptions {
  /** Launches Chrome: only the worker passes one. */
  jobFetchService: JobFetchService;
}

/** What every job in a run is scored against. */
interface RunBackground {
  /** The knowledge source this profile may use; null when it may use none. */
  source: JobKnowledgeSource | null;
  /** The corpus version when the run started; null without the knowledge service. */
  version: number | null;
  /** The overall background chunks; empty when they could not be read (`degraded`). */
  summary: readonly RetrievedChunkDto[];
  /**
   * The overall background could not be read. Rows scored without it get no
   * knowledge version, so they stay stale and are rescored once the service
   * answers again.
   */
  degraded: boolean;
}

/**
 * A job to score, with the hash its match row records and any requirements
 * already extracted for it.
 */
type JobToScore = JobForMatching &
  Pick<Job, 'id' | 'hash' | 'requirements' | 'requirementsHash'> &
  Partial<Pick<Job, 'seniorityLevel' | 'employmentType'>>;

interface ScoredBatch {
  scored: number;
  failed: number;
}

/** A fetched batch: what was scored, plus the jobs the profile's filters dropped. */
interface FetchedBatch extends ScoredBatch {
  skipped: number;
}

type EvaluationResult = { ok: true; row: InsertProfileJobInput } | { ok: false };

/**
 * A running refresh's hold on its row. Once the claim is lost (a heartbeat or
 * a fenced write finds the row reaped), the run must stop at its next
 * checkpoint: the replacement refresh owns the profile's matches now.
 */
interface RunClaim {
  readonly refreshId: number;
  /** Throws {@link ClaimLostError} once the claim is lost. */
  assertHeld(): void;
  /** Records that the claim is lost. */
  lose(): void;
}

/**
 * Runs the job refresh pipeline.
 *
 * The pipeline used to live inside the HTTP handler, where an error thrown
 * while scoring escaped an un-awaited callback and left the refresh stuck in
 * `IN_PROGRESS` forever. Here every failure path ends the refresh as FAILED,
 * and the fetch callback is awaited so `COMPLETED` is only written once the
 * last batch has actually been scored and stored.
 *
 * Each job is scored against background retrieved from the knowledge service
 * with the job description as the query. The match row records the corpus
 * version the background came from, so a later upload marks it stale.
 *
 * The API builds it with {@link createJobRefreshService}, which has no job
 * fetcher and so never launches Chrome; the worker builds it with
 * {@link createJobRefreshRunner}, which also runs refreshes.
 */
export function createJobRefreshService(options: JobRefreshServiceOptions): JobRefreshService {
  const { enqueue, rescore } = buildJobRefresh(options);
  return { enqueue, rescore };
}

/** {@link createJobRefreshService} plus running refreshes with `jobFetchService`. */
export function createJobRefreshRunner(
  options: JobRefreshRunnerOptions,
): JobRefreshService & JobRefreshRunner {
  const { enqueue, rescore, runQueued } = buildJobRefresh(options);
  return { enqueue, rescore, runQueued: (refresh) => runQueued(refresh, options.jobFetchService) };
}

function buildJobRefresh(options: JobRefreshServiceOptions) {
  const {
    jobService,
    profileJobService,
    profileService,
    refreshStatusService,
    knowledge,
    logger,
    matchConcurrency = DEFAULT_MATCH_CONCURRENCY,
    claimant = processClaimant(),
    heartbeatMs = REFRESH_HEARTBEAT_MS,
    requirementsExtractor = createRoleRequirementsExtractor({
      timeoutMs: JOB_REQUIREMENTS_TIMEOUT_MS,
    }),
    now = () => new Date(),
  } = options;
  const queue = createRefreshQueue(refreshStatusService, claimant);

  async function loadProfile(profileId: number): Promise<Profile> {
    const profile = await profileService.getProfileById(profileId);
    if (!profile) {
      throw new ProfileNotFoundError(profileId);
    }
    return profile;
  }

  const knowledgeFor = (profile: Profile): Promise<JobKnowledgeSource | null> =>
    knowledgeForProfile(knowledge, profileService, profile.id);

  /**
   * The profile, if it can be refreshed. A refresh needs a numeric LinkedIn
   * geo id; checking before the row is recorded turns a background failure
   * into an immediate, actionable error.
   */
  async function loadRefreshableProfile(profileId: number): Promise<Profile> {
    const profile = await loadProfile(profileId);
    if (!isValidGeoId(profile.location)) {
      throw new InvalidProfileLocationError(profileId, profile.location);
    }
    return profile;
  }

  async function enqueue(input: {
    profileId: number;
    datePosted: DatePosted;
  }): Promise<{ refreshStatusId: number }> {
    const { profileId, datePosted } = input;
    await loadRefreshableProfile(profileId);
    const refresh = await queue.enqueue(profileId, datePosted);
    return { refreshStatusId: refresh.id };
  }

  async function runQueued(refresh: RefreshStatus, fetcher: JobFetchService): Promise<void> {
    const { id: refreshId, profileId } = refresh;
    if (refresh.claimedBy !== claimant) {
      throw new Error(`Refresh ${refreshId} is not claimed by this process: claim it first`);
    }
    await runClaimed(refreshId, (claim) =>
      runPipeline(claim, profileId, refresh.requestedDatePosted, fetcher),
    );
  }

  async function rescore(input: {
    profileId: number;
  }): Promise<{ refreshStatusId: number | null }> {
    const { profileId } = input;
    const profile = await loadProfile(profileId);
    // A profile that may not use the knowledge base gets the same answer as
    // when the service is not configured: there is nothing to rescore against.
    const source = await knowledgeFor(profile);
    if (!source) {
      throw new KnowledgeNotConfiguredError();
    }

    // Nothing stale means nothing to do, so no refresh row is claimed. The
    // run checks again, since the corpus may change before it starts.
    let version: number;
    try {
      version = await source.getVersion();
    } catch (error) {
      throw new KnowledgeUnavailableError({ cause: error });
    }
    // A job's seniority or employment type can be filled in after it was
    // matched, which excludes the match without any profile edit. Delete
    // those first, so they are neither counted as stale nor rescored (#355).
    // The knowledge calls above take round trips, so the profile is read
    // again: the prune uses the filters as they are now (#389).
    const current = await loadProfile(profileId);
    await profileJobService.pruneExcludedMatches(current);
    const keys = await profileJobService.getMatchKeysForProfile(profileId);
    if (!keys.some((key) => isScoreStale(key.knowledgeVersion, version))) {
      return { refreshStatusId: null };
    }

    const refreshId = await claimRefresh(profileId);

    // Runs in the background. Failures land on the row; the catch is a last resort.
    runClaimed(refreshId, (claim) => runRescore(claim, current, source)).catch((error: unknown) => {
      logger.error({ err: error, refreshId, profileId }, 'Job rescore crashed');
    });

    return { refreshStatusId: refreshId };
  }

  /**
   * Inserts the refresh row that makes this run the profile's only active
   * one, claimed by this process. Refreshes and rescores share it, so they
   * never score at once; two of them would score the same jobs twice and race
   * on the status row.
   */
  async function claimRefresh(profileId: number): Promise<number> {
    const refresh = await recordActiveRefresh(refreshStatusService, profileId, () =>
      refreshStatusService.newProfileRefreshStatus(profileId, claimant, 'RESCORE'),
    );
    return refresh.id;
  }

  /**
   * Runs a claimed refresh while heartbeating it, so stale-claim recovery
   * never fails it however long it runs, in this process or any other. A
   * beat that finds the row reaped marks the claim lost, and the run stops
   * at its next checkpoint ({@link RunClaim.assertHeld}) instead of scoring
   * on alongside the replacement refresh. A fetch already in progress is not
   * interrupted; its results are dropped when it reports them.
   */
  async function runClaimed(
    refreshId: number,
    run: (claim: RunClaim) => Promise<void>,
  ): Promise<void> {
    const controller = new AbortController();
    const claim: RunClaim = {
      refreshId,
      assertHeld: () => {
        if (controller.signal.aborted) throw new ClaimLostError(refreshId);
      },
      lose: () => controller.abort(),
    };
    const stop = startHeartbeat(refreshStatusService, refreshId, claimant, {
      logger,
      onLost: claim.lose,
      intervalMs: heartbeatMs,
    });
    try {
      await run(claim);
    } finally {
      stop();
    }
  }

  /** Writes the run's row; throws {@link ClaimLostError}, ending the run, once it is not ours. */
  async function write(
    claim: RunClaim,
    options: Parameters<RefreshStatusService['updateRefreshStatus']>[2],
  ): Promise<void> {
    claim.assertHeld();
    if (!(await refreshStatusService.updateRefreshStatus(claim.refreshId, claimant, options))) {
      claim.lose();
      throw new ClaimLostError(claim.refreshId);
    }
  }

  function makeTransition(claim: RunClaim) {
    let state: RefreshState = { ...INITIAL_REFRESH_STATE };
    return async (
      event: RefreshEvent,
      description?: string,
      extra: Pick<RefreshStatusWrite, 'searchWindowSeconds'> = {},
    ): Promise<void> => {
      state = nextRefreshState(state, event);
      await write(claim, {
        ...extra,
        status: state.status,
        step: state.step,
        ...(description === undefined ? {} : { description }),
      });
    };
  }

  /**
   * Ends a run as FAILED, unless it lost its claim (the row is no longer
   * ours to write). If the write fails, stale-claim recovery ends the row once
   * the heartbeat stops, so the error is logged, not thrown.
   */
  async function markFailed(
    transition: (event: RefreshEvent, description?: string) => Promise<void>,
    context: { refreshId: number; profileId: number },
    error: unknown,
  ): Promise<void> {
    if (error instanceof ClaimLostError) return;
    try {
      await transition({ type: 'FAILED' }, errorMessage(error));
    } catch (writeError) {
      logger.error({ err: writeError, ...context }, 'Could not mark the refresh as failed');
    }
  }

  /**
   * Reads what a run scores against. When the service is configured the
   * corpus version is required: without it the run could not tell which
   * scores are stale, so the run fails. The overall background is optional,
   * but a failure to read it marks the run as degraded. It is cached by the
   * version read here, so it is retrieved once per corpus change.
   */
  async function loadBackground(source: JobKnowledgeSource | null): Promise<RunBackground> {
    if (!source) {
      return { source: null, version: null, summary: [], degraded: false };
    }
    const version = await source.getVersion();
    try {
      const summary = await source.getBackgroundSummary(version);
      return { source, version, summary, degraded: false };
    } catch (error) {
      logger.warn({ err: error }, 'Could not read the overall background; scoring without it');
      return { source, version, summary: [], degraded: true };
    }
  }

  async function runPipeline(
    claim: RunClaim,
    profileId: number,
    datePosted: DatePosted,
    fetcher: JobFetchService,
  ): Promise<void> {
    const { refreshId } = claim;
    const transition = makeTransition(claim);

    let scored = 0;
    let failed = 0;
    let skipped = 0;

    try {
      // The run uses the profile as it is now (its latest keywords and location),
      // and fails only if it was deleted or its location is no longer valid.
      const profile = await loadRefreshableProfile(profileId);

      // Resolved now, not when the row was queued, so `auto` reaches back from
      // the run's actual start. The run's own row is still active, so it is
      // never the last completed search.
      const { seconds: windowSeconds } = await resolveSearchWindow(
        datePosted,
        profileId,
        refreshStatusService,
        now(),
      );
      const query = buildJobSearchQuery({
        keywords: profile.keywords,
        geoId: profile.location,
        filters: resolveSearchFilters(profile, windowSeconds),
      });

      // The row records the window it searched, which is what marks it as a
      // search (a rescore records none) for the next `auto` run.
      await transition({ type: 'STARTED' }, 'Started job fetch.', {
        searchWindowSeconds: windowSeconds,
      });

      const source = await knowledgeFor(profile);
      if (!source) {
        logger.info(
          { refreshId, profileId: profile.id },
          'No knowledge base for this profile; scoring on its fields alone',
        );
      }
      const background = await loadBackground(source);

      await fetcher.runJobFetch(
        query,
        async (fetchedJobs: Array<JobInput>) => {
          claim.assertHeld();
          await transition({ type: 'JOBS_FETCHED' });
          const result = await scoreFetchedJobs(claim, profile, background, fetchedJobs);
          scored += result.scored;
          failed += result.failed;
          skipped += result.skipped;
        },
        async (status: string) => {
          claim.assertHeld();
          await write(claim, { description: status });
        },
      );

      // A match the profile's filters now exclude stays otherwise: a job's
      // seniority or employment type filled in after it was matched, or a
      // filter narrowed while the run fetched (#355, #389). Pruned against the
      // profile as it is now; a profile deleted meanwhile has no matches left.
      claim.assertHeld();
      const current = await profileService.getProfileById(profileId);
      if (current) {
        await profileJobService.pruneExcludedMatches(current);
      } else {
        logger.info(
          { refreshId, profileId },
          'Profile deleted during the refresh; skipping the excluded-match prune',
        );
      }

      await transition(
        { type: 'COMPLETED' },
        `Refresh completed. Scored ${scored} job(s), ${failed} failed to evaluate.` +
          (skipped > 0
            ? ` Skipped ${skipped} outside the profile's experience level or employment type.`
            : ''),
      );
    } catch (error) {
      logger.error({ err: error, refreshId, profileId }, 'Job refresh failed');
      await markFailed(transition, { refreshId, profileId }, error);
    }
  }

  async function runRescore(
    claim: RunClaim,
    queuedProfile: Profile,
    source: JobKnowledgeSource,
  ): Promise<void> {
    const { refreshId } = claim;
    const profileId = queuedProfile.id;
    const transition = makeTransition(claim);
    try {
      await transition({ type: 'STARTED' }, 'Checking for stale matches.');
      const background = await loadBackground(source);
      claim.assertHeld();

      // Reading the background takes knowledge-service round trips, so the
      // profile is read again: the prune and the scoring use the filters as
      // they are now, not as they were when the rescore was asked for (#389).
      const profile = await loadProfile(profileId);
      claim.assertHeld();

      await profileJobService.pruneExcludedMatches(profile);
      const keys = await profileJobService.getMatchKeysForProfile(profile.id);
      const staleIds = keys
        .filter((key) => isScoreStale(key.knowledgeVersion, background.version))
        .map((key) => key.jobId);

      await transition(
        { type: 'FILTERING_STARTED' },
        `Rescoring ${staleIds.length} stale match(es).`,
      );

      // The current job rows: the posting text to score, and the hash the
      // row records for that text.
      const staleJobs = staleIds.length > 0 ? await jobService.getJobsByIds(staleIds) : [];
      const result = await scoreJobs(claim, profile, background, staleJobs);

      if (result.scored === 0 && result.failed > 0) {
        throw new Error(
          `Rescore failed: none of the ${result.failed} stale match(es) could be evaluated.`,
        );
      }

      await transition(
        { type: 'COMPLETED' },
        `Rescore completed. Rescored ${result.scored} match(es), ${result.failed} failed to evaluate.`,
      );
    } catch (error) {
      logger.error({ err: error, refreshId, profileId }, 'Job rescore failed');
      await markFailed(transition, { refreshId, profileId }, error);
    }
  }

  async function scoreFetchedJobs(
    claim: RunClaim,
    profile: Profile,
    background: RunBackground,
    fetchedJobs: Array<JobInput>,
  ): Promise<FetchedBatch> {
    // Independent: the keys of this profile's matches do not depend on the insert.
    const [savedJobs, matchKeys] = await Promise.all([
      jobService.bulkInsertJobs(fetchedJobs),
      profileJobService.getMatchKeysForProfile(profile.id),
    ]);

    // Every job is stored (another profile may want it), but this profile
    // scores only those its experience level and employment type filters keep:
    // LinkedIn's logged-out search ignores them (#340, #350). A job whose
    // value the page did not show is kept.
    const wanted = savedJobs.filter((job) => matchesJobCriteria(job, profile));

    // Jobs already scored for this profile are skipped unless their content
    // changed or their score is stale against the current knowledge version.
    const toScore = selectJobsToScore(wanted, matchKeys, background.version);

    const result = await scoreJobs(claim, profile, background, toScore);
    return { ...result, skipped: savedJobs.length - wanted.length };
  }

  /**
   * The requirements to retrieve with in place of a long posting's
   * description, or null to use the plain cut. Extracted once per posting
   * and stored on the job row with the hash it was extracted from, so every
   * profile and every rescore reuses it until the posting changes. A failed
   * extraction is not stored, and the long posting's plain-cut score is
   * `degraded` so the next rescore retries it; a failed store only costs a
   * later extraction.
   */
  async function requirementsFor(
    job: JobToScore,
  ): Promise<{ text: string | null; degraded: boolean }> {
    if (job.requirements && job.requirementsHash === job.hash) {
      return { text: job.requirements, degraded: false };
    }
    const prefixChars = retrievalPrefix(job.position).length;
    const extracted = await requirementsExtractor.extract(job.description, {
      log: logger,
      prefixChars,
    });
    if (extracted === null) {
      return { text: null, degraded: !fitsRetrieveQuery(job.description, prefixChars) };
    }
    try {
      await jobService.setJobRequirements(job.id, job.hash, extracted);
    } catch (error) {
      logger.warn({ err: error, jobId: job.id }, 'Could not store the extracted requirements');
    }
    return { text: extracted, degraded: false };
  }

  /**
   * Scoring takes minutes, and the profile was loaded before it began. The
   * insert upserts, so a match for a job the profile's filters excluded in
   * the meantime (#355) would come back; drop those rows against the
   * profile's current filters. A profile deleted meanwhile has nothing to keep.
   * A filter narrowed in the milliseconds between this read and the upsert
   * still lets a row through; the next narrowing, refresh or rescore prunes it.
   */
  async function withoutExcludedByCurrentFilters(
    profileId: number,
    jobsScored: readonly JobToScore[],
    rows: InsertProfileJobInput[],
  ): Promise<InsertProfileJobInput[]> {
    if (rows.length === 0) return rows;
    const current = await profileService.getProfileById(profileId);
    if (!current) return [];
    const byId = new Map(jobsScored.map((job) => [job.id, job]));
    return rows.filter((row) => {
      const job = byId.get(row.job_id);
      return (
        !job ||
        matchesJobCriteria(
          {
            seniorityLevel: job.seniorityLevel ?? null,
            employmentType: job.employmentType ?? null,
          },
          current,
        )
      );
    });
  }

  /**
   * Retrieves background for each job, scores it and stores the matches.
   * Each row records the corpus version its chunks came from, so a corpus
   * change during the run leaves that row stale rather than mislabelled.
   * A lost claim ends the batch: no further job is scored and nothing is
   * stored.
   */
  async function scoreJobs(
    claim: RunClaim,
    profile: Profile,
    background: RunBackground,
    toScore: readonly JobToScore[],
  ): Promise<ScoredBatch> {
    const evaluations = await mapWithConcurrency(
      toScore,
      matchConcurrency,
      async (job): Promise<EvaluationResult> => {
        try {
          claim.assertHeld();
          // A job whose background cannot be retrieved fails on its own,
          // rather than being scored as if the candidate had none.
          const requirements = background.source ? await requirementsFor(job) : null;
          const retrieved = background.source
            ? await background.source.retrieve(buildJobRetrievalQuery(job, requirements?.text))
            : null;
          const degraded = background.degraded || (requirements?.degraded ?? false);
          const chunks = retrieved?.chunks ?? [];

          const result = await matchJob({
            jobDescription: buildJobDescription(job),
            profileContext: buildSearchProfileContext(profile, {
              summary: background.summary,
              chunks,
            }),
          });
          claim.assertHeld();

          logger.info(
            {
              profileId: profile.id,
              jobId: job.id,
              position: job.position,
              company: job.company,
              score: result.score,
              band: result.band,
              knowledgeVersion: retrieved?.version ?? null,
            },
            'Job match evaluated',
          );

          return {
            ok: true as const,
            row: {
              profile_id: profile.id,
              job_id: job.id,
              job_hash: job.hash,
              score: result.score,
              band: result.band,
              explanation: result.analysis,
              first_skill_match: result.matchedSkills[0] ?? null,
              second_skill_match: result.matchedSkills[1] ?? null,
              third_skill_match: result.matchedSkills[2] ?? null,
              summary: result.summary,
              // A degraded run's rows, and a long posting scored on the plain
              // cut, stay stale so a later run redoes them.
              knowledge_version: degraded ? null : (retrieved?.version ?? null),
              evidence: evidenceFromChunks(chunks),
            },
          };
        } catch (error) {
          // A lost claim ends the whole run, not just this job.
          if (error instanceof ClaimLostError) throw error;
          // One job failing to score must not abandon the rest of the batch.
          logger.error(
            { err: error, profileId: profile.id, jobId: job.id },
            'Job match evaluation failed',
          );
          return { ok: false };
        }
      },
    );

    const rows = evaluations
      .filter((entry): entry is { ok: true; row: InsertProfileJobInput } => entry.ok)
      .map((entry) => entry.row);

    claim.assertHeld();
    const kept = await withoutExcludedByCurrentFilters(profile.id, toScore, rows);
    if (kept.length > 0) await profileJobService.bulkInsertProfileJobs(kept);

    // Rows dropped for the current filters were evaluated, not failed.
    return { scored: kept.length, failed: evaluations.length - rows.length };
  }

  return { enqueue, rescore, runQueued };
}

/** Longest failure description stored on a refresh row. */
const MAX_DESCRIPTION_LENGTH = 300;

/**
 * The text stored in `refresh_status.description` and returned by the API: the
 * error's first line, masked (a failed Drizzle query carries its bound params
 * and a connection error its URL) and capped.
 */
export function errorMessage(error: unknown): string {
  if (!(error instanceof Error)) return 'Unknown error';
  const firstLine = scrub(error.message).split('\n')[0].trim();
  return (firstLine || 'Unknown error').slice(0, MAX_DESCRIPTION_LENGTH);
}
