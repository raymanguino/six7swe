import { db } from '../../db';
import type { RoleCheckRow } from '../../db/appRole';
import { assertServerRoleIsSafe } from '../../services/databaseRole';

// The connection is faked: `begin` runs the check against canned catalog rows.
jest.mock('../../db', () => ({ db: { $client: { begin: jest.fn() } } }));
const mockBegin = db.$client.begin as unknown as jest.Mock;

const SAFE_ROW: RoleCheckRow = {
  rolsuper: false,
  rolbypassrls: false,
  rolcreaterole: false,
  rolcreatedb: false,
  rolreplication: false,
  owner_member: false,
  member_of_any: false,
  owns_objects: false,
  can_create: false,
  executes_definer: false,
};

/** Connects as `six7swe_app`, whose catalog row is `row`. */
function connectAs(row: RoleCheckRow): void {
  const tx = jest
    .fn()
    .mockResolvedValueOnce([{ role: 'six7swe_app' }])
    .mockResolvedValueOnce([row]);
  mockBegin.mockImplementation((check: (sql: typeof tx) => unknown) => check(tx));
}

describe('assertServerRoleIsSafe', () => {
  const production = { NODE_ENV: 'production' };

  beforeEach(() => {
    mockBegin.mockReset();
  });

  it.each<[keyof RoleCheckRow, RegExp]>([
    ['owner_member', /is a member of postgres/],
    ['owns_objects', /owns objects in the public schema/],
    ['rolbypassrls', /bypasses row level security/],
  ])('refuses in production when %s', async (fact, problem) => {
    connectAs({ ...SAFE_ROW, [fact]: true });

    await expect(assertServerRoleIsSafe(production)).rejects.toThrow(problem);
  });

  it('reads NODE_ENV from the process environment by default', async () => {
    const savedNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    connectAs({ ...SAFE_ROW, owner_member: true });

    try {
      await expect(assertServerRoleIsSafe()).rejects.toThrow(/is a member of postgres/);
    } finally {
      if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = savedNodeEnv;
    }
  });

  it('accepts a role without owner rights in production', async () => {
    connectAs(SAFE_ROW);

    await expect(assertServerRoleIsSafe(production)).resolves.toBeUndefined();
    expect(mockBegin).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, 'development', 'test'])(
    'does not check when NODE_ENV is %p',
    async (nodeEnv) => {
      await expect(assertServerRoleIsSafe({ NODE_ENV: nodeEnv })).resolves.toBeUndefined();
      expect(mockBegin).not.toHaveBeenCalled();
    },
  );
});
