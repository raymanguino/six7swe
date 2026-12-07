import Fastify from 'fastify';
import { DEFAULT_FITCHECK_CONFIG, getFitcheckConfig } from '../../config/fitcheck';
import { registerFitcheckRoute } from '../../routes/fitcheckRateLimit';

describe('getFitcheckConfig', () => {
  it('defaults to 20 per client and 300 overall', () => {
    expect(getFitcheckConfig({})).toEqual({ clientDailyCap: 20, dailyCap: 300 });
    expect(DEFAULT_FITCHECK_CONFIG).toEqual({ clientDailyCap: 20, dailyCap: 300 });
  });

  it('reads overrides from the env', () => {
    expect(
      getFitcheckConfig({ FITCHECK_CLIENT_DAILY_CAP: '3', FITCHECK_DAILY_CAP: ' 40 ' }),
    ).toEqual({ clientDailyCap: 3, dailyCap: 40 });
  });

  it('falls back to the defaults on bad values, and on 0', () => {
    for (const bad of ['-1', '2.5', '   ', '', 'abc', '0', '1e3']) {
      expect(
        getFitcheckConfig({ FITCHECK_CLIENT_DAILY_CAP: bad, FITCHECK_DAILY_CAP: bad }),
      ).toEqual(DEFAULT_FITCHECK_CONFIG);
    }
  });

  it('is what the route enforces by default', async () => {
    const saved = process.env.FITCHECK_CLIENT_DAILY_CAP;
    process.env.FITCHECK_CLIENT_DAILY_CAP = '1';
    const app = Fastify({ logger: false });
    try {
      await registerFitcheckRoute(app, async () => ({ ok: true }), { perMinute: 100 });
      await app.ready();
      const post = () =>
        app.inject({ method: 'POST', url: '/fitcheck', payload: { jobDescription: 'x' } });
      expect((await post()).statusCode).toBe(200);
      expect((await post()).statusCode).toBe(429);
    } finally {
      await app.close();
      if (saved === undefined) delete process.env.FITCHECK_CLIENT_DAILY_CAP;
      else process.env.FITCHECK_CLIENT_DAILY_CAP = saved;
    }
  });
});
