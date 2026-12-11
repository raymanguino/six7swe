import { eq, and, asc, sql, inArray, isNotNull, notInArray, or } from 'drizzle-orm';
import { db } from '../index';
import { jobs, profileJobs, profiles, users, type Profile } from '../schema/jobHunt';
import type { ProfileSearchFilters } from '../../domain/jobHunt/searchFilters';

export interface ProfileService {
  getAllProfiles(): Promise<Profile[]>;
  getProfileById(id: number): Promise<Profile | null>;
  getProfileByName(name: string): Promise<Profile | null>;
  getProfilesForUser(userId: number): Promise<Profile[]>;
  getProfileForUser(id: number, userId: number): Promise<Profile | null>;
  createProfile(input: CreateProfileInput): Promise<Profile>;
  updateProfile(id: number, userId: number, input: UpdateProfileInput): Promise<Profile | null>;
  deleteProfile(id: number, userId: number): Promise<boolean>;
  getProfileOwnerAuthId(profileId: number): Promise<string | null>;
}

/**
 * The auth subject (`users.auth_id`) of the user who owns the profile; null
 * when the profile does not exist or its user has none. Background runs have
 * no request, so owner-only features are decided from this.
 */
export async function getProfileOwnerAuthId(profileId: number): Promise<string | null> {
  const [row] = await db
    .select({ authId: users.authId })
    .from(profiles)
    .innerJoin(users, eq(profiles.userId, users.id))
    .where(eq(profiles.id, profileId))
    .limit(1);
  return row?.authId ?? null;
}

/** A profile's LinkedIn search filters; a field left out keeps its column default. */
export type ProfileSearchFilterInput = Partial<ProfileSearchFilters>;

export interface CreateProfileInput extends ProfileSearchFilterInput {
  userId: number;
  name: string;
  keywords?: string[];
  location?: string | null;
  additionalContext?: string | null;
}

export interface UpdateProfileInput extends ProfileSearchFilterInput {
  name?: string;
  keywords?: string[];
  location?: string | null;
  additionalContext?: string | null;
}

/** The search filters `input` sets, without the ones it leaves out. */
function searchFilterValues(
  input: ProfileSearchFilterInput,
): Partial<Pick<typeof profiles.$inferInsert, keyof ProfileSearchFilterInput>> {
  const values: Partial<Pick<typeof profiles.$inferInsert, keyof ProfileSearchFilterInput>> = {};
  if (input.datePosted !== undefined) values.datePosted = input.datePosted;
  if (input.experienceLevels !== undefined) values.experienceLevels = input.experienceLevels;
  if (input.jobTypes !== undefined) values.jobTypes = input.jobTypes;
  if (input.workplaceTypes !== undefined) values.workplaceTypes = input.workplaceTypes;
  if (input.verifiedOnly !== undefined) values.verifiedOnly = input.verifiedOnly;
  return values;
}

export async function getAllProfiles(): Promise<Profile[]> {
  return await db.select().from(profiles).orderBy(asc(profiles.id));
}

export async function getProfileById(id: number): Promise<Profile | null> {
  const [profile] = await db.select().from(profiles).where(eq(profiles.id, id));
  return profile ?? null;
}

export async function getProfileByName(name: string): Promise<Profile | null> {
  const [profile] = await db.select().from(profiles).where(eq(profiles.name, name));
  return profile ?? null;
}

/** Profiles belonging to a specific user. */
export async function getProfilesForUser(userId: number): Promise<Profile[]> {
  return await db
    .select()
    .from(profiles)
    .where(eq(profiles.userId, userId))
    .orderBy(asc(profiles.id));
}

/**
 * A profile owned by the given user.
 *
 * Every read of another user's profile goes through this, so a caller cannot
 * reach a profile by guessing its id.
 */
export async function getProfileForUser(
  id: number,
  userId: number,
): Promise<Profile | null> {
  const [profile] = await db
    .select()
    .from(profiles)
    .where(and(eq(profiles.id, id), eq(profiles.userId, userId)));
  return profile ?? null;
}

export async function createProfile(input: CreateProfileInput): Promise<Profile> {
  const [profile] = await db
    .insert(profiles)
    .values({
      userId: input.userId,
      name: input.name,
      keywords: input.keywords ?? [],
      location: input.location ?? null,
      additionalContext: input.additionalContext ?? null,
      ...searchFilterValues(input),
    })
    .returning();

  if (!profile) {
    throw new Error('Failed to create profile');
  }
  return profile;
}

export async function updateProfile(
  id: number,
  userId: number,
  input: UpdateProfileInput,
): Promise<Profile | null> {
  const updates: Partial<typeof profiles.$inferInsert> = {
    updatedAt: new Date(),
    ...searchFilterValues(input),
  };

  if (input.name !== undefined) updates.name = input.name;
  if (input.keywords !== undefined) updates.keywords = input.keywords;
  if (input.location !== undefined) updates.location = input.location;
  if (input.additionalContext !== undefined) {
    updates.additionalContext = input.additionalContext;
  }

  return await db.transaction(async (tx) => {
    const [profile] = await tx
      .update(profiles)
      .set(updates)
      .where(and(eq(profiles.id, id), eq(profiles.userId, userId)))
      .returning();
    if (!profile) return null;

    // A narrowed filter leaves matches the profile no longer wants (#355).
    if (input.experienceLevels !== undefined || input.jobTypes !== undefined) {
      await deleteExcludedMatches(tx, profile);
    }
    return profile;
  });
}

/**
 * Deletes the profile's matches whose job has a known seniority level or
 * employment type outside the profile's chosen values. This is the rule of
 * `matchesJobCriteria`: an unknown value and an empty choice keep the match.
 */
async function deleteExcludedMatches(
  tx: Pick<typeof db, 'delete'>,
  profile: Pick<Profile, 'id' | 'experienceLevels' | 'jobTypes'>,
): Promise<void> {
  const excluded = [];
  if (profile.experienceLevels.length > 0) {
    excluded.push(
      and(
        isNotNull(jobs.seniorityLevel),
        notInArray(jobs.seniorityLevel, profile.experienceLevels),
      ),
    );
  }
  if (profile.jobTypes.length > 0) {
    excluded.push(
      and(isNotNull(jobs.employmentType), notInArray(jobs.employmentType, profile.jobTypes)),
    );
  }
  if (excluded.length === 0) return;

  await tx
    .delete(profileJobs)
    .where(
      and(
        eq(profileJobs.profileId, profile.id),
        inArray(profileJobs.jobId, sql`(select ${jobs.id} from ${jobs} where ${or(...excluded)})`),
      ),
    );
}

export async function deleteProfile(id: number, userId: number): Promise<boolean> {
  const rows = await db
    .delete(profiles)
    .where(and(eq(profiles.id, id), eq(profiles.userId, userId)))
    .returning({ id: profiles.id });

  return rows.length > 0;
}

/** True when the profile belongs to the user. */
export async function profileBelongsToUser(id: number, userId: number): Promise<boolean> {
  const [row] = await db
    .select({ id: profiles.id })
    .from(profiles)
    .where(and(eq(profiles.id, id), eq(profiles.userId, userId)))
    .limit(1);
  return Boolean(row);
}

/** Counts the profiles owned by a user. Used by tests and diagnostics. */
export async function countProfilesForUser(userId: number): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(profiles)
    .where(eq(profiles.userId, userId));
  return row?.count ?? 0;
}
