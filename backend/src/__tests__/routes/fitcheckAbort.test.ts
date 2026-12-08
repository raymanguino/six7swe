import http from 'node:http';
import { PassThrough } from 'node:stream';
import type { AddressInfo } from 'node:net';
import Fastify, { FastifyInstance, RouteHandlerMethod } from 'fastify';
import { registerFitcheckRoute } from '../../routes/fitcheckRateLimit';
import { markFitcheckRefundable } from '../../routes/fitcheckValidation';

describe('POST /fitcheck refund when the client aborts mid-stream', () => {
  let app: FastifyInstance;
  let port: number;
  let release: () => void = () => undefined;

  /** Streams one chunk, marks the request per `mode`, then holds the stream until `release`. */
  const handler: RouteHandlerMethod = async (req, reply) => {
    const { mode } = req.body as { mode: 'before' | 'after' | 'none' };
    const stream = new PassThrough();
    stream.on('error', () => undefined);
    stream.write('{"type":"stage","stage":"retrieving"}\n');
    if (mode === 'before') markFitcheckRefundable(req);
    void new Promise<void>((resolve) => {
      release = resolve;
    }).then(() => {
      if (mode === 'after') markFitcheckRefundable(req);
      stream.end();
    });
    return reply.type('application/x-ndjson').send(stream);
  };

  beforeEach(async () => {
    app = Fastify({ logger: false });
    // Global cap 2: a double refund would let a third request in.
    await registerFitcheckRoute(app, handler, { clientDaily: 5, globalDaily: 2, perMinute: 100 });
    await app.listen({ port: 0, host: '127.0.0.1' });
    port = (app.server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    release();
    await app.close();
  });

  const send = (client: string, mode: string, abort: boolean): Promise<number> =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          port,
          host: '127.0.0.1',
          method: 'POST',
          path: '/fitcheck',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': client },
        },
        (res) => {
          if (abort) {
            res.once('data', () => {
              req.destroy();
              resolve(res.statusCode ?? 0);
            });
          } else {
            res.resume();
            res.on('end', () => resolve(res.statusCode ?? 0));
          }
        },
      );
      req.on('error', (err) => {
        if (!abort) reject(err);
      });
      req.end(JSON.stringify({ jobDescription: 'x', mode }));
    });

  const pause = () => new Promise((resolve) => setTimeout(resolve, 100));

  it.each(['before', 'after'])(
    'refunds once when the request is marked %s the abort',
    async (mode) => {
      // One completed, unrefunded request holds a unit of the global cap.
      const held = send('b', 'none', false);
      await pause();
      release();
      expect(await held).toBe(200);

      expect(await send('a', mode, true)).toBe(200);
      await pause();
      release();
      await pause();

      // The aborted request's unit came back once: exactly one more request fits.
      const next = send('c', 'none', false);
      await pause();
      release();
      expect(await next).toBe(200);
      expect(await send('d', 'none', false)).toBe(429);
    },
  );
});
