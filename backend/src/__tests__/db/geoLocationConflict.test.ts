/**
 * A unique violation on `geo_locations` becomes a conflict naming the field
 * that clashed (#361). drizzle-orm wraps the driver error in
 * `DrizzleQueryError`, so the constraint name is on `error.cause`. `db` is
 * mocked: postgres 4 is ESM-only and Jest cannot load it.
 */

jest.mock('../../db/index', () => ({
  db: { insert: jest.fn() },
}));

import { DrizzleQueryError } from 'drizzle-orm';
import { db } from '../../db/index';
import { createGeoLocation } from '../../db/api/geoLocation';
import { GeoLocationConflictError } from '../../domain/jobHunt';

const mockDb = db as unknown as { insert: jest.Mock };

function wrapped(code: string, constraintName?: string): DrizzleQueryError {
  const cause = Object.assign(new Error('driver error'), {
    code,
    constraint_name: constraintName,
  });
  return new DrizzleQueryError('insert ...', [], cause);
}

/** insert(...).values(...).returning() rejecting with the given error. */
function insertRejects(error: unknown): void {
  mockDb.insert.mockReturnValue({
    values: () => ({ returning: () => Promise.reject(error) }),
  });
}

const input = { userId: 1, geoId: '105149290', name: 'Toronto' };

beforeEach(() => {
  mockDb.insert.mockReset();
});

it.each([
  ['geo_locations_user_geo_id_unique', 'geoId'],
  ['geo_locations_user_name_unique', 'name'],
])('reports %s on create as a %s conflict', async (constraint, field) => {
  insertRejects(wrapped('23505', constraint));

  const error = await createGeoLocation(input).catch((e: unknown) => e);

  expect(error).toBeInstanceOf(GeoLocationConflictError);
  expect((error as GeoLocationConflictError).field).toBe(field);
});

it.each([
  ['another constraint', wrapped('23505', 'some_other_unique')],
  ['a unique violation with no constraint name', wrapped('23505')],
  ['a different error', wrapped('23503', 'geo_locations_user_id_users_id_fk')],
  [
    'a constraint name on a node other than the violation',
    Object.assign(wrapped('23505'), { constraint_name: 'geo_locations_user_name_unique' }),
  ],
])('rethrows %s unchanged', async (_label, failure) => {
  insertRejects(failure);

  await expect(createGeoLocation(input)).rejects.toBe(failure);
});
