import pino from 'pino';
import { loggerOptions } from '../../util/logError';
import type { RefreshStatus } from '../../db/schema/jobHunt';
import {
  ABANDONED_ON_SHUTDOWN,
  createRefreshWorker,
  runWorkerLoop,
  type RefreshWorker,
  type RefreshWorkerDeps,
} from '../../services/jobHunt/refreshWorker';

const MINUTE = 60_000;

function row(id: number): RefreshStatus {
  return {
    id,
    profileId: id,
    status: 'PENDING',
    step: 'PENDING',
    description: '',
    createdAt: new Date(),
    updatedAt: new Date(),
    claimedBy: 'worker',
    claimedAt: new Date(),
    heartbeatAt: new Date(),
    requestedDatePosted: 'auto',
    searchWindowSeconds: null,
    kind: 'REFRESH',
  };
}

function setup(queued: RefreshStatus[], overrides: Partial<RefreshWorkerDeps> = {}) {
  let clock = 0;
  const pending = [...queued];
  const claimNext = jest.fn(async () => pending.shift() ?? null);
  const release = jest.fn(async (refresh: RefreshStatus) => {
    pending.unshift(refresh);
    return true;
  });
  const runQueued = jest.fn(async (_refresh: RefreshStatus) => undefined);
  const schedulerTick = jest.fn(async () => null);
  const logger = { info: jest.fn(), error: jest.fn() };
  const failRun = jest.fn(async (_refresh: RefreshStatus, _reason: string) => true);
  const worker = createRefreshWorker({
    queue: { claimNext, release },
    runner: { runQueued },
    scheduler: { tick: schedulerTick },
    failRun,
    scheduleEveryMs: 5 * MINUTE,
    logger,
    now: () => clock,
    ...overrides,
  });
  const advance = (ms: number): void => {
    clock += ms;
  };
  return {
    worker,
    claimNext,
    release,
    pending,
    runQueued,
    schedulerTick,
    logger,
    advance,
    failRun,
  };
}

/** A run that lasts until `finish` is called. */
function hold(runQueued: jest.Mock): { finish: () => void } {
  const control = { finish: (): void => undefined };
  runQueued.mockImplementationOnce(
    () =>
      new Promise<undefined>((resolve) => {
        control.finish = () => resolve(undefined);
      }),
  );
  return control;
}

const tickSoon = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10));

function capturingLogger(): { logger: pino.Logger; lines: () => string } {
  const chunks: string[] = [];
  const stream = { write: (chunk: string) => void chunks.push(chunk) };
  return { logger: pino(loggerOptions, stream), lines: () => chunks.join('') };
}

describe('createRefreshWorker error logs', () => {
  const SECRET = 'hunter2-s3cret';
  const failure = (): Error =>
    Object.assign(new Error(`Failed query: select 1\nparams: ${SECRET}`), {
      cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:54322'), {
        code: 'ECONNREFUSED',
      }),
    });

  it('logs a failed claim without bound params and with the cause chain', async () => {
    const { logger, lines } = capturingLogger();
    const { worker } = setup([], {
      logger,
      queue: {
        claimNext: jest.fn(async () => {
          throw failure();
        }),
        release: jest.fn(async () => true),
      },
    });
    await worker.tick();
    const text = lines();
    expect(text).not.toContain(SECRET);
    expect(text).toContain('ECONNREFUSED');
  });

  it('logs a crashed run without bound params and with the cause chain', async () => {
    const { logger, lines } = capturingLogger();
    const { worker } = setup([row(1)], {
      logger,
      runner: {
        runQueued: jest.fn(async () => {
          throw failure();
        }),
      },
    });
    await worker.tick();
    const text = lines();
    expect(text).not.toContain(SECRET);
    expect(text).toContain('ECONNREFUSED');
  });
});

describe('createRefreshWorker', () => {
  it('claims the next queued refresh and runs that row', async () => {
    const { worker, runQueued } = setup([row(7), row(8)]);

    await expect(worker.tick()).resolves.toBe(7);
    expect(runQueued).toHaveBeenCalledTimes(1);
    expect(runQueued).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }));
    await expect(worker.tick()).resolves.toBe(8);
    await expect(worker.tick()).resolves.toBeNull();
    expect(runQueued).toHaveBeenCalledTimes(2);
  });

  it('runs one refresh at a time: a tick ends only once its run has ended', async () => {
    const { worker, claimNext, runQueued } = setup([row(1), row(2)]);
    const run = hold(runQueued);

    let ended = false;
    const tick = worker.tick().then(() => {
      ended = true;
    });
    await tickSoon();
    expect(ended).toBe(false);
    expect(claimNext).toHaveBeenCalledTimes(1);

    run.finish();
    await tick;
    expect(ended).toBe(true);
  });

  it('claims nothing once stopping, and abandon fails only the run in progress', async () => {
    const { worker, claimNext, runQueued, failRun } = setup([row(1)]);
    const stopped = new AbortController();
    stopped.abort();
    await expect(worker.tick(stopped.signal)).resolves.toBeNull();
    expect(claimNext).not.toHaveBeenCalled();

    await worker.abandon('stopping');
    expect(failRun).not.toHaveBeenCalled();

    const run = hold(runQueued);
    const tick = worker.tick();
    await tickSoon();
    await worker.abandon('stopping');
    expect(failRun).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), 'stopping');
    run.finish();
    await tick;
  });

  it('releases, not runs, a refresh claimed after stopping began (#390)', async () => {
    const { worker, claimNext, release, pending, runQueued, logger } = setup([row(4)]);
    let claimed = (): void => undefined;
    claimNext.mockImplementationOnce(
      () =>
        new Promise<RefreshStatus | null>((resolve) => {
          claimed = () => resolve(pending.shift() ?? null);
        }),
    );
    const stopping = new AbortController();
    const tick = worker.tick(stopping.signal);
    await tickSoon();
    expect(claimNext).toHaveBeenCalledTimes(1);

    stopping.abort();
    claimed();
    await expect(tick).resolves.toBeNull();
    expect(runQueued).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledWith(expect.objectContaining({ id: 4 }));
    expect(pending.map((queued) => queued.id)).toEqual([4]);

    // The next worker picks it up.
    await expect(worker.tick()).resolves.toBe(4);
    expect(runQueued).toHaveBeenCalledWith(expect.objectContaining({ id: 4 }));
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('fails a claim it could not release, and logs a failure of either', async () => {
    const { worker, claimNext, release, runQueued, failRun, logger } = setup([]);
    let stopping = new AbortController();
    claimNext.mockImplementation(async () => {
      stopping.abort();
      return row(5);
    });
    release.mockRejectedValue(new Error('db blip'));

    await expect(worker.tick(stopping.signal)).resolves.toBeNull();
    expect(runQueued).not.toHaveBeenCalled();
    expect(failRun).toHaveBeenCalledWith(expect.objectContaining({ id: 5 }), ABANDONED_ON_SHUTDOWN);
    expect(logger.error.mock.calls.map(([, msg]) => msg)).toEqual([
      'Could not release a claimed refresh',
    ]);

    failRun.mockRejectedValueOnce(new Error('db still down'));
    stopping = new AbortController();
    await expect(worker.tick(stopping.signal)).resolves.toBeNull();
    expect(runQueued).not.toHaveBeenCalled();
    expect(logger.error.mock.calls.map(([, msg]) => msg)).toEqual([
      'Could not release a claimed refresh',
      'Could not release a claimed refresh',
      'Could not fail a refresh claimed during shutdown',
    ]);
  });

  it('does not run a claim it no longer holds, and says nothing was released', async () => {
    const { worker, claimNext, release, runQueued, failRun, logger } = setup([]);
    const stopping = new AbortController();
    claimNext.mockImplementationOnce(async () => {
      stopping.abort();
      return row(6);
    });
    release.mockResolvedValueOnce(false);

    await expect(worker.tick(stopping.signal)).resolves.toBeNull();
    expect(runQueued).not.toHaveBeenCalled();
    expect(failRun).not.toHaveBeenCalled();
    expect(logger.info.mock.calls.map(([, msg]) => msg)).toEqual([
      'A refresh claimed during shutdown was no longer ours; nothing released',
    ]);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('asks the scheduler first, then at most every scheduleEveryMs', async () => {
    const { worker, schedulerTick, claimNext, advance } = setup([]);

    await worker.tick();
    expect(schedulerTick).toHaveBeenCalledTimes(1);
    expect(schedulerTick.mock.invocationCallOrder[0]).toBeLessThan(
      claimNext.mock.invocationCallOrder[0] ?? 0,
    );

    advance(MINUTE);
    await worker.tick();
    expect(schedulerTick).toHaveBeenCalledTimes(1);

    advance(4 * MINUTE);
    await worker.tick();
    expect(schedulerTick).toHaveBeenCalledTimes(2);
  });

  it('logs a failing scheduler, claim or run and keeps going', async () => {
    const { worker, logger, runQueued, schedulerTick, claimNext } = setup([row(3)]);
    schedulerTick.mockRejectedValueOnce(new Error('db blip'));
    runQueued.mockRejectedValueOnce(new Error('crashed'));

    await expect(worker.tick()).resolves.toBe(3);

    claimNext.mockRejectedValueOnce(new Error('connection reset'));
    await expect(worker.tick()).resolves.toBeNull();
    expect(logger.error.mock.calls.map(([, msg]) => msg)).toEqual([
      'Scheduled refresh tick failed',
      'Queued refresh crashed',
      'Could not claim a queued refresh',
    ]);
  });
});

describe('runWorkerLoop', () => {
  function loop(worker: RefreshWorker, graceMs = 1_000) {
    const shutdown = new AbortController();
    const logger = { info: jest.fn(), error: jest.fn() };
    const done = runWorkerLoop({ worker, pollMs: 1, signal: shutdown.signal, graceMs, logger });
    return { shutdown, logger, done };
  }

  it('keeps ticking after a tick throws, and starts none once stopped', async () => {
    let ticks = 0;
    const worker: RefreshWorker = {
      tick: jest.fn(async () => {
        ticks += 1;
        if (ticks === 1) throw new Error('unexpected');
        return null;
      }),
      abandon: jest.fn(async () => undefined),
    };
    const { shutdown, logger, done } = loop(worker);

    await tickSoon();
    expect(ticks).toBeGreaterThan(1);
    expect(logger.error).toHaveBeenCalledWith(expect.anything(), 'Worker tick failed');

    shutdown.abort();
    await done;
    const atStop = ticks;
    await tickSoon();
    expect(ticks).toBe(atStop);
    expect(worker.abandon).not.toHaveBeenCalled();
  });

  it('releases a refresh claimed as shutdown lands, within grace, without abandoning it', async () => {
    const { worker, claimNext, release, pending, runQueued, failRun } = setup([row(9)]);
    let claimed = (): void => undefined;
    claimNext.mockImplementationOnce(
      () =>
        new Promise<RefreshStatus | null>((resolve) => {
          claimed = () => resolve(pending.shift() ?? null);
        }),
    );
    const { shutdown, done } = loop(worker);
    await tickSoon();
    expect(claimNext).toHaveBeenCalledTimes(1);

    shutdown.abort();
    claimed();
    await done;
    expect(release).toHaveBeenCalledWith(expect.objectContaining({ id: 9 }));
    expect(pending.map((queued) => queued.id)).toEqual([9]);
    expect(runQueued).not.toHaveBeenCalled();
    expect(failRun).not.toHaveBeenCalled();
  });

  it('lets the run in progress finish within the grace period', async () => {
    const { worker, runQueued, failRun } = setup([row(1)]);
    const run = hold(runQueued);
    const { shutdown, done } = loop(worker);
    await tickSoon();

    shutdown.abort();
    run.finish();
    await done;
    expect(failRun).not.toHaveBeenCalled();
  });

  it('fails the run in progress under its claim when the grace period runs out', async () => {
    const { worker, runQueued, failRun } = setup([row(1), row(2)]);
    hold(runQueued);
    const { shutdown, done } = loop(worker, 5);
    await tickSoon();

    shutdown.abort();
    await done;
    expect(failRun).toHaveBeenCalledTimes(1);
    expect(failRun).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1, claimedBy: 'worker' }),
      ABANDONED_ON_SHUTDOWN,
    );
    // Row 2 is never claimed: it stays queued for the next worker.
    expect(runQueued).toHaveBeenCalledTimes(1);
  });
});
