/**
 * The geo location store (#361) against a real Postgres (see
 * `lockdownDatabase.ts`): per-user uniqueness reported as the field that
 * clashed, every query scoped to the owner, and rows removed with their user.
 */

import path from 'node:path';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { GeoLocationConflictError } from '../../domain/jobHunt';
import { databaseUrl, describeWithDatabase, runSuffix, useTestDatabase } from './lockdownDatabase';

type GeoLocationApi = typeof import('../../db/api/geoLocation');

describeWithDatabase('the geo location store', () => {
  const database = `six7swe_geo_test_${runSuffix()}`;
  const db = useTestDatabase(database, 'select 1', [], []);
  let api: GeoLocationApi;
  let closeClient: () => Promise<void>;
  let alice: number;
  let bob: number;

  beforeAll(async () => {
    await migrate(drizzle(db.owner), {
      migrationsFolder: path.resolve(__dirname, '../../../migrations'),
    });
    process.env.DATABASE_URL = databaseUrl(database);
    const client = await import('../../db/index');
    closeClient = () => client.db.$client.end();
    api = await import('../../db/api/geoLocation');
    const users = await db.owner<{ id: number }[]>`
      insert into users (name, email) values ('Alice', null), ('Bob', null) returning id`;
    alice = users[0]!.id;
    bob = users[1]!.id;
  }, 60_000);

  afterAll(async () => {
    await closeClient?.();
  });

  beforeEach(async () => {
    await db.owner`delete from geo_locations`;
  });

  /** The conflict a promise rejects with, or a failure when it does not. */
  async function conflictOf(promise: Promise<unknown>): Promise<GeoLocationConflictError> {
    const error = await promise.then(
      () => new Error('expected a conflict'),
      (rejection: unknown) => rejection,
    );
    expect(error).toBeInstanceOf(GeoLocationConflictError);
    return error as GeoLocationConflictError;
  }

  it("lists only the user's own mappings, sorted by name", async () => {
    await api.createGeoLocation({ userId: alice, geoId: '103644278', name: 'United States' });
    await api.createGeoLocation({ userId: alice, geoId: '101174742', name: 'Canada' });
    await api.createGeoLocation({ userId: bob, geoId: '105149290', name: 'Toronto' });

    const rows = await api.getGeoLocationsForUser(alice);

    expect(rows.map((row) => [row.userId, row.name])).toEqual([
      [alice, 'Canada'],
      [alice, 'United States'],
    ]);
  });

  it('reports which unique value a create repeated', async () => {
    await api.createGeoLocation({ userId: alice, geoId: '105149290', name: 'Toronto' });

    const byGeoId = await conflictOf(
      api.createGeoLocation({ userId: alice, geoId: '105149290', name: 'GTA' }),
    );
    expect(byGeoId.field).toBe('geoId');

    const byName = await conflictOf(
      api.createGeoLocation({ userId: alice, geoId: '101174742', name: 'Toronto' }),
    );
    expect(byName.field).toBe('name');
  });

  it('reports which unique value an update repeated', async () => {
    await api.createGeoLocation({ userId: alice, geoId: '105149290', name: 'Toronto' });
    const other = await api.createGeoLocation({
      userId: alice,
      geoId: '101174742',
      name: 'Canada',
    });

    expect(
      (await conflictOf(api.updateGeoLocation(other.id, alice, { geoId: '105149290' }))).field,
    ).toBe('geoId');
    expect(
      (await conflictOf(api.updateGeoLocation(other.id, alice, { name: 'Toronto' }))).field,
    ).toBe('name');
  });

  it("lets two users hold the same geoId and name, and never reaches another's", async () => {
    const mine = await api.createGeoLocation({
      userId: alice,
      geoId: '105149290',
      name: 'Toronto',
    });
    const theirs = await api.createGeoLocation({
      userId: bob,
      geoId: '105149290',
      name: 'Toronto',
    });

    expect(await api.updateGeoLocation(theirs.id, alice, { name: 'Taken' })).toBeNull();
    expect(await api.deleteGeoLocation(theirs.id, alice)).toBe(false);
    expect(await api.getGeoLocationsForUser(bob)).toEqual([
      expect.objectContaining({ id: theirs.id, name: 'Toronto' }),
    ]);

    const renamed = await api.updateGeoLocation(mine.id, alice, { name: 'GTA' });
    expect(renamed).toMatchObject({ id: mine.id, geoId: '105149290', name: 'GTA' });
    expect(await api.deleteGeoLocation(mine.id, alice)).toBe(true);
    expect(await api.getGeoLocationsForUser(alice)).toEqual([]);
  });

  it("leaves a profile's location alone when its name is renamed or deleted", async () => {
    const [profile] = await db.owner<{ id: number }[]>`
      insert into profiles (user_id, name, keywords, location)
      values (${alice}, 'named', '{}', '105149290') returning id`;
    const row = await api.createGeoLocation({ userId: alice, geoId: '105149290', name: 'Toronto' });

    await api.updateGeoLocation(row.id, alice, { geoId: '101174742' });
    await api.deleteGeoLocation(row.id, alice);

    const [stored] = await db.owner<{ location: string }[]>`
      select location from profiles where id = ${profile!.id}`;
    expect(stored?.location).toBe('105149290');
  });

  it("removes a user's mappings with the user", async () => {
    const [carol] = await db.owner<{ id: number }[]>`
      insert into users (name, email) values ('Carol', null) returning id`;
    await api.createGeoLocation({ userId: carol!.id, geoId: '105149290', name: 'Toronto' });

    await db.owner`delete from users where id = ${carol!.id}`;

    const [left] = await db.owner<{ count: number }[]>`
      select count(*)::int as count from geo_locations where user_id = ${carol!.id}`;
    expect(left?.count).toBe(0);
  });
});
