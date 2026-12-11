import Fastify, { FastifyInstance } from 'fastify';
import fastifyRequestContext, { requestContext } from '@fastify/request-context';
import { UnauthenticatedUser } from '../../constants';
import {
  createGeoLocationHandler,
  deleteGeoLocationHandler,
  getGeoLocations,
  updateGeoLocationHandler,
} from '../../routes/handlers/geoLocationHandlers';
import { GeoLocationConflictError } from '../../domain/jobHunt';

/**
 * The geo location routes (#361): validation, conflicts as 409, a mapping the
 * caller does not own as 404, and every call scoped to the caller. Per-user
 * isolation in SQL is proven by `db/geoLocation.integration.test.ts`.
 */
describe('geo location routes', () => {
  let app: FastifyInstance;
  const row = { id: 3, userId: 7, geoId: '105149290', name: 'Toronto' };
  const service = {
    getGeoLocationsForUser: jest.fn(),
    createGeoLocation: jest.fn(),
    updateGeoLocation: jest.fn(),
    deleteGeoLocation: jest.fn(),
  };

  beforeEach(async () => {
    service.getGeoLocationsForUser.mockReset().mockResolvedValue([row]);
    service.createGeoLocation.mockReset().mockResolvedValue(row);
    service.updateGeoLocation.mockReset().mockResolvedValue(row);
    service.deleteGeoLocation.mockReset().mockResolvedValue(true);

    app = Fastify();
    await app.register(fastifyRequestContext, {
      defaultStoreValues: { user: UnauthenticatedUser },
    });
    app.addHook('onRequest', async () => {
      requestContext.set('user', { id: 7, email: 'user@example.com' });
    });
    app.decorate('geoLocationService', service as never);

    app.get('/job-hunt/geo-locations', getGeoLocations);
    app.post('/job-hunt/geo-locations', createGeoLocationHandler);
    app.patch('/job-hunt/geo-locations/:id', updateGeoLocationHandler);
    app.delete('/job-hunt/geo-locations/:id', deleteGeoLocationHandler);
  });

  afterEach(async () => {
    await app.close();
  });

  const create = (payload: object) =>
    app.inject({ method: 'POST', url: '/job-hunt/geo-locations', payload });
  const update = (id: number | string, payload: object) =>
    app.inject({ method: 'PATCH', url: `/job-hunt/geo-locations/${id}`, payload });
  const remove = (id: number | string) =>
    app.inject({ method: 'DELETE', url: `/job-hunt/geo-locations/${id}` });

  it("lists the caller's mappings", async () => {
    const response = await app.inject({ method: 'GET', url: '/job-hunt/geo-locations' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ geoLocations: [row] });
    expect(service.getGeoLocationsForUser).toHaveBeenCalledWith(7);
  });

  it('creates a mapping for the caller, trimming both fields', async () => {
    const response = await create({ geoId: ' 105149290 ', name: '  Toronto  ' });

    expect(response.statusCode).toBe(201);
    expect(service.createGeoLocation).toHaveBeenCalledWith({
      userId: 7,
      geoId: '105149290',
      name: 'Toronto',
    });
  });

  it.each([
    ['a city name as the geoId', { geoId: 'Toronto', name: 'Toronto' }, 'geoId'],
    ['a mixed geoId', { geoId: '105abc', name: 'Toronto' }, 'geoId'],
    ['an empty geoId', { geoId: '', name: 'Toronto' }, 'geoId'],
    ['a numeric geoId', { geoId: 105149290, name: 'Toronto' }, 'geoId'],
    ['a missing geoId', { name: 'Toronto' }, 'geoId'],
    ['a whitespace-only name', { geoId: '105149290', name: '   ' }, 'name'],
    ['a name over 255 characters', { geoId: '105149290', name: 'x'.repeat(256) }, 'name'],
    ['a missing name', { geoId: '105149290' }, 'name'],
  ])('rejects %s on create', async (_label, payload, field) => {
    const response = await create(payload);

    expect(response.statusCode).toBe(400);
    expect(response.json().details[field]).toBeDefined();
    expect(service.createGeoLocation).not.toHaveBeenCalled();
  });

  it('accepts a name of exactly 255 characters', async () => {
    expect((await create({ geoId: '105149290', name: 'x'.repeat(255) })).statusCode).toBe(201);
  });

  it.each([
    ['a city name as the geoId', { geoId: 'Toronto' }, 'geoId'],
    ['a whitespace-only name', { name: ' ' }, 'name'],
  ])('rejects %s on update', async (_label, payload, field) => {
    const response = await update(3, payload);

    expect(response.statusCode).toBe(400);
    expect(response.json().details[field]).toBeDefined();
    expect(service.updateGeoLocation).not.toHaveBeenCalled();
  });

  it('rejects an update that changes nothing', async () => {
    expect((await update(3, {})).statusCode).toBe(400);
    expect(service.updateGeoLocation).not.toHaveBeenCalled();
  });

  it.each(['abc', '1abc', '0', '-1', '1.5'])('rejects the id %s', async (id) => {
    expect((await update(id, { name: 'x' })).statusCode).toBe(400);
    expect((await remove(id)).statusCode).toBe(400);
    expect(service.updateGeoLocation).not.toHaveBeenCalled();
    expect(service.deleteGeoLocation).not.toHaveBeenCalled();
  });

  it('updates only the fields a PATCH sends, as the caller', async () => {
    const response = await update(3, { name: 'Greater Toronto' });

    expect(response.statusCode).toBe(200);
    expect(service.updateGeoLocation).toHaveBeenCalledWith(3, 7, { name: 'Greater Toronto' });
  });

  it('deletes as the caller', async () => {
    expect((await remove(3)).statusCode).toBe(204);
    expect(service.deleteGeoLocation).toHaveBeenCalledWith(3, 7);
  });

  it.each(['geoId', 'name'] as const)('answers 409 naming a repeated %s', async (field) => {
    service.createGeoLocation.mockRejectedValueOnce(new GeoLocationConflictError(field));
    service.updateGeoLocation.mockRejectedValueOnce(new GeoLocationConflictError(field));

    const created = await create({ geoId: '105149290', name: 'Toronto' });
    const updated = await update(3, { geoId: '105149290', name: 'Toronto' });

    for (const response of [created, updated]) {
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ field });
    }
  });

  it("answers 404 for a mapping the caller does not own, or that doesn't exist", async () => {
    service.updateGeoLocation.mockResolvedValueOnce(null);
    service.deleteGeoLocation.mockResolvedValueOnce(false);

    expect((await update(99, { name: 'Mine now' })).statusCode).toBe(404);
    expect((await remove(99)).statusCode).toBe(404);
    expect(service.updateGeoLocation).toHaveBeenCalledWith(99, 7, { name: 'Mine now' });
    expect(service.deleteGeoLocation).toHaveBeenCalledWith(99, 7);
  });

  it('answers 500 without detail when the store fails', async () => {
    service.createGeoLocation.mockRejectedValueOnce(new Error('connection refused'));

    const response = await create({ geoId: '105149290', name: 'Toronto' });

    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ error: 'Failed to create geo location' });
  });
});
