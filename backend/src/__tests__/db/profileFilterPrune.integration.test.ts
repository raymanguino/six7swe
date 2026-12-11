/**
 * Narrowing a profile's experience level or employment type filter removes the
 * matches it excludes (#355), against a real Postgres (see `lockdownDatabase.ts`).
 */

import path from 'node:path';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { databaseUrl, describeWithDatabase, runSuffix, useTestDatabase } from './lockdownDatabase';

type ProfileApi = typeof import('../../db/api/profile');

describeWithDatabase('pruning matches when a profile filter is narrowed', () => {
  const database = `six7swe_prune_test_${runSuffix()}`;
  const db = useTestDatabase(database, 'select 1', [], []);
  let api: ProfileApi;
  let closeClient: () => Promise<void>;
  let nextProfile = 0;

  beforeAll(async () => {
    await migrate(drizzle(db.owner), {
      migrationsFolder: path.resolve(__dirname, '../../../migrations'),
    });
    process.env.DATABASE_URL = databaseUrl(database);
    const client = await import('../../db/index');
    closeClient = () => client.db.$client.end();
    api = await import('../../db/api/profile');
    await db.owner`insert into users (name, email) values ('Owner', null)`;
  }, 60_000);

  afterAll(async () => {
    await closeClient?.();
  });

  /** A profile matched to jobs with the given [seniority, employment type] pairs. */
  async function profileWithMatches(
    jobCriteria: [string | null, string | null][],
  ): Promise<{ profileId: number; jobIds: number[] }> {
    nextProfile += 1;
    const [profile] = await db.owner<{ id: number }[]>`
      insert into profiles (user_id, name, keywords, location)
      values (1, ${`p${nextProfile}`}, '{}', '105149290') returning id`;
    if (!profile) throw new Error('no profile');
    const jobIds: number[] = [];
    for (const [i, [seniority, employment]] of jobCriteria.entries()) {
      const [job] = await db.owner<{ id: number }[]>`
        insert into jobs (source_job_id, link, company, position, description, hash,
                          seniority_level, employment_type)
        values (${`s${nextProfile}-${i}`}, ${`https://x/${nextProfile}/${i}`}, 'Co', 'Dev', 'd',
                'h', ${seniority}, ${employment})
        returning id`;
      if (!job) throw new Error('no job');
      jobIds.push(job.id);
      await db.owner`
        insert into profile_jobs (profile_id, job_id, job_hash)
        values (${profile.id}, ${job.id}, 'h')`;
    }
    return { profileId: profile.id, jobIds };
  }

  async function remaining(profileId: number): Promise<number[]> {
    const rows = await db.owner<{ job_id: number }[]>`
      select job_id from profile_jobs where profile_id = ${profileId} order by job_id`;
    return rows.map((row) => row.job_id);
  }

  it('removes only the matches a narrowed experience level filter excludes', async () => {
    const { profileId, jobIds } = await profileWithMatches([
      ['5', 'F'],
      ['4', 'F'],
      [null, 'F'],
    ]);
    await api.updateProfile(profileId, 1, { experienceLevels: ['4'] });
    expect(await remaining(profileId)).toEqual([jobIds[1], jobIds[2]]);
  });

  it('removes only the matches a narrowed employment type filter excludes', async () => {
    const { profileId, jobIds } = await profileWithMatches([
      ['4', 'C'],
      ['4', 'F'],
      ['4', null],
    ]);
    await api.updateProfile(profileId, 1, { jobTypes: ['F'] });
    expect(await remaining(profileId)).toEqual([jobIds[1], jobIds[2]]);
  });

  it('removes nothing when the filter is widened or emptied', async () => {
    const { profileId, jobIds } = await profileWithMatches([
      ['5', 'C'],
      ['4', 'F'],
    ]);
    await api.updateProfile(profileId, 1, { experienceLevels: ['4', '5'], jobTypes: ['F', 'C'] });
    expect(await remaining(profileId)).toEqual(jobIds);
    await api.updateProfile(profileId, 1, { experienceLevels: [], jobTypes: [] });
    expect(await remaining(profileId)).toEqual(jobIds);
  });

  it('leaves other profiles and unrelated edits alone', async () => {
    const a = await profileWithMatches([['5', 'F']]);
    const b = await profileWithMatches([['5', 'F']]);
    await api.updateProfile(a.profileId, 1, { name: 'renamed' });
    expect(await remaining(a.profileId)).toEqual(a.jobIds);
    await api.updateProfile(a.profileId, 1, { experienceLevels: ['4'] });
    expect(await remaining(a.profileId)).toEqual([]);
    expect(await remaining(b.profileId)).toEqual(b.jobIds);
  });

  it('applies both filters in one update', async () => {
    const { profileId, jobIds } = await profileWithMatches([
      ['5', 'F'], // excluded by level only
      ['4', 'C'], // excluded by type only
      ['4', 'F'], // allowed
      [null, null], // unknown
    ]);
    await api.updateProfile(profileId, 1, { experienceLevels: ['4'], jobTypes: ['F'] });
    expect(await remaining(profileId)).toEqual([jobIds[2], jobIds[3]]);
  });

  it("removes only the narrowed profile's match when two profiles share a job", async () => {
    const a = await profileWithMatches([['5', 'F']]);
    const b = await profileWithMatches([]);
    await db.owner`
      insert into profile_jobs (profile_id, job_id, job_hash)
      values (${b.profileId}, ${a.jobIds[0]!}, 'h')`;
    await api.updateProfile(a.profileId, 1, { experienceLevels: ['4'] });
    expect(await remaining(a.profileId)).toEqual([]);
    expect(await remaining(b.profileId)).toEqual(a.jobIds);
  });
});
