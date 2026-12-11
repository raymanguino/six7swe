/**
 * The match listing (#354) against a real Postgres (see `lockdownDatabase.ts`):
 * `getJobsForProfile` returns the posting's seniority level and employment
 * type, null when the posting listed none.
 */

import path from 'node:path';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { databaseUrl, describeWithDatabase, runSuffix, useTestDatabase } from './lockdownDatabase';

describeWithDatabase('the match listing against a real database', () => {
  const database = `six7swe_match_criteria_${runSuffix()}`;
  const db = useTestDatabase(database, 'select 1', [], []);
  let closeClient: () => Promise<void>;
  let getJobsForProfile: typeof import('../../db/api/profileJob').getJobsForProfile;

  beforeAll(async () => {
    await migrate(drizzle(db.owner), {
      migrationsFolder: path.resolve(__dirname, '../../../migrations'),
    });
    process.env.DATABASE_URL = databaseUrl(database);
    const client = await import('../../db/index');
    closeClient = () => client.db.$client.end();
    ({ getJobsForProfile } = await import('../../db/api/profileJob'));
  }, 60_000);

  afterAll(async () => {
    await closeClient?.();
  });

  it('returns seniorityLevel and employmentType for each match, null when unlisted', async () => {
    await db.owner`insert into users (name, email) values ('Owner', null)`;
    const [profile] = await db.owner<{ id: number }[]>`
      insert into profiles (user_id, name, keywords, location)
      values (1, 'p', '{}', '105149290') returning id`;
    if (!profile) throw new Error('no profile');

    const listed = await db.owner<{ id: number }[]>`
      insert into jobs (source_job_id, link, company, position, description, hash,
                        seniority_level, employment_type)
      values ('1', 'https://example.com/1', 'Acme', 'Engineer', 'd', 'h1', '4', 'F')
      returning id`;
    const unlisted = await db.owner<{ id: number }[]>`
      insert into jobs (source_job_id, link, company, position, description, hash)
      values ('2', 'https://example.com/2', 'Acme', 'Analyst', 'd', 'h2') returning id`;
    for (const [i, rows] of [listed, unlisted].entries()) {
      await db.owner`
        insert into profile_jobs (profile_id, job_id, job_hash)
        values (${profile.id}, ${rows[0]!.id}, ${`h${i + 1}`})`;
    }

    const matches = await getJobsForProfile(profile.id);

    expect(matches.map((m) => [m.job.seniorityLevel, m.job.employmentType])).toEqual([
      ['4', 'F'],
      [null, null],
    ]);
  });
});
