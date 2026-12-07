import Fastify, { FastifyInstance } from 'fastify';
import {
  FITCHECK_LIMITS,
  FitcheckDailyBudget,
  registerFitcheckRoute,
} from '../../routes/fitcheckRateLimit';

describe('FitcheckDailyBudget', () => {
  it('caps per client and overall, and resets at 00:00 UTC', () => {
    let now = Date.UTC(2026, 11, 7, 23, 0);
    const budget = new FitcheckDailyBudget(2, 3, () => now);
    expect(budget.tryConsume('a')).toBe(true);
    expect(budget.tryConsume('a')).toBe(true);
    expect(budget.tryConsume('a')).toBe(false);
    expect(budget.tryConsume('b')).toBe(true);
    expect(budget.tryConsume('c')).toBe(false); // global cap of 3 spent

    now = Date.UTC(2026, 11, 8, 0, 1);
    expect(budget.tryConsume('a')).toBe(true);
  });
});

describe('POST /fitcheck limits', () => {
  let app: FastifyInstance;

  const build = async (options: Parameters<typeof registerFitcheckRoute>[2]) => {
    app = Fastify({ logger: false });
    await registerFitcheckRoute(
      app,
      async (req) => ({ ok: true, public: req.routeOptions.config.public }),
      options,
    );
    app.get('/other', async () => ({ ok: true }));
    await app.ready();
  };

  afterEach(async () => {
    await app.close();
  });

  const post = (client: string) =>
    app.inject({
      method: 'POST',
      url: '/fitcheck',
      headers: { 'x-forwarded-for': client },
      payload: { jobDescription: 'x' },
    });

  it('answers 429 once a client spends its per-minute budget, per client', async () => {
    await build({ perMinute: 2 });
    for (let i = 0; i < 2; i++) expect((await post('1.1.1.1')).statusCode).toBe(200);
    const limited = await post('1.1.1.1');
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
    expect(limited.json()).toMatchObject({ error: expect.stringContaining('too quickly') });
    expect((await post('2.2.2.2')).statusCode).toBe(200);
    expect((await post('9.9.9.9, 1.1.1.1')).statusCode).toBe(429);
  });

  it('answers 429 with a daily message past the per-client and global caps', async () => {
    await build({ perMinute: 100, clientDaily: 2, globalDaily: 3 });
    expect((await post('1.1.1.1')).statusCode).toBe(200);
    expect((await post('1.1.1.1')).statusCode).toBe(200);
    const perClient = await post('1.1.1.1');
    expect(perClient.statusCode).toBe(429);
    expect(perClient.json()).toMatchObject({ error: expect.stringContaining('daily limit') });
    expect((await post('2.2.2.2')).statusCode).toBe(200);
    expect((await post('3.3.3.3')).statusCode).toBe(429);
  });

  it('keeps the route public and leaves other routes alone', async () => {
    await build({ perMinute: 1 });
    expect(FITCHECK_LIMITS.perMinute).toBeGreaterThan(0);
    expect((await post('4.4.4.4')).json()).toEqual({ ok: true, public: true });
    for (let i = 0; i < 3; i++) {
      expect((await app.inject({ method: 'GET', url: '/other' })).statusCode).toBe(200);
    }
  });
});
