import Fastify from 'fastify';
import fastifyRequestContext, { requestContext } from '@fastify/request-context';
import { UnauthenticatedUser } from '../../constants';
import { registerJobHuntRoutes } from '../../routes/jobHunt';

/** `GET .../jobs/refresh/latest` reads the profile's newest run, whatever its outcome. */

const created = new Date('2026-12-01T10:00:00.000Z');
const updated = new Date('2026-12-01T10:05:00.000Z');

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 9,
    profileId: 1,
    kind: 'REFRESH',
    status: 'IN_PROGRESS',
    step: 'FETCHING_JOBS',
    description: 'Fetching jobs.',
    createdAt: created,
    updatedAt: updated,
    claimedBy: 'worker-1',
    claimedAt: created,
    heartbeatAt: updated,
    searchWindowSeconds: 86_400,
    ...overrides,
  };
}

async function get(url: string, latest: unknown, owns = true, byId: unknown = null) {
  const refreshStatusService = {
    getLatestRefreshForProfile: jest.fn().mockResolvedValue(latest),
    getRefreshStatus: jest.fn().mockResolvedValue(byId),
  };
  const app = Fastify();
  await app.register(fastifyRequestContext, { defaultStoreValues: { user: UnauthenticatedUser } });
  app.addHook('onRequest', async () => {
    requestContext.set('user', { id: 1, email: null, authId: 'owner' });
  });
  app.decorate('profileService', {
    profileBelongsToUser: jest.fn().mockResolvedValue(owns),
  } as never);
  app.decorate('refreshStatusService', refreshStatusService as never);
  await registerJobHuntRoutes(app);
  const response = await app.inject({ method: 'GET', url });
  await app.close();
  return { response, refreshStatusService };
}

const LATEST = '/job-hunt/profiles/1/jobs/refresh/latest';

describe('GET /job-hunt/profiles/:profileId/jobs/refresh/latest', () => {
  it('answers { refresh: null } when the profile never ran', async () => {
    const { response } = await get(LATEST, null);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ refresh: null });
  });

  it.each([
    ['running', { status: 'IN_PROGRESS' }],
    ['completed', { status: 'COMPLETED', step: 'PENDING', description: 'Done.' }],
    ['failed', { status: 'FAILED', step: 'PENDING', description: 'Boom.' }],
  ])('returns a %s run without the claim columns', async (_name, overrides) => {
    const { response, refreshStatusService } = await get(LATEST, row(overrides));
    expect(response.statusCode).toBe(200);
    expect(refreshStatusService.getLatestRefreshForProfile).toHaveBeenCalledWith(1);
    expect(response.json()).toEqual({
      refresh: {
        id: 9,
        profileId: 1,
        kind: 'REFRESH',
        status: row(overrides).status,
        step: row(overrides).step,
        description: row(overrides).description,
        createdAt: created.toISOString(),
        updatedAt: updated.toISOString(),
      },
    });
  });

  it('says a rescore after a refresh is a rescore', async () => {
    const { response } = await get(LATEST, row({ id: 10, kind: 'RESCORE', status: 'COMPLETED' }));
    expect(response.json().refresh).toMatchObject({ id: 10, kind: 'RESCORE' });
  });

  it('answers 404 for a profile the caller does not own, without reading a run', async () => {
    const { response, refreshStatusService } = await get(LATEST, row(), false);
    expect(response.statusCode).toBe(404);
    expect(refreshStatusService.getLatestRefreshForProfile).not.toHaveBeenCalled();
  });

  it('answers 400 for a bad profile id', async () => {
    const { response } = await get('/job-hunt/profiles/abc/jobs/refresh/latest', null);
    expect(response.statusCode).toBe(400);
  });

  it('is not read as a refresh id by the :refreshId route', async () => {
    const { refreshStatusService } = await get(LATEST, null);
    expect(refreshStatusService.getRefreshStatus).not.toHaveBeenCalled();
  });

  it('still routes a numeric id to the :refreshId handler, with the same shape', async () => {
    const { response, refreshStatusService } = await get(
      '/job-hunt/profiles/1/jobs/refresh/9',
      null,
      true,
      row(),
    );
    expect(response.statusCode).toBe(200);
    expect(refreshStatusService.getRefreshStatus).toHaveBeenCalledWith(9);
    expect(response.json().refreshStatus).toMatchObject({ id: 9, kind: 'REFRESH' });
  });
});
