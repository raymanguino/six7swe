import { eq, and, desc, lt, isNull, isNotNull, notExists, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from '../index';
import {
  refreshStatus,
  type RefreshKind,
  type RefreshStatus as RefreshStatusType,
} from '../schema/jobHunt';
import { isUniqueViolation } from '../uniqueViolation';
import { ActiveRefreshExistsError, type DatePosted } from '../../domain/jobHunt';

export interface RefreshStatusService {
  newProfileRefreshStatus(
    profileId: number,
    claimedBy: string,
    kind?: RefreshKind,
  ): Promise<RefreshStatusType>;
  enqueueRefresh(profileId: number, datePosted: DatePosted): Promise<RefreshStatusType>;
  claimNextRefresh(claimedBy: string): Promise<RefreshStatusType | null>;
  releaseRefresh(id: number, claimedBy: string): Promise<boolean>;
  heartbeatRefresh(id: number, claimedBy: string): Promise<boolean>;
  getRefreshStatus(id: number): Promise<RefreshStatusType | null>;
  getActiveRefreshForProfile(profileId: number): Promise<RefreshStatusType | null>;
  getLatestRefreshForProfile(profileId: number): Promise<RefreshStatusType | null>;
  getLastCompletedSearch(profileId: number): Promise<CompletedSearch | null>;
  failStaleRefreshes(olderThan: Date, queuedBefore: Date): Promise<number>;
  updateRefreshStatus(id: number, claimedBy: string, options: RefreshStatusWrite): Promise<boolean>;
  endSuccess(id: number, claimedBy: string, summary?: string): Promise<boolean>;
  endFailure(id: number, claimedBy: string, error?: string): Promise<boolean>;
}

/** What a run writes to its row. */
export type RefreshStatusWrite = Partial<
  Pick<RefreshStatusType, 'status' | 'step' | 'description' | 'searchWindowSeconds'>
>;

/** A refresh that searched LinkedIn and completed. */
export interface CompletedSearch {
  /**
   * When the run started: its row's `claimed_at` (when a worker or the API
   * took it up), or `created_at` for a row from before claims were recorded.
   * A queued row's `created_at` is when it was queued, which can be well
   * before the run started.
   */
  startedAt: Date;
  /** The `f_TPR` window it searched, in seconds. */
  windowSeconds: number;
}

const isActive = or(eq(refreshStatus.status, 'PENDING'), eq(refreshStatus.status, 'IN_PROGRESS'));

/**
 * Row `id` is still `claimedBy`'s active claim. Every write a run makes is
 * fenced by it, so a run that was reaped (or finished) can never write again.
 */
function heldBy(id: number, claimedBy: string) {
  return and(eq(refreshStatus.id, id), eq(refreshStatus.claimedBy, claimedBy), isActive);
}

/**
 * Inserts an active refresh row for a profile.
 *
 * Throws {@link ActiveRefreshExistsError} when the profile already has an
 * active refresh. The partial unique index on `refresh_status` decides this,
 * so the outcome is correct even when two requests race.
 */
async function insertActiveRefresh(
  profileId: number,
  claim: Pick<RefreshStatusType, 'claimedBy' | 'claimedAt' | 'heartbeatAt'>,
  description = '',
  kind: RefreshKind = 'REFRESH',
  datePosted?: DatePosted,
): Promise<RefreshStatusType> {
  // Every refresh_status time is written from here, never by the database's
  // now(), so they all compare in UTC whatever the session time zone.
  const now = new Date();
  try {
    const [row] = await db
      .insert(refreshStatus)
      .values({
        profileId,
        createdAt: now,
        updatedAt: now,
        status: 'PENDING',
        step: 'PENDING',
        description,
        kind,
        ...(datePosted === undefined ? {} : { requestedDatePosted: datePosted }),
        ...claim,
      })
      .returning();
    if (!row) {
      throw new Error('Failed to create refresh status');
    }
    return row;
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ActiveRefreshExistsError(profileId);
    }
    throw error;
  }
}

/**
 * Creates a PENDING refresh row that `claimedBy` runs straight away, so it is
 * claimed (and heartbeating) from the start and never enters the queue.
 * Throws {@link ActiveRefreshExistsError} when the profile already has an
 * active refresh.
 */
export async function newProfileRefreshStatus(
  profileId: number,
  claimedBy: string,
  kind: RefreshKind = 'REFRESH',
): Promise<RefreshStatusType> {
  const now = new Date();
  return insertActiveRefresh(profileId, { claimedBy, claimedAt: now, heartbeatAt: now }, '', kind);
}

/**
 * Queues a refresh: a PENDING row with no claim, for a worker to claim with
 * {@link claimNextRefresh}. The row records the date range the run was asked
 * for (`datePosted`); the worker resolves it to seconds when it starts the
 * run, so `auto` is measured from the run's start. Throws
 * {@link ActiveRefreshExistsError} when the profile already has an active
 * (queued or running) refresh.
 */
export async function enqueueRefresh(
  profileId: number,
  datePosted: DatePosted,
): Promise<RefreshStatusType> {
  return insertActiveRefresh(
    profileId,
    { claimedBy: null, claimedAt: null, heartbeatAt: null },
    QUEUED_DESCRIPTION,
    'REFRESH',
    datePosted,
  );
}

/** What a queued row reports until a worker starts it, so a missing worker shows. */
export const QUEUED_DESCRIPTION = 'Queued; waiting for the job worker to start it.';

/**
 * Claims the oldest queued refresh for `claimedBy`, or returns null when none
 * is queued. `for update skip locked` makes the claim atomic: concurrent
 * claimers lock different rows, so two replicas never claim the same one.
 * The row stays PENDING until its run reports a step.
 */
export async function claimNextRefresh(claimedBy: string): Promise<RefreshStatusType | null> {
  const now = new Date();
  const [row] = await db
    .update(refreshStatus)
    .set({ claimedBy, claimedAt: now, heartbeatAt: now, updatedAt: now })
    .where(
      eq(
        refreshStatus.id,
        sql`(select ${refreshStatus.id} from ${refreshStatus}
          where ${refreshStatus.status} = 'PENDING' and ${refreshStatus.claimedAt} is null
          order by ${refreshStatus.id}
          limit 1
          for update skip locked)`,
      ),
    )
    .returning();
  return row ?? null;
}

/**
 * Gives back a claim `claimedBy` has not started, so the row is queued again
 * for the next worker to claim. Only a row still PENDING under this claim is
 * released; false when it is not (it was reaped, or its run already began).
 */
export async function releaseRefresh(id: number, claimedBy: string): Promise<boolean> {
  const rows = await db
    .update(refreshStatus)
    .set({ claimedBy: null, claimedAt: null, heartbeatAt: null, updatedAt: new Date() })
    .where(and(heldBy(id, claimedBy), eq(refreshStatus.status, 'PENDING')))
    .returning({ id: refreshStatus.id });
  return rows.length > 0;
}

/** A heartbeat's own query limit: well under the 60 s beat interval. */
const HEARTBEAT_STATEMENT_TIMEOUT_MS = 30_000;

/**
 * Records that `claimedBy` is still running the refresh. False when the row
 * is no longer an active claim of `claimedBy` (it finished, or recovery
 * failed it), in which case the runner should stop heartbeating.
 */
export async function heartbeatRefresh(id: number, claimedBy: string): Promise<boolean> {
  // Bounded in the database, so a slow beat fails, and frees its connection,
  // instead of blocking every later beat (they run one at a time).
  return db.transaction(async (tx) => {
    await tx.execute(sql.raw(`set local statement_timeout = ${HEARTBEAT_STATEMENT_TIMEOUT_MS}`));
    const rows = await tx
      .update(refreshStatus)
      .set({ heartbeatAt: new Date() })
      .where(heldBy(id, claimedBy))
      .returning({ id: refreshStatus.id });
    return rows.length > 0;
  });
}

export async function getRefreshStatus(id: number): Promise<RefreshStatusType | null> {
  const [row] = await db.select().from(refreshStatus).where(eq(refreshStatus.id, id));
  return row ?? null;
}

/**
 * Returns the refresh that is currently running for a profile, if any.
 *
 * Used to reject a second concurrent refresh for the same profile.
 */
export async function getActiveRefreshForProfile(
  profileId: number,
): Promise<RefreshStatusType | null> {
  const [row] = await db
    .select()
    .from(refreshStatus)
    .where(and(eq(refreshStatus.profileId, profileId), isActive))
    .orderBy(desc(refreshStatus.id))
    .limit(1);
  return row ?? null;
}

/**
 * The profile's most recent run (a refresh or a rescore, of any outcome); null
 * when it never had one. Newest first by id, like the other per-profile reads.
 */
export async function getLatestRefreshForProfile(
  profileId: number,
): Promise<RefreshStatusType | null> {
  const [row] = await db
    .select()
    .from(refreshStatus)
    .where(eq(refreshStatus.profileId, profileId))
    .orderBy(desc(refreshStatus.id))
    .limit(1);
  return row ?? null;
}

/**
 * The profile's latest refresh that searched LinkedIn and COMPLETED; null when
 * it has none. Failed and in-progress runs are ignored, and so are rescores
 * (they search nothing, so record no window), so neither moves an `auto`
 * window. A completed preset run does count. Its start is when it was
 * claimed, not queued (see {@link CompletedSearch.startedAt}).
 */
export async function getLastCompletedSearch(profileId: number): Promise<CompletedSearch | null> {
  const startedAt = sql<Date | null>`coalesce(${refreshStatus.claimedAt}, ${refreshStatus.createdAt})`;
  const [row] = await db
    .select({
      claimedAt: refreshStatus.claimedAt,
      createdAt: refreshStatus.createdAt,
      searchWindowSeconds: refreshStatus.searchWindowSeconds,
    })
    .from(refreshStatus)
    .where(
      and(
        eq(refreshStatus.profileId, profileId),
        eq(refreshStatus.status, 'COMPLETED'),
        isNotNull(refreshStatus.searchWindowSeconds),
        isNotNull(startedAt),
      ),
    )
    .orderBy(desc(refreshStatus.id))
    .limit(1);
  const started = row?.claimedAt ?? row?.createdAt;
  if (!row || !started || row.searchWindowSeconds === null) return null;
  return { startedAt: started, windowSeconds: row.searchWindowSeconds };
}

/**
 * When the profile's latest refresh (of any outcome, from any process) was
 * started; null when it never had one. The scraper worker's schedule reads
 * it, so a restart does not reset the clock and a user-triggered refresh
 * counts as a run.
 */
export async function getLatestRefreshStartedAt(profileId: number): Promise<Date | null> {
  const [row] = await db
    .select({ createdAt: refreshStatus.createdAt })
    .from(refreshStatus)
    .where(eq(refreshStatus.profileId, profileId))
    .orderBy(desc(refreshStatus.id))
    .limit(1);
  return row?.createdAt ?? null;
}

/**
 * Fails every active claim whose runner has stopped heartbeating since
 * `olderThan`, whichever process claimed it, so a crashed run never stays
 * active forever. A live run heartbeats, so it is never reaped however long
 * it takes. An unclaimed row is failed too, so it never blocks its profile
 * for good: IN_PROGRESS (from before the queue) once its last write is older
 * than `olderThan`. PENDING (queued) once it was queued before `queuedBefore`
 * and the worker has shown no sign of life since then: no claimed REFRESH row,
 * whatever its status, has heartbeaten (or been claimed) at or after
 * `queuedBefore`. A finished run keeps its last heartbeat, so a row waiting
 * behind other refreshes is not failed. Rescores do not count: the API runs
 * them. Deleting a profile deletes its rows, and with them this sign of life.
 */
export async function failStaleRefreshes(olderThan: Date, queuedBefore: Date): Promise<number> {
  const stale = olderThan.toISOString();
  // Aliased, so its columns do not resolve to the row being updated.
  const run = alias(refreshStatus, 'worker_run');
  const recentWorkerRun = db
    .select({ id: run.id })
    .from(run)
    .where(
      and(
        eq(run.kind, 'REFRESH'),
        isNotNull(run.claimedAt),
        sql`coalesce(${run.heartbeatAt}, ${run.claimedAt}) >= ${queuedBefore.toISOString()}`,
      ),
    );
  const rows = await db
    .update(refreshStatus)
    .set({
      status: 'FAILED',
      step: 'PENDING',
      description: sql`case when ${refreshStatus.claimedAt} is null and ${refreshStatus.status} = 'PENDING'
        then 'No job worker started this refresh. Try again later.'
        else 'Refresh did not complete; the process running it stopped before it finished.' end`,
      updatedAt: new Date(),
    })
    .where(
      and(
        isActive,
        or(
          and(
            isNotNull(refreshStatus.claimedAt),
            sql`coalesce(${refreshStatus.heartbeatAt}, ${refreshStatus.claimedAt}) < ${stale}`,
          ),
          and(
            isNull(refreshStatus.claimedAt),
            eq(refreshStatus.status, 'IN_PROGRESS'),
            sql`coalesce(${refreshStatus.updatedAt}, ${refreshStatus.createdAt}) < ${stale}`,
          ),
          and(
            isNull(refreshStatus.claimedAt),
            eq(refreshStatus.status, 'PENDING'),
            lt(refreshStatus.createdAt, queuedBefore),
            notExists(recentWorkerRun),
          ),
        ),
      ),
    )
    .returning({ id: refreshStatus.id });

  return rows.length;
}

/**
 * Writes the run's progress; false when the row is no longer `claimedBy`'s
 * active claim. A write is also a heartbeat, so a run is alive while it reports.
 */
export async function updateRefreshStatus(
  id: number,
  claimedBy: string,
  options: RefreshStatusWrite,
): Promise<boolean> {
  const result = await db
    .update(refreshStatus)
    .set({ ...options, updatedAt: new Date(), heartbeatAt: new Date() })
    .where(heldBy(id, claimedBy))
    .returning({ id: refreshStatus.id });
  return result.length > 0;
}

export async function endSuccess(id: number, claimedBy: string, summary?: string) {
  return updateRefreshStatus(id, claimedBy, {
    status: 'COMPLETED',
    step: 'PENDING',
    description: summary ?? null,
  });
}

export async function endFailure(id: number, claimedBy: string, error?: string) {
  return updateRefreshStatus(id, claimedBy, {
    status: 'FAILED',
    step: 'PENDING',
    description: error ?? null,
  });
}
