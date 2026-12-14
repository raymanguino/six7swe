import http from 'node:http';
import type { AddressInfo } from 'node:net';
import Fastify, { FastifyInstance } from 'fastify';
import { registerFitcheckRoute } from '../../routes/fitcheckRateLimit';
import { fitcheckHandler } from '../../routes/handlers/fitcheckHandlers';
import { MAX_RETRIEVE_QUERY_CHARS } from '@six7swe/knowledge-types';

let release: () => void = () => undefined;
let held = false;

jest.mock('../../data/chatContext', () => ({
  getFitcheckContext: jest.fn(
    async (opts: { onStage: (stage: string) => void }): Promise<unknown> => {
      opts.onStage('retrieving');
      // Only the first request is held; later ones go straight through.
      if (!held) {
        held = true;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return { mode: 'background', context: 'ctx' };
    },
  ),
}));
jest.mock('../../services/ai', () => ({
  fitCheckWithContext: jest.fn(async () => {
    throw new Error('the assessment must not run after an abort');
  }),
}));

describe('POST /fitcheck abort after retrieval, before the assessment', () => {
  let app: FastifyInstance;
  let port: number;

  beforeEach(async () => {
    held = false;
    app = Fastify({ logger: false });
    // Global cap 1: the aborted request's unit is the only one.
    await registerFitcheckRoute(app, fitcheckHandler, {
      clientDaily: 5,
      globalDaily: 1,
      perMinute: 100,
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    port = (app.server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    release();
    await app.close();
  });

  const pause = () => new Promise((resolve) => setTimeout(resolve, 100));

  /** Posts, aborts on the first streamed chunk, then lets retrieval finish. */
  const abortedPost = (jobDescription: string): Promise<void> =>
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
          res.once('data', () => {
            req.destroy();
            resolve();
          });
        },
      );
      req.on('error', () => undefined);
      req.end(JSON.stringify({ jobDescription }));
    });

  const secondStatus = async (): Promise<number> => {
    const res = await app.inject({
      method: 'POST',
      url: '/fitcheck',
      payload: { jobDescription: 'x' },
    });
    return res.statusCode;
  };

  it('refunds the daily-cap unit for a short posting (no model call yet)', async () => {
    await abortedPost('short posting');
    await pause();
    release();
    await pause();
    expect(await secondStatus()).toBe(200);
  });

  it('keeps the unit spent for a long posting (extraction already ran)', async () => {
    await abortedPost('x'.repeat(MAX_RETRIEVE_QUERY_CHARS + 1));
    await pause();
    release();
    await pause();
    expect(await secondStatus()).toBe(429);
  });
});
