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
import type { GeoLocation } from '../../db/schema/jobHunt';
import type { CreateGeoLocationInput, UpdateGeoLocationInput } from '../../db/api/geoLocation';

/**
 * The geo location routes (#361): names for LinkedIn geoIds, one list per
 * user. The service is an in-memory stand-in that enforces the same per-user
 * uniqueness and ownership as `db/api/geoLocation.ts`, so these tests check
 * that the handlers validate, map conflicts to 409 and always scope by the
 * caller. The SQL itself is covered by `db/geoLocation.integration.test.ts`.
 */

/** An in-memory geo location store with the table's per-user unique rules. */
function fakeGeoLocationService() {
  const rows: GeoLocation[] = [];
  let nextId = 1;

  const clash = (userId: number, id: number, input: UpdateGeoLocationInput): void => {
    for (const row of rows) {
      if (row.userId !== userId || row.id === id) continue;
      if (input.geoId !== undefined && row.geoId === input.geoId) {
        throw new GeoLocationConflictError('geoId');
      }
      if (input.name !== undefined && row.name === input.name) {
        throw new GeoLocationConflictError('name');
      }
    }
  };

  return {
    rows,
    getGeoLocationsForUser: jest.fn(async (userId: number) =>
      rows.filter((row) => row.userId === userId).sort((a, b) => a.name.localeCompare(b.name)),
    ),
    createGeoLocation: jest.fn(async (input: CreateGeoLocationInput) => {
      clash(input.userId, 0, input);
      const row: GeoLocation = {
        id: nextId++,
        ...input,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      rows.push(row);
      return row;
    }),
    updateGeoLocation: jest.fn(
      async (id: number, userId: number, input: UpdateGeoLocationInput) => {
        const row = rows.find((r) => r.id === id && r.userId === userId);
        if (!row) return null;
        clash(userId, id, input);
        Object.assign(row, input);
        return row;
      },
    ),
    deleteGeoLocation: jest.fn(async (id: number, userId: number) => {
      const index = rows.findIndex((r) => r.id === id && r.userId === userId);
      if (index === -1) return false;
      rows.splice(index, 1);
      return true;
    }),
  };
}

describe('geo location routes', () => {
  let app: FastifyInstance;
  let service: ReturnType<typeof fakeGeoLocationService>;
  /** The local user id every request is made as. */
  let callerId: number;

  beforeEach(async () => {
    service = fakeGeoLocationService();
    callerId = 1;

    app = Fastify();
    await app.register(fastifyRequestContext, {
      defaultStoreValues: { user: UnauthenticatedUser },
    });
    app.addHook('onRequest', async () => {
      requestContext.set('user', { id: callerId, email: `user${callerId}@example.com` });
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

  const create = (payload: unknown) =>
    app.inject({ method: 'POST', url: '/job-hunt/geo-locations', payload: payload as object });
  const update = (id: number | string, payload: unknown) =>
    app.inject({
      method: 'PATCH',
      url: `/job-hunt/geo-locations/${id}`,
      payload: payload as object,
    });
  const remove = (id: number | string) =>
    app.inject({ method: 'DELETE', url: `/job-hunt/geo-locations/${id}` });
  const list = () => app.inject({ method: 'GET', url: '/job-hunt/geo-locations' });

  describe('validation', () => {
    it('creates a mapping, trimming both fields', async () => {
      const response = await create({ geoId: ' 105149290 ', name: '  Toronto  ' });

      expect(response.statusCode).toBe(201);
      expect(response.json().geoLocation).toMatchObject({
        userId: 1,
        geoId: '105149290',
        name: 'Toronto',
      });
      expect(service.createGeoLocation).toHaveBeenCalledWith({
        userId: 1,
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
      const response = await create({ geoId: '105149290', name: 'x'.repeat(255) });

      expect(response.statusCode).toBe(201);
    });

    it.each([
      ['a city name as the geoId', { geoId: 'Toronto' }, 'geoId'],
      ['a whitespace-only name', { name: ' ' }, 'name'],
    ])('rejects %s on update', async (_label, payload, field) => {
      const response = await update(1, payload);

      expect(response.statusCode).toBe(400);
      expect(response.json().details[field]).toBeDefined();
      expect(service.updateGeoLocation).not.toHaveBeenCalled();
    });

    it('rejects an update that changes nothing', async () => {
      const response = await update(1, {});

      expect(response.statusCode).toBe(400);
      expect(service.updateGeoLocation).not.toHaveBeenCalled();
    });

    it.each(['abc', '1abc', '0', '-1', '1.5'])('rejects the id %s', async (id) => {
      expect((await update(id, { name: 'x' })).statusCode).toBe(400);
      expect((await remove(id)).statusCode).toBe(400);
      expect(service.updateGeoLocation).not.toHaveBeenCalled();
      expect(service.deleteGeoLocation).not.toHaveBeenCalled();
    });

    it('changes only the fields a PATCH sends', async () => {
      const { geoLocation } = (await create({ geoId: '105149290', name: 'Toronto' })).json();

      const response = await update(geoLocation.id, { name: 'Greater Toronto' });

      expect(response.statusCode).toBe(200);
      expect(service.updateGeoLocation).toHaveBeenCalledWith(geoLocation.id, 1, {
        name: 'Greater Toronto',
      });
      expect(response.json().geoLocation).toMatchObject({
        geoId: '105149290',
        name: 'Greater Toronto',
      });
    });
  });

  describe('duplicates', () => {
    beforeEach(async () => {
      await create({ geoId: '105149290', name: 'Toronto' });
      await create({ geoId: '103644278', name: 'United States' });
    });

    it('answers 409 for a repeated geoId on create', async () => {
      const response = await create({ geoId: '105149290', name: 'GTA' });

      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ field: 'geoId' });
    });

    it('answers 409 for a repeated name on create', async () => {
      const response = await create({ geoId: '101174742', name: 'Toronto' });

      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ field: 'name' });
    });

    it("answers 409 for an update to another mapping's geoId or name", async () => {
      const [, unitedStates] = service.rows;

      const byGeoId = await update(unitedStates!.id, { geoId: '105149290' });
      expect(byGeoId.statusCode).toBe(409);
      expect(byGeoId.json()).toMatchObject({ field: 'geoId' });

      const byName = await update(unitedStates!.id, { name: 'Toronto' });
      expect(byName.statusCode).toBe(409);
      expect(byName.json()).toMatchObject({ field: 'name' });
    });

    it('lets another user reuse the same geoId and name', async () => {
      callerId = 2;

      const response = await create({ geoId: '105149290', name: 'Toronto' });

      expect(response.statusCode).toBe(201);
      expect(response.json().geoLocation).toMatchObject({ userId: 2 });
    });
  });

  describe('ownership', () => {
    let theirs: GeoLocation;

    beforeEach(async () => {
      callerId = 2;
      theirs = (await create({ geoId: '105149290', name: 'Toronto' })).json().geoLocation;
      callerId = 1;
      await create({ geoId: '103644278', name: 'United States' });
    });

    it("lists only the caller's mappings, sorted by name", async () => {
      await create({ geoId: '101174742', name: 'Canada' });

      const response = await list();

      expect(response.statusCode).toBe(200);
      expect(service.getGeoLocationsForUser).toHaveBeenCalledWith(1);
      expect(
        response.json().geoLocations.map((row: GeoLocation) => [row.userId, row.name]),
      ).toEqual([
        [1, 'Canada'],
        [1, 'United States'],
      ]);
    });

    it("answers 404 for another user's mapping and leaves it unchanged", async () => {
      const updated = await update(theirs.id, { name: 'Mine now' });
      expect(updated.statusCode).toBe(404);
      expect(service.updateGeoLocation).toHaveBeenCalledWith(theirs.id, 1, { name: 'Mine now' });

      const deleted = await remove(theirs.id);
      expect(deleted.statusCode).toBe(404);
      expect(service.deleteGeoLocation).toHaveBeenCalledWith(theirs.id, 1);

      expect(service.rows.find((row) => row.id === theirs.id)).toMatchObject({
        userId: 2,
        name: 'Toronto',
      });
    });

    it('answers 404 for an id that does not exist', async () => {
      expect((await update(999, { name: 'x' })).statusCode).toBe(404);
      expect((await remove(999)).statusCode).toBe(404);
    });

    it("deletes the caller's own mapping", async () => {
      const [mine] = (await list()).json().geoLocations as GeoLocation[];

      const response = await remove(mine!.id);

      expect(response.statusCode).toBe(204);
      expect((await list()).json().geoLocations).toEqual([]);
    });
  });

  it('answers 500 without detail when the store fails', async () => {
    service.createGeoLocation.mockRejectedValueOnce(new Error('connection refused'));

    const response = await create({ geoId: '105149290', name: 'Toronto' });

    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ error: 'Failed to create geo location' });
  });
});
