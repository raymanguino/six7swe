import Fastify, { FastifyInstance } from 'fastify';
import { registerContactRoute } from '../../routes/contactRateLimit';

describe('POST /contact rate limit', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = Fastify({ logger: false });
    await registerContactRoute(app, async () => ({ success: true }), {
      perMinute: 2,
      clientDaily: 3,
      globalDaily: 4,
    });
    app.get('/other', async () => ({ ok: true }));
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  const send = (client: string) =>
    app.inject({
      method: 'POST',
      url: '/contact',
      headers: { 'x-forwarded-for': client },
      payload: { name: 'a', email: 'a@b.co', message: 'hi' },
    });

  it('answers 429 per client once the per-minute budget is spent', async () => {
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

  it('answers 429 with a daily message once the global cap is spent', async () => {
    expect((await send('1.1.1.1')).statusCode).toBe(200);
    expect((await send('2.2.2.2')).statusCode).toBe(200);
    expect((await send('3.3.3.3')).statusCode).toBe(200);
    expect((await send('4.4.4.4')).statusCode).toBe(200);
    const capped = await send('5.5.5.5');
    expect(capped.statusCode).toBe(429);
    expect(capped.json()).toMatchObject({ error: expect.stringContaining('daily limit') });
    expect(Number(capped.headers['retry-after'])).toBeGreaterThan(0);
  });
});
