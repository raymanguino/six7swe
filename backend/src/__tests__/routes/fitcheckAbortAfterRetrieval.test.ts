import http from 'node:http';
import type { AddressInfo } from 'node:net';
import Fastify, { FastifyInstance } from 'fastify';
import { MAX_RETRIEVE_QUERY_CHARS } from '@six7swe/knowledge-types';
import { registerFitcheckRoute } from '../../routes/fitcheckRateLimit';
import { fitcheckHandler } from '../../routes/handlers/fitcheckHandlers';
import { getFitcheckContext } from '../../data/chatContext';
import { fitCheckWithContext } from '../../services/ai';

type Step = 'retrieval' | 'assess';

interface Hold {
  /** Resolves once a request has reached the step and is waiting there. */
  entered: Promise<void>;
  release: () => void;
  enter: () => void;
  released: Promise<void>;
}

/** One-shot holds: the next call to a step waits; later calls go straight through. */
const holds: Partial<Record<Step, Hold>> = {};

function hold(step: Step): Hold {
  let enter: () => void = () => undefined;
  let release: () => void = () => undefined;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const h: Hold = { entered, release, enter, released };
  holds[step] = h;
  return h;
}

async function takeHold(step: Step): Promise<void> {
  const h = holds[step];
  holds[step] = undefined;
  if (!h) return;
  h.enter();
  await h.released;
}

jest.mock('../../data/chatContext', () => ({
  getFitcheckContext: jest.fn(
    async (opts: { onStage: (stage: string) => void }): Promise<unknown> => {
      opts.onStage('retrieving');
      await takeHold('retrieval');
      return { mode: 'background', context: 'ctx' };
    },
  ),
}));
jest.mock('../../services/ai', () => ({
  fitCheckWithContext: jest.fn(async () => {
    await takeHold('assess');
    return { snarky_preamble: '', verdict: 'ok', recommendation: '' };
  }),
}));

const WAIT_MS = 3000;

/** Polls `check` until it returns a value, or fails after `WAIT_MS`. */
async function waitFor<T>(check: () => Promise<T | undefined> | T | undefined): Promise<T> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting for the condition');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Lets already-queued stream and hook callbacks run. */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('POST /fitcheck refund when the client leaves before the assessment finishes', () => {
  let app: FastifyInstance;
  let port: number;
  let closedSockets: number;

  beforeEach(async () => {
    jest.clearAllMocks();
    holds.retrieval = undefined;
    holds.assess = undefined;
    closedSockets = 0;
    app = Fastify({ logger: false });
    // Global cap 1: the aborted request's unit is the only one.
    await registerFitcheckRoute(app, fitcheckHandler, {
      clientDaily: 5,
      globalDaily: 1,
      perMinute: 100,
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    port = (app.server.address() as AddressInfo).port;
    app.server.on('connection', (socket) => {
      socket.once('close', () => {
        closedSockets += 1;
      });
    });
  });

  afterEach(async () => {
    holds.retrieval?.release();
    holds.assess?.release();
    await app.close();
  });

  /** Posts and resolves with an `abort` once the first streamed chunk has arrived. */
  const start = (jobDescription: string): Promise<{ abort: () => Promise<void> }> =>
    new Promise((resolve) => {
      const req = http.request(
        {
          port,
          host: '127.0.0.1',
          method: 'POST',
          path: '/fitcheck',
          headers: { 'content-type': 'application/json' },
        },
        (res) => {
          res.once('data', () =>
            resolve({
              // Resolves once the server has seen the socket close.
              abort: async () => {
                const before = closedSockets;
                req.destroy();
                await waitFor(() => (closedSockets > before ? true : undefined));
                await flush();
              },
            }),
          );
        },
      );
      req.on('error', () => undefined);
      req.end(JSON.stringify({ jobDescription }));
    });

  const next = async (): Promise<number> =>
    (await app.inject({ method: 'POST', url: '/fitcheck', payload: { jobDescription: 'x' } }))
      .statusCode;

  /** True once the unit is back: polls, because the refund lands as the stream closes. */
  const refunded = async (): Promise<boolean> =>
    (await waitFor(async () => ((await next()) === 200 ? 200 : undefined))) === 200;

  /** Aborts during retrieval, then lets retrieval finish and the handler settle. */
  const abortThenFinishRetrieval = async (jobDescription: string): Promise<void> => {
    const retrieval = hold('retrieval');
    const client = await start(jobDescription);
    await retrieval.entered;
    await client.abort();
    retrieval.release();
    await flush();
    expect(getFitcheckContext).toHaveBeenCalledTimes(1);
  };

  it('refunds the unit for a short posting aborted after retrieval, with no assessment', async () => {
    await abortThenFinishRetrieval('short posting');
    expect(fitCheckWithContext).not.toHaveBeenCalled();
    expect(await refunded()).toBe(true);
  });

  it('refunds a posting of exactly the retrieval query limit', async () => {
    await abortThenFinishRetrieval('x'.repeat(MAX_RETRIEVE_QUERY_CHARS));
    expect(fitCheckWithContext).not.toHaveBeenCalled();
    expect(await refunded()).toBe(true);
  });

  it('keeps the unit spent for a posting one character over the retrieval query limit', async () => {
    // getFitcheckContext is mocked, so no extraction runs here; the handler treats a posting too
    // long for the retrieval query as one that may have paid for the extraction.
    await abortThenFinishRetrieval('x'.repeat(MAX_RETRIEVE_QUERY_CHARS + 1));
    expect(fitCheckWithContext).not.toHaveBeenCalled();
    expect(await next()).toBe(429);
  });

  it('keeps the unit spent when the client leaves during the assessment', async () => {
    const assess = hold('assess');
    const client = await start('short posting');
    await assess.entered;
    expect(fitCheckWithContext).toHaveBeenCalledTimes(1);
    await client.abort();
    assess.release();
    await flush();
    expect(await next()).toBe(429);
  });
});
