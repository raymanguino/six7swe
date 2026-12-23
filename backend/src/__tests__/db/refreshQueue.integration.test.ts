/**
 * The refresh queue on `refresh_status` (#253) against a real Postgres (see
 * `lockdownDatabase.ts`): a throwaway database migrated from `migrations/`,
 * queried through `db/api/refreshStatus.ts` itself.
 */

import path from 'node:path';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { ActiveRefreshExistsError } from '../../domain/jobHunt';
import { createRefreshQueue } from '../../services/jobHunt/refreshQueue';
import { createRefreshWorker } from '../../services/jobHunt/refreshWorker';
import { databaseUrl, describeWithDatabase, runSuffix, useTestDatabase } from './lockdownDatabase';

type RefreshApi = typeof import('../../db/api/refreshStatus');

describeWithDatabase('the refresh queue against a real database', () => {
  const database = `six7swe_queue_test_${runSuffix()}`;
  const db = useTestDatabase(database, 'select 1', [], []);
  let api: RefreshApi;
  let closeClient: () => Promise<void>;
  let nextProfile = 0;

  beforeAll(async () => {
    await migrate(drizzle(db.owner), {
      migrationsFolder: path.resolve(__dirname, '../../../migrations'),
    });
    // The database client reads DATABASE_URL when it is first imported.
    process.env.DATABASE_URL = databaseUrl(database);
    const client = await import('../../db/index');
    closeClient = () => client.db.$client.end();
    api = await import('../../db/api/refreshStatus');
    await db.owner`insert into users (name, email) values ('Owner', null)`;
  }, 60_000);

  afterAll(async () => {
    await closeClient?.();
  });

  /** A new profile, so each test starts with no active refresh. */
  async function newProfile(): Promise<number> {
    nextProfile += 1;
    const [row] = await db.owner<{ id: number }[]>`
      insert into profiles (user_id, name, keywords, location)
      values (1, ${`p${nextProfile}`}, '{}', '105149290') returning id`;
    if (!row) throw new Error('no profile');
    return row.id;
  }

  /** Moves a row's timestamps into the past, as if it had been left there. */
  async function age(id: number, minutes: number): Promise<void> {
    const past = new Date(Date.now() - minutes * 60_000);
    await db.owner`
      update refresh_status
      set heartbeat_at = case when heartbeat_at is null then null else ${past.toISOString()}::timestamp end,
          updated_at = ${past.toISOString()}::timestamp, created_at = ${past.toISOString()}::timestamp
      where id = ${id}`;
  }

  const minutesAgo = (m: number): Date => new Date(Date.now() - m * 60_000);

  const clearRefreshes = async (): Promise<void> => {
    await db.owner`delete from refresh_status`;
  };

  /** Ends a row as its runner would, whoever claimed it. */
  const finish = (id: number) =>
    db.owner`update refresh_status set status = 'COMPLETED' where id = ${id}`;

  it('queues a refresh unclaimed and keeps one active refresh per profile', async () => {
    const profileId = await newProfile();
    const queued = await api.enqueueRefresh(profileId, 'auto');
    expect(queued).toMatchObject({
      status: 'PENDING',
      claimedBy: null,
      heartbeatAt: null,
      description: api.QUEUED_DESCRIPTION,
      requestedDatePosted: 'auto',
    });

    await expect(api.enqueueRefresh(profileId, 'auto')).rejects.toBeInstanceOf(
      ActiveRefreshExistsError,
    );
    await expect(api.newProfileRefreshStatus(profileId, 'api')).rejects.toBeInstanceOf(
      ActiveRefreshExistsError,
    );
    expect(await api.getActiveRefreshForProfile(profileId)).toMatchObject({ id: queued.id });

    await finish(queued.id);
    await expect(api.enqueueRefresh(profileId, 'auto')).resolves.toMatchObject({
      status: 'PENDING',
    });
  }, 30_000);

  it('records the date range a queued refresh asked for, and claims it with the row', async () => {
    const profileId = await newProfile();
    const queued = await api.enqueueRefresh(profileId, '3d');
    expect(queued.requestedDatePosted).toBe('3d');
    expect(await api.getRefreshStatus(queued.id)).toMatchObject({ requestedDatePosted: '3d' });
    await finish(queued.id);

    // A rescore records no choice of its own, so it keeps the column default.
    const rescore = await api.newProfileRefreshStatus(profileId, 'api-1', 'RESCORE');
    expect(rescore.requestedDatePosted).toBe('auto');
    await finish(rescore.id);
  }, 30_000);

  it('inserts an in-process refresh already claimed, so no worker claims it', async () => {
    const profileId = await newProfile();
    const row = await api.newProfileRefreshStatus(profileId, 'api-1');
    expect(row).toMatchObject({ claimedBy: 'api-1' });
    expect(row.heartbeatAt).toBeInstanceOf(Date);

    const claimed = await api.claimNextRefresh('worker');
    expect(claimed?.id).not.toBe(row.id);
    if (claimed) await finish(claimed.id);
    await finish(row.id);
  }, 30_000);

  it('claims the oldest queued refresh, and concurrent claims never share a row', async () => {
    // Drain anything earlier tests left queued.
    while (await api.claimNextRefresh('drain')) {
      /* claimed */
    }
    const queued: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      queued.push((await api.enqueueRefresh(await newProfile(), 'auto')).id);
    }

    const first = await api.claimNextRefresh('w-0');
    expect(first?.id).toBe(queued[0]);

    const claims = await Promise.all(
      Array.from({ length: 6 }, (_, i) => api.claimNextRefresh(`w-${i + 1}`)),
    );
    const won = claims.flatMap((row) => (row ? [row] : []));
    const ids = won.map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => queued.slice(1).includes(id))).toBe(true);

    // A row a lost race skipped is still queued; nothing is claimed twice.
    const rest: number[] = [];
    for (
      let row = await api.claimNextRefresh('late');
      row;
      row = await api.claimNextRefresh('late')
    ) {
      rest.push(row.id);
    }
    expect([...ids, ...rest].sort()).toEqual(queued.slice(1).sort());

    const rows = await db.owner<{ id: number; claimed_by: string }[]>`
      select id, claimed_by from refresh_status where id in ${db.owner(queued)}`;
    expect(rows.every((row) => row.claimed_by !== null)).toBe(true);
    await expect(api.claimNextRefresh('none-left')).resolves.toBeNull();
  }, 30_000);

  it('releases an unstarted claim back to the queue, and only its own (#390)', async () => {
    while (await api.claimNextRefresh('drain')) {
      /* claimed */
    }
    const queued = await api.enqueueRefresh(await newProfile(), 'auto');
    const claimed = await api.claimNextRefresh('stopping');
    expect(claimed?.id).toBe(queued.id);

    await expect(api.releaseRefresh(queued.id, 'someone-else')).resolves.toBe(false);
    await expect(api.releaseRefresh(queued.id, 'stopping')).resolves.toBe(true);
    const released = await api.getRefreshStatus(queued.id);
    expect(released).toMatchObject({
      status: 'PENDING',
      claimedBy: null,
      claimedAt: null,
      heartbeatAt: null,
    });

    const next = await api.claimNextRefresh('next');
    expect(next).toMatchObject({ id: queued.id, claimedBy: 'next' });
    await api.updateRefreshStatus(queued.id, 'next', { status: 'IN_PROGRESS' });
    await expect(api.releaseRefresh(queued.id, 'next')).resolves.toBe(false);
    await finish(queued.id);

    // A claim reaped by stale-claim recovery is not handed back by its old claimant.
    const reaped = await api.enqueueRefresh(await newProfile(), 'auto');
    await expect(api.claimNextRefresh('stale')).resolves.toMatchObject({ id: reaped.id });
    await age(reaped.id, 60);
    await api.failStaleRefreshes(minutesAgo(30), minutesAgo(360));
    expect((await api.getRefreshStatus(reaped.id))?.status).toBe('FAILED');
    await expect(api.releaseRefresh(reaped.id, 'stale')).resolves.toBe(false);
    expect(await api.getRefreshStatus(reaped.id)).toMatchObject({
      status: 'FAILED',
      claimedBy: 'stale',
    });
  }, 30_000);

  it('runs each queued refresh on exactly one of two concurrent workers', async () => {
    while (await api.claimNextRefresh('drain')) {
      /* claimed */
    }
    const queued: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      queued.push((await api.enqueueRefresh(await newProfile(), 'auto')).id);
    }

    const runs: Array<{ worker: string; id: number; claimedBy: string | null }> = [];
    const workerFor = (name: string) =>
      createRefreshWorker({
        queue: createRefreshQueue(api, name),
        runner: {
          runQueued: async (refresh) => {
            runs.push({ worker: name, id: refresh.id, claimedBy: refresh.claimedBy });
            await finish(refresh.id);
          },
        },
        scheduler: { tick: async () => null },
        failRun: async () => false,
        scheduleEveryMs: 60_000,
        logger: { info: () => undefined, error: () => undefined },
      });
    const workers = [workerFor('worker-a'), workerFor('worker-b')];

    // Both workers tick at once until the queue is empty.
    for (let round = 0; round < 4; round += 1) {
      await Promise.all(workers.map((worker) => worker.tick()));
    }

    expect(runs.map((run) => run.id).sort()).toEqual([...queued].sort());
    expect(runs.every((run) => run.claimedBy === run.worker)).toBe(true);
    const rows = await db.owner<{ id: number; claimed_by: string; status: string }[]>`
      select id, claimed_by, status from refresh_status where id in ${db.owner(queued)}`;
    for (const stored of rows) {
      expect(runs.find((run) => run.id === stored.id)?.worker).toBe(stored.claimed_by);
      expect(stored.status).toBe('COMPLETED');
    }
  }, 30_000);

  it('heartbeats only the claimant’s active claim', async () => {
    const profileId = await newProfile();
    const row = await api.newProfileRefreshStatus(profileId, 'owner-proc');
    const beatAt = async () => (await api.getRefreshStatus(row.id))?.heartbeatAt?.getTime();
    // A status write is a heartbeat too.
    await age(row.id, 10);
    await api.updateRefreshStatus(row.id, 'owner-proc', { description: 'scoring' });
    expect(await beatAt()).toBeGreaterThan(Date.now() - 60_000);
    await age(row.id, 10);

    await expect(api.heartbeatRefresh(row.id, 'someone-else')).resolves.toBe(false);
    await expect(api.heartbeatRefresh(row.id, 'owner-proc')).resolves.toBe(true);
    expect(await beatAt()).toBeGreaterThan(Date.now() - 60_000);

    await expect(api.endSuccess(row.id, 'someone-else')).resolves.toBe(false);
    await expect(api.endSuccess(row.id, 'owner-proc')).resolves.toBe(true);
    await expect(api.heartbeatRefresh(row.id, 'owner-proc')).resolves.toBe(false);
  }, 30_000);

  describe('a queued refresh older than the limit', () => {
    /** Runs recovery with the default limits: stale after 30 minutes, queued for 60. */
    const reap = () => api.failStaleRefreshes(minutesAgo(30), minutesAgo(60));

    async function oldQueued(): Promise<number> {
      const row = await api.enqueueRefresh(await newProfile(), 'auto');
      await age(row.id, 480);
      return row.id;
    }

    /** A claimed run whose last heartbeat was `beat` minutes ago. */
    async function claimedRun(beat: number, kind: 'REFRESH' | 'RESCORE' = 'REFRESH') {
      const row = await api.newProfileRefreshStatus(await newProfile(), 'w', kind);
      await db.owner`
        update refresh_status
        set claimed_at = ${minutesAgo(480).toISOString()}::timestamp,
            heartbeat_at = ${minutesAgo(beat).toISOString()}::timestamp
        where id = ${row.id}`;
      return row.id;
    }

    // Any run, from any test, is a sign of life, so each starts with none.
    beforeEach(clearRefreshes);

    it('survives while a refresh is running with a fresh heartbeat', async () => {
      const running = await claimedRun(0);
      const queued = await oldQueued();

      await expect(reap()).resolves.toBe(0);
      expect((await api.getRefreshStatus(queued))?.status).toBe('PENDING');
      expect((await api.getRefreshStatus(running))?.status).toBe('PENDING');
    }, 30_000);

    it('survives shortly after a run finished, completed or failed', async () => {
      for (const end of ['COMPLETED', 'FAILED'] as const) {
        await clearRefreshes();
        const run = await claimedRun(45);
        await db.owner`update refresh_status set status = ${end} where id = ${run}`;
        const queued = await oldQueued();

        await expect(reap()).resolves.toBe(0);
        expect((await api.getRefreshStatus(queued))?.status).toBe('PENDING');
      }
    }, 30_000);

    it('takes the claim time of a run that never heartbeated', async () => {
      const run = await claimedRun(0);
      await db.owner`update refresh_status set status = 'COMPLETED', heartbeat_at = null,
        claimed_at = ${minutesAgo(45).toISOString()}::timestamp where id = ${run}`;
      const queued = await oldQueued();

      await expect(reap()).resolves.toBe(0);
      expect((await api.getRefreshStatus(queued))?.status).toBe('PENDING');
    }, 30_000);

    it('is failed when there is no worker activity', async () => {
      const queued = await oldQueued();
      // Another queued row, and a newer one, are not signs of a worker.
      const newer = await api.enqueueRefresh(await newProfile(), 'auto');

      await expect(reap()).resolves.toBe(1);
      expect(await api.getRefreshStatus(queued)).toMatchObject({
        status: 'FAILED',
        description: expect.stringMatching(/No job worker/),
      });
      expect((await api.getRefreshStatus(newer.id))?.status).toBe('PENDING');
    }, 30_000);

    it('is failed when the only recent activity is a rescore', async () => {
      const rescore = await claimedRun(0, 'RESCORE');
      const queued = await oldQueued();

      await expect(reap()).resolves.toBe(1);
      expect((await api.getRefreshStatus(queued))?.status).toBe('FAILED');
      expect((await api.getRefreshStatus(rescore))?.status).toBe('PENDING');
    }, 30_000);

    it('is failed when the last refresh heartbeat is older than the limit', async () => {
      const run = await claimedRun(90);
      await db.owner`update refresh_status set status = 'COMPLETED' where id = ${run}`;
      const queued = await oldQueued();

      await expect(reap()).resolves.toBe(1);
      expect((await api.getRefreshStatus(queued))?.status).toBe('FAILED');
    }, 30_000);
  });

  it('fails stale claims and legacy unclaimed rows, never a live run or a finished one', async () => {
    await clearRefreshes();
    const inProgress = { status: 'IN_PROGRESS', step: 'FETCHING_JOBS' } as const;

    // Claimed, heartbeat stale: the runner died.
    const dead = await api.newProfileRefreshStatus(await newProfile(), 'dead');
    await api.updateRefreshStatus(dead.id, 'dead', inProgress);
    await age(dead.id, 60);

    // Claimed, no status write for an hour, but still heartbeating: a long scoring phase.
    const live = await api.newProfileRefreshStatus(await newProfile(), 'live');
    await api.updateRefreshStatus(live.id, 'live', inProgress);
    await age(live.id, 60);
    await api.heartbeatRefresh(live.id, 'live');

    // Claimed an hour ago, never heartbeaten: the claim time stands in.
    const unbeaten = await api.newProfileRefreshStatus(await newProfile(), 'u');
    await db.owner`update refresh_status set heartbeat_at = null,
      claimed_at = ${minutesAgo(60).toISOString()}::timestamp where id = ${unbeaten.id}`;

    // Queued 8 hours ago, but the live run above shows the worker is busy.
    const queued = await api.enqueueRefresh(await newProfile(), 'auto');
    await age(queued.id, 480);

    // From before the queue (no claim): its last write stands in for the heartbeat.
    const legacy = await api.enqueueRefresh(await newProfile(), 'auto');
    await db.owner`update refresh_status set status = 'IN_PROGRESS' where id = ${legacy.id}`;
    await age(legacy.id, 60);

    const done = await api.newProfileRefreshStatus(await newProfile(), 'done');
    await api.endSuccess(done.id, 'done');
    await age(done.id, 60);

    await expect(api.failStaleRefreshes(minutesAgo(30), minutesAgo(360))).resolves.toBe(3);

    const status = async (id: number) => (await api.getRefreshStatus(id))?.status;
    for (const row of [dead, unbeaten, legacy]) {
      expect(await status(row.id)).toBe('FAILED');
    }
    // A dead run says its process stopped.
    expect((await api.getRefreshStatus(dead.id))?.description).toMatch(/process running it/);
    expect(await status(live.id)).toBe('IN_PROGRESS');
    expect(await status(queued.id)).toBe('PENDING');
    expect(await status(done.id)).toBe('COMPLETED');

    // A reaped run can no longer write its row, and the profile is free again.
    await expect(api.heartbeatRefresh(dead.id, 'dead')).resolves.toBe(false);
    await expect(api.updateRefreshStatus(dead.id, 'dead', inProgress)).resolves.toBe(false);
    await expect(api.endSuccess(dead.id, 'dead')).resolves.toBe(false);
    expect(await status(dead.id)).toBe('FAILED');
    await expect(api.enqueueRefresh(dead.profileId, 'auto')).resolves.toMatchObject({
      status: 'PENDING',
    });
  }, 30_000);

  it('gives a new profile the search filters every profile used before #316', async () => {
    const profileId = await newProfile();
    const [row] = await db.owner<
      {
        experience_levels: string[];
        job_types: string[];
        workplace_types: string[];
        verified_only: boolean;
      }[]
    >`select experience_levels, job_types, workplace_types, verified_only
      from profiles where id = ${profileId}`;
    expect(row).toEqual({
      experience_levels: ['4'],
      job_types: [],
      workplace_types: ['1', '2', '3'],
      verified_only: false,
    });
  });

  it('finds the last completed search, ignoring failed, active and rescore runs', async () => {
    const profileId = await newProfile();
    const otherProfileId = await newProfile();
    const inProgress = { status: 'IN_PROGRESS', step: 'FETCHING_JOBS' } as const;

    /** A run on its own row that searched `windowSeconds` (none for a rescore) and ended so. */
    async function run(
      profile: number,
      end: 'COMPLETED' | 'FAILED' | null,
      windowSeconds: number | null,
      minutesAgo: number,
    ) {
      const row = await api.newProfileRefreshStatus(profile, 'w');
      await api.updateRefreshStatus(row.id, 'w', {
        ...inProgress,
        searchWindowSeconds: windowSeconds,
      });
      if (end === 'COMPLETED') await api.endSuccess(row.id, 'w');
      if (end === 'FAILED') await api.endFailure(row.id, 'w');
      await age(row.id, minutesAgo);
      await db.owner`update refresh_status set claimed_at = created_at where id = ${row.id}`;
      return row;
    }

    /** The search started about `minutesAgo` minutes ago. */
    function expectStartedAbout(startedAt: Date | undefined, minutesAgo: number) {
      const expected = Date.now() - minutesAgo * 60_000;
      expect(Math.abs((startedAt?.getTime() ?? 0) - expected)).toBeLessThan(60_000);
    }

    // No prior run.
    await expect(api.getLastCompletedSearch(profileId)).resolves.toBeNull();

    // A completed search, and another profile's own (older) one.
    await run(profileId, 'COMPLETED', 86_400, 3 * 24 * 60);
    await run(otherProfileId, 'COMPLETED', 7_200, 4 * 24 * 60);
    const completed = await api.getLastCompletedSearch(profileId);
    expect(completed?.windowSeconds).toBe(86_400);
    expectStartedAbout(completed?.startedAt, 3 * 24 * 60);

    // A failed search after it, then a completed rescore (no window): neither moves it.
    await run(profileId, 'FAILED', 3600, 24 * 60);
    await run(profileId, 'COMPLETED', null, 12 * 60);
    expect(await api.getLastCompletedSearch(profileId)).toEqual(completed);

    // A newer completed search does; each profile keeps its own latest.
    await run(profileId, 'COMPLETED', 266_400, 6 * 60);
    const newer = await api.getLastCompletedSearch(profileId);
    expect(newer?.windowSeconds).toBe(266_400);
    expectStartedAbout(newer?.startedAt, 6 * 60);
    const other = await api.getLastCompletedSearch(otherProfileId);
    expect(other?.windowSeconds).toBe(7_200);
    expectStartedAbout(other?.startedAt, 4 * 24 * 60);

    // A search still running does not.
    await run(profileId, null, 3600, 0);
    expect(await api.getLastCompletedSearch(profileId)).toEqual(newer);
  }, 30_000);

  it('dates the last search from when it was claimed, not queued', async () => {
    const profileId = await newProfile();
    const queued = await api.enqueueRefresh(profileId, 'auto');
    await age(queued.id, 3 * 60);
    // Waited three hours in the queue, then a worker started it an hour ago.
    const claimedAt = new Date(Date.now() - 60 * 60_000);
    await db.owner`
      update refresh_status
      set claimed_by = 'w', claimed_at = ${claimedAt.toISOString()}::timestamp,
          status = 'COMPLETED', search_window_seconds = 86400
      where id = ${queued.id}`;
    const last = await api.getLastCompletedSearch(profileId);
    expect(Math.abs((last?.startedAt.getTime() ?? 0) - claimedAt.getTime())).toBeLessThan(1000);

    // A row with no claim recorded falls back to when it was created.
    await db.owner`update refresh_status set claimed_at = null where id = ${queued.id}`;
    const legacy = await api.getLastCompletedSearch(profileId);
    expect(
      Math.abs((legacy?.startedAt.getTime() ?? 0) - (Date.now() - 3 * 60 * 60_000)),
    ).toBeLessThan(60_000);
  }, 30_000);

  it('reads the latest run per profile, newest first, with its kind', async () => {
    const profileId = await newProfile();
    const otherProfileId = await newProfile();
    expect(await api.getLatestRefreshForProfile(profileId)).toBeNull();

    const refresh = await api.enqueueRefresh(profileId, 'auto');
    expect(await api.getLatestRefreshForProfile(profileId)).toMatchObject({
      id: refresh.id,
      kind: 'REFRESH',
      status: 'PENDING',
    });
    await finish(refresh.id);

    const rescore = await api.newProfileRefreshStatus(profileId, 'api-1', 'RESCORE');
    const other = await api.enqueueRefresh(otherProfileId, 'auto');
    expect(await api.getLatestRefreshForProfile(profileId)).toMatchObject({
      id: rescore.id,
      kind: 'RESCORE',
    });
    expect((await api.getLatestRefreshForProfile(otherProfileId))?.id).toBe(other.id);

    await finish(rescore.id);
    await finish(other.id);
    await db.owner`update refresh_status set status = 'FAILED' where id = ${rescore.id}`;
    expect(await api.getLatestRefreshForProfile(profileId)).toMatchObject({
      id: rescore.id,
      status: 'FAILED',
    });
  }, 30_000);
});
