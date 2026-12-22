import Fastify, { FastifyInstance } from 'fastify';
import { registerContactRoute, ContactLimits } from '../../routes/contactRateLimit';
import { validateContactBody } from '../../routes/handlers/contactHandlers';

const valid = { name: 'a', email: 'a@b.co', message: 'hi' };

describe('validateContactBody', () => {
  it('rejects a body that is not an object', () => {
    for (const body of [null, undefined, 'x', 5, []]) {
      expect(validateContactBody(body)).toHaveProperty('error');
    }
  });

  it('returns the sanitized submission when valid', () => {
    expect(validateContactBody({ ...valid, name: '  Sam ' })).toEqual({
      name: 'Sam',
      email: 'a@b.co',
      company: '',
      message: 'hi',
    });
    expect(validateContactBody({ name: 'a' })).toEqual({ error: 'Email is required' });
  });
});

describe('POST /contact rate limit', () => {
  let app: FastifyInstance;
  let nowMs: number;
  let failWith: number | null;

  async function build(limits: Partial<ContactLimits>) {
    app = Fastify({ logger: false });
    await registerContactRoute(
      app,
      async (req, reply) => {
        if (failWith) return reply.code(failWith).send({ error: 'fail' });
        const v = validateContactBody(req.body);
        if ('error' in v) return reply.code(400).send(v);
        return { success: true };
      },
      { ...limits, now: () => nowMs },
    );
    app.get('/other', async () => ({ ok: true }));
    await app.ready();
  }

  beforeEach(() => {
    nowMs = Date.parse('2026-12-01T12:00:00Z');
    failWith = null;
  });

  afterEach(async () => {
    await app.close();
  });

  const send = (client: string, payload: unknown = valid) =>
    app.inject({
      method: 'POST',
      url: '/contact',
      headers: { 'x-forwarded-for': client },
      payload: payload as object,
    });

  it('answers 429 per client once the per-minute budget is spent', async () => {
    await build({ perMinute: 2, clientDaily: 50, globalDaily: 50 });
    expect((await send('1.1.1.1')).statusCode).toBe(200);
    expect((await send('1.1.1.1')).statusCode).toBe(200);
    const limited = await send('1.1.1.1');
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
    expect(limited.json()).toMatchObject({ error: expect.stringContaining('too quickly') });

    // Another client is unaffected; a forged first entry does not reset the budget.
    expect((await send('2.2.2.2')).statusCode).toBe(200);
    expect((await send('9.9.9.9, 1.1.1.1')).statusCode).toBe(429);
    expect((await app.inject({ method: 'GET', url: '/other' })).statusCode).toBe(200);
  });

  it('caps each client per day', async () => {
    await build({ perMinute: 100, clientDaily: 2, globalDaily: 50 });
    expect((await send('1.1.1.1')).statusCode).toBe(200);
    expect((await send('1.1.1.1')).statusCode).toBe(200);
    const capped = await send('1.1.1.1');
    expect(capped.statusCode).toBe(429);
    expect(capped.json()).toMatchObject({ error: expect.stringContaining('daily limit') });
    expect(capped.headers['retry-after']).toBe(String(12 * 3600));
    expect((await send('2.2.2.2')).statusCode).toBe(200);
  });

  it('caps all clients together per day', async () => {
    await build({ perMinute: 100, clientDaily: 50, globalDaily: 2 });
    expect((await send('1.1.1.1')).statusCode).toBe(200);
    expect((await send('2.2.2.2')).statusCode).toBe(200);
    expect((await send('3.3.3.3')).statusCode).toBe(429);
  });

  it('does not count invalid bodies against the daily cap', async () => {
    await build({ perMinute: 100, clientDaily: 1, globalDaily: 1 });
    for (let i = 0; i < 5; i++) expect((await send('1.1.1.1', {})).statusCode).toBe(400);
    expect((await send('1.1.1.1', {})).statusCode).toBe(400);
    expect((await send('1.1.1.1')).statusCode).toBe(200);
  });

  it('gives the unit back when the request ends in a 5xx', async () => {
    await build({ perMinute: 100, clientDaily: 1, globalDaily: 1 });
    failWith = 503;
    expect((await send('1.1.1.1')).statusCode).toBe(503);
    failWith = 500;
    expect((await send('1.1.1.1')).statusCode).toBe(500);
    failWith = null;
    expect((await send('1.1.1.1')).statusCode).toBe(200);
    expect((await send('1.1.1.1')).statusCode).toBe(429);
  });

  it('resets the daily caps at 00:00 UTC', async () => {
    await build({ perMinute: 100, clientDaily: 1, globalDaily: 1 });
    expect((await send('1.1.1.1')).statusCode).toBe(200);
    expect((await send('1.1.1.1')).statusCode).toBe(429);
    nowMs = Date.parse('2026-12-02T00:00:01Z');
    expect((await send('1.1.1.1')).statusCode).toBe(200);
  });
});
