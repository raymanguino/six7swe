import Fastify, { FastifyInstance, RouteHandlerMethod } from 'fastify';
import { FitcheckDailyBudget, registerFitcheckRoute } from '../../routes/fitcheckRateLimit';
import { markFitcheckRefundable } from '../../routes/fitcheckValidation';
import { INPUT_LIMITS } from '../../constants';

describe('FitcheckDailyBudget', () => {
  it('caps per client and overall, and resets at 00:00 UTC', () => {
    let now = Date.UTC(2026, 11, 7, 23, 0);
    const budget = new FitcheckDailyBudget(2, 3, () => now);
    expect(budget.tryConsume('a')).not.toBeNull();
    expect(budget.tryConsume('a')).not.toBeNull();
    expect(budget.tryConsume('a')).toBeNull();
    expect(budget.tryConsume('b')).not.toBeNull();
    expect(budget.tryConsume('c')).toBeNull(); // global cap of 3 spent

    now = Date.UTC(2026, 11, 8, 0, 1);
    expect(budget.tryConsume('a')).not.toBeNull();
  });

  it('gives a unit back on refund, never below zero', () => {
    const budget = new FitcheckDailyBudget(1, 1);
    const day = budget.tryConsume('a');
    expect(day).not.toBeNull();
    expect(budget.tryConsume('a')).toBeNull();
    budget.refund('a', day as string);
    budget.refund('a', day as string);
    expect(budget.tryConsume('a')).not.toBeNull();
    expect(budget.tryConsume('b')).toBeNull();
  });

  it('ignores a refund for a unit spent on an earlier UTC day', () => {
    let now = Date.UTC(2026, 11, 7, 23, 59);
    const budget = new FitcheckDailyBudget(1, 2, () => now);
    const yesterday = budget.tryConsume('a') as string;
    now = Date.UTC(2026, 11, 8, 0, 1);
    expect(budget.tryConsume('a')).not.toBeNull(); // today's unit
    budget.refund('a', yesterday); // must not give today's unit back
    expect(budget.tryConsume('a')).toBeNull();
  });
});

describe('POST /fitcheck limits', () => {
  let app: FastifyInstance;
  let calls: number;

  const ok: RouteHandlerMethod = async (req) => ({
    ok: true,
    public: req.routeOptions.config.public,
  });

  const build = async (
    options: Parameters<typeof registerFitcheckRoute>[2],
    handler: RouteHandlerMethod = ok,
  ) => {
    calls = 0;
    app = Fastify({ logger: false });
    await registerFitcheckRoute(
      app,
      async (req, reply) => {
        calls += 1;
        return handler.call(app, req, reply);
      },
      options,
    );
    app.get('/other', async () => ({ ok: true }));
    await app.ready();
  };

  afterEach(async () => {
    await app.close();
  });

  const post = (client: string, payload: unknown = { jobDescription: 'x' }) =>
    app.inject({
      method: 'POST',
      url: '/fitcheck',
      headers: { 'x-forwarded-for': client },
      payload: payload as object,
    });

  it('answers 429 once a client spends its per-minute budget, per client', async () => {
    await build({ perMinute: 2 });
    for (let i = 0; i < 2; i++) expect((await post('1.1.1.1')).statusCode).toBe(200);
    const limited = await post('1.1.1.1');
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
    expect(limited.json()).toMatchObject({
      statusCode: 429,
      error: expect.stringContaining('too quickly'),
    });
    expect((await post('2.2.2.2')).statusCode).toBe(200);
    expect((await post('9.9.9.9, 1.1.1.1')).statusCode).toBe(429);
  });

  it('answers 429 with a daily message past the per-client and global caps', async () => {
    const now = Date.UTC(2026, 11, 7, 23, 0);
    await build({ perMinute: 100, clientDaily: 2, globalDaily: 3, now: () => now });
    expect((await post('1.1.1.1')).statusCode).toBe(200);
    expect((await post('1.1.1.1')).statusCode).toBe(200);
    const perClient = await post('1.1.1.1');
    expect(perClient.statusCode).toBe(429);
    expect(perClient.headers['retry-after']).toBe('3600');
    expect(perClient.json()).toEqual({
      statusCode: 429,
      error: expect.stringContaining('daily limit'),
    });
    expect((await post('2.2.2.2')).statusCode).toBe(200);
    expect((await post('3.3.3.3')).statusCode).toBe(429);
  });

  it('does not spend the daily budget on invalid bodies', async () => {
    await build({ perMinute: 100, clientDaily: 1, globalDaily: 1 });
    const bodies = [
      {},
      { jobDescription: '   ' },
      { jobDescription: 5 },
      { jobDescription: 'x'.repeat(INPUT_LIMITS.jobDescription + 1) },
    ];
    for (const body of bodies) {
      await post('1.1.1.1', body);
      await post('1.1.1.1', body);
    }
    expect(calls).toBe(8); // reached the handler (which answers 400), not the cap
    expect((await post('1.1.1.1')).statusCode).toBe(200);
    expect((await post('1.1.1.1')).statusCode).toBe(429);
  });

  it('gives the daily unit back only when the handler marks a pre-model failure', async () => {
    await build({ perMinute: 100, clientDaily: 1, globalDaily: 1 }, async (req, reply) => {
      markFitcheckRefundable(req);
      return reply.code(503).send({ error: 'down' });
    });
    for (let i = 0; i < 3; i++) expect((await post('1.1.1.1')).statusCode).toBe(503);
    expect(calls).toBe(3);
  });

  it.each([502, 500])('keeps the unit spent on an unmarked %i', async (status) => {
    await build({ perMinute: 100, clientDaily: 1, globalDaily: 1 }, async (_req, reply) =>
      reply.code(status).send({ error: 'failed after the model call' }),
    );
    expect((await post('1.1.1.1')).statusCode).toBe(status);
    expect((await post('1.1.1.1')).statusCode).toBe(429);
    expect(calls).toBe(1);
  });

  it('does not refund across a UTC rollover', async () => {
    let now = Date.UTC(2026, 11, 7, 23, 59);
    await build(
      { perMinute: 100, clientDaily: 1, globalDaily: 2, now: () => now },
      async (req, reply) => {
        if (calls === 1) {
          now = Date.UTC(2026, 11, 8, 0, 1); // the day rolls while the first request runs
          markFitcheckRefundable(req);
          return reply.code(503).send({ error: 'down' });
        }
        return { ok: true };
      },
    );
    expect((await post('1.1.1.1')).statusCode).toBe(503); // spent on the 7th, refund is stale
    expect((await post('1.1.1.1')).statusCode).toBe(200); // spends the 8th's unit
    // The stale refund did not hand it back a second time.
    expect((await post('1.1.1.1')).statusCode).toBe(429);
  });

  it('does not spend the daily budget on a request the per-minute limiter rejects', async () => {
    await build({ perMinute: 1, clientDaily: 2, globalDaily: 2 });
    expect((await post('1.1.1.1')).statusCode).toBe(200);
    for (let i = 0; i < 3; i++) expect((await post('1.1.1.1')).statusCode).toBe(429);
    // One unit of 2 is spent: another client still gets the last global unit.
    expect((await post('2.2.2.2')).statusCode).toBe(200);
    expect(calls).toBe(2);
  });

  it('keeps the route public and leaves other routes alone', async () => {
    await build({ perMinute: 1 });
    expect((await post('4.4.4.4')).json()).toEqual({ ok: true, public: true });
    for (let i = 0; i < 3; i++) {
      expect((await app.inject({ method: 'GET', url: '/other' })).statusCode).toBe(200);
    }
  });
});
