import Fastify, { FastifyInstance } from 'fastify';
import fastifyRequestContext, { requestContext } from '@fastify/request-context';
import { UnauthenticatedUser } from '../../constants';
import {
  createProfileHandler,
  getProfileById,
  updateProfileHandler,
} from '../../routes/handlers/profileHandlers';
import type { Profile } from '../../db/schema/jobHunt';
import { makeProfile } from '../fixtures/profile';

/** Every timer API: faking only `Date` leaves Fastify's own scheduling real. */
type FakeTimersConfig = Extract<
  NonNullable<Parameters<typeof jest.useFakeTimers>[0]>,
  { doNotFake?: unknown }
>;
const REAL_TIMERS: NonNullable<FakeTimersConfig['doNotFake']> = [
  'hrtime',
  'nextTick',
  'performance',
  'queueMicrotask',
  'setImmediate',
  'clearImmediate',
  'setInterval',
  'clearInterval',
  'setTimeout',
  'clearTimeout',
];

/**
 * Verifies the profile write boundary.
 *
 * `profiles.location` is a LinkedIn numeric region id, not a display string.
 * Accepting a city name here would let a profile be saved and then fail
 * during a refresh, so the id is validated when the profile is written.
 */
describe('profile geo id validation', () => {
  let app: FastifyInstance;
  let createProfile: jest.Mock;
  let updateProfile: jest.Mock;

  const profile = makeProfile({ keywords: ['Engineer'] });

  beforeEach(async () => {
    createProfile = jest.fn().mockResolvedValue(profile);
    updateProfile = jest.fn().mockResolvedValue(profile);

    app = Fastify();
    await app.register(fastifyRequestContext, {
      defaultStoreValues: { user: UnauthenticatedUser },
    });

    app.addHook('onRequest', async () => {
      requestContext.set('user', { id: 1, email: 'john@example.com' });
    });

    app.decorate('profileService', {
      createProfile,
      updateProfile,
      getProfileForUser: jest.fn().mockResolvedValue(profile),
    } as never);

    app.post('/job-hunt/profiles', createProfileHandler);
    app.patch('/job-hunt/profiles/:profileId', updateProfileHandler);
  });

  afterEach(async () => {
    await app.close();
  });

  it('accepts a numeric region id', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/job-hunt/profiles',
      payload: { name: 'default', keywords: ['Engineer'], location: '105149290' },
    });

    expect(response.statusCode).toBe(201);
    expect(createProfile).toHaveBeenCalled();
  });

  it('rejects a city name', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/job-hunt/profiles',
      payload: { name: 'default', keywords: ['Engineer'], location: 'Toronto, Ontario' },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().details.location).toBeDefined();
    expect(createProfile).not.toHaveBeenCalled();
  });

  it('rejects a non-numeric value', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/job-hunt/profiles',
      payload: { name: 'default', keywords: ['Engineer'], location: 'abc123' },
    });

    expect(response.statusCode).toBe(400);
    expect(createProfile).not.toHaveBeenCalled();
  });

  it('allows a profile with no location at all', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/job-hunt/profiles',
      payload: { name: 'default', keywords: ['Engineer'] },
    });

    expect(response.statusCode).toBe(201);
    expect(createProfile).toHaveBeenCalledWith(expect.objectContaining({ location: null }));
  });

  it('rejects a keyword longer than 100 characters on create', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/job-hunt/profiles',
      payload: { name: 'default', keywords: ['x'.repeat(101)] },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().details.keywords).toBeDefined();
    expect(createProfile).not.toHaveBeenCalled();
  });

  it('rejects a whitespace-only keyword', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/job-hunt/profiles',
      payload: { name: 'default', keywords: [' '] },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().details.keywords).toBeDefined();
    expect(createProfile).not.toHaveBeenCalled();
  });

  it('trims a padded keyword', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/job-hunt/profiles',
      payload: { name: 'default', keywords: ['  a  '] },
    });

    expect(response.statusCode).toBe(201);
    expect(createProfile).toHaveBeenCalledWith(expect.objectContaining({ keywords: ['a'] }));
  });

  it('accepts a keyword of exactly 100 characters', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/job-hunt/profiles',
      payload: { name: 'default', keywords: ['x'.repeat(100)] },
    });

    expect(response.statusCode).toBe(201);
  });

  it('rejects a keyword longer than 100 characters on update', async () => {
    const response = await app.inject({
      method: 'PATCH',
      url: '/job-hunt/profiles/1',
      payload: { keywords: ['x'.repeat(101)] },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().details.keywords).toBeDefined();
    expect(updateProfile).not.toHaveBeenCalled();
  });

  it('accepts a keyword of exactly 100 characters on update', async () => {
    const response = await app.inject({
      method: 'PATCH',
      url: '/job-hunt/profiles/1',
      payload: { keywords: ['x'.repeat(100)] },
    });

    expect(response.statusCode).toBe(200);
    expect(updateProfile).toHaveBeenCalled();
  });

  it('rejects a city name on update', async () => {
    const response = await app.inject({
      method: 'PATCH',
      url: '/job-hunt/profiles/1',
      payload: { location: 'Toronto' },
    });

    expect(response.statusCode).toBe(400);
    expect(updateProfile).not.toHaveBeenCalled();
  });

  it('trims a padded numeric id', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/job-hunt/profiles',
      payload: { name: 'default', keywords: ['Engineer'], location: '  105149290  ' },
    });

    expect(response.statusCode).toBe(201);
    expect(createProfile).toHaveBeenCalledWith(expect.objectContaining({ location: '105149290' }));
  });
});

/**
 * The LinkedIn search filters (#316): only values LinkedIn accepts are
 * stored, and the profile read returns the search window it would use.
 */
describe('profile search filters', () => {
  let app: FastifyInstance;
  let createProfile: jest.Mock;
  let updateProfile: jest.Mock;
  let getLastCompletedSearch: jest.Mock;
  let stored: Profile;

  beforeEach(async () => {
    stored = makeProfile({ id: 7, name: 'Remote TS' });
    createProfile = jest.fn(async () => stored);
    updateProfile = jest.fn(async () => stored);
    getLastCompletedSearch = jest.fn(async () => null);

    app = Fastify();
    await app.register(fastifyRequestContext, {
      defaultStoreValues: { user: UnauthenticatedUser },
    });
    app.addHook('onRequest', async () => {
      requestContext.set('user', { id: 1, email: 'john@example.com' });
    });
    app.decorate('profileService', {
      createProfile,
      updateProfile,
      getProfileForUser: jest.fn(async () => stored),
    } as never);
    app.decorate('refreshStatusService', { getLastCompletedSearch } as never);

    app.post('/job-hunt/profiles', createProfileHandler);
    app.patch('/job-hunt/profiles/:profileId', updateProfileHandler);
    app.get('/job-hunt/profiles/:profileId', getProfileById);
  });

  afterEach(async () => {
    await app.close();
  });

  const create = (payload: Record<string, unknown>) =>
    app.inject({
      method: 'POST',
      url: '/job-hunt/profiles',
      payload: { name: 'default', keywords: ['Engineer'], location: '105149290', ...payload },
    });

  const update = (payload: Record<string, unknown>) =>
    app.inject({ method: 'PATCH', url: '/job-hunt/profiles/7', payload });

  it('leaves the filters to their column defaults when a create omits them', async () => {
    const response = await create({});

    expect(response.statusCode).toBe(201);
    const input = createProfile.mock.calls[0]?.[0] as Record<string, unknown>;
    for (const key of ['experienceLevels', 'jobTypes', 'workplaceTypes', 'verifiedOnly']) {
      expect(input[key]).toBeUndefined();
    }
  });

  it('stores every allowed filter value, each once', async () => {
    const response = await create({
      experienceLevels: ['1', '2', '3', '4', '5', '6'],
      jobTypes: ['F', 'P', 'C', 'T', 'I', 'V', 'O'],
      workplaceTypes: ['2', '2'],
      verifiedOnly: true,
    });

    expect(response.statusCode).toBe(201);
    expect(createProfile).toHaveBeenCalledWith(
      expect.objectContaining({
        experienceLevels: ['1', '2', '3', '4', '5', '6'],
        jobTypes: ['F', 'P', 'C', 'T', 'I', 'V', 'O'],
        workplaceTypes: ['2'],
        verifiedOnly: true,
      }),
    );
  });

  it('accepts empty sets, which leave a filter out of the search', async () => {
    const response = await update({ experienceLevels: [], workplaceTypes: [] });

    expect(response.statusCode).toBe(200);
    expect(updateProfile).toHaveBeenCalledWith(
      7,
      1,
      expect.objectContaining({ experienceLevels: [], workplaceTypes: [] }),
    );
  });

  it('does not store a date range: each refresh chooses its own', async () => {
    const created = await create({ datePosted: 'week' });
    expect(created.statusCode).toBe(201);
    expect(createProfile.mock.calls[0]?.[0]).not.toHaveProperty('datePosted');

    const updated = await update({ name: 'Renamed', datePosted: 'week' });
    expect(updated.statusCode).toBe(200);
    expect(updateProfile).toHaveBeenCalledWith(7, 1, { name: 'Renamed' });
  });

  it.each([
    ['an unknown experience level', { experienceLevels: ['7'] }, 'experienceLevels'],
    ['a numeric experience level', { experienceLevels: [4] }, 'experienceLevels'],
    ['an unknown employment type', { jobTypes: ['X'] }, 'jobTypes'],
    ['a lower-case employment type', { jobTypes: ['f'] }, 'jobTypes'],
    ['an unknown workplace type', { workplaceTypes: ['4'] }, 'workplaceTypes'],
    ['a non-array filter', { workplaceTypes: '2' }, 'workplaceTypes'],
    ['a non-boolean verified flag', { verifiedOnly: 'true' }, 'verifiedOnly'],
  ])('rejects %s on create and update', async (_label, payload, field) => {
    const created = await create(payload);
    expect(created.statusCode).toBe(400);
    expect(created.json().details[field]).toBeDefined();

    const updated = await update(payload);
    expect(updated.statusCode).toBe(400);
    expect(updated.json().details[field]).toBeDefined();

    expect(createProfile).not.toHaveBeenCalled();
    expect(updateProfile).not.toHaveBeenCalled();
  });

  it('returns the filters and the window an auto refresh would search', async () => {
    stored = { ...stored, jobTypes: ['F'], verifiedOnly: true };
    const now = new Date('2026-12-07T12:00:00Z');
    const startedAt = new Date(now.getTime() - 2 * 24 * 3600 * 1000);
    getLastCompletedSearch.mockResolvedValue({ startedAt, windowSeconds: 604_800 });

    // Only the clock is faked; Fastify still needs real timers.
    jest.useFakeTimers({ now, doNotFake: REAL_TIMERS });
    let response: Awaited<ReturnType<typeof app.inject>>;
    try {
      response = await app.inject({ method: 'GET', url: '/job-hunt/profiles/7' });
    } finally {
      jest.useRealTimers();
    }

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.profile).toMatchObject({
      name: 'Remote TS',
      experienceLevels: ['4'],
      jobTypes: ['F'],
      workplaceTypes: ['1', '2', '3'],
      verifiedOnly: true,
    });
    expect(body.profile).not.toHaveProperty('datePosted');
    expect(getLastCompletedSearch).toHaveBeenCalledWith(7);
    expect(Object.keys(body.searchWindow).sort()).toEqual(['lastSearch', 'seconds']);
    expect(body.searchWindow.seconds).toBe(2 * 24 * 3600 + 3600);
    expect(body.searchWindow.lastSearch).toEqual({
      startedAt: startedAt.toISOString(),
      windowSeconds: 604_800,
    });
  });

  it('describes auto as the past week when the profile never completed a search', async () => {
    const response = await app.inject({ method: 'GET', url: '/job-hunt/profiles/7' });

    expect(response.json().searchWindow).toEqual({ seconds: 604_800, lastSearch: null });
    expect(getLastCompletedSearch).toHaveBeenCalledWith(7);
  });

  it('caps the auto window at a week when the last search is older', async () => {
    const startedAt = new Date(Date.now() - 10 * 24 * 3600 * 1000);
    getLastCompletedSearch.mockResolvedValue({ startedAt, windowSeconds: 86_400 });

    const response = await app.inject({ method: 'GET', url: '/job-hunt/profiles/7' });

    expect(response.json().searchWindow).toEqual({
      seconds: 604_800,
      lastSearch: { startedAt: startedAt.toISOString(), windowSeconds: 86_400 },
    });
  });

  it('still returns the profile, with no window, when the last-search lookup fails', async () => {
    getLastCompletedSearch.mockRejectedValue(new Error('database unavailable'));

    const response = await app.inject({ method: 'GET', url: '/job-hunt/profiles/7' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ profile: { id: 7 }, searchWindow: null });
  });

  it('changes only the fields a PATCH sends', async () => {
    const response = await update({ jobTypes: ['C'] });

    expect(response.statusCode).toBe(200);
    expect(updateProfile).toHaveBeenCalledWith(7, 1, { jobTypes: ['C'] });
  });
});
