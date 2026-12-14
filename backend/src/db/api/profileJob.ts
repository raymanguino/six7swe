import { and, asc, desc, eq, inArray, isNotNull, notInArray, or, sql } from 'drizzle-orm';
import { db } from '../index';
import type { ExperienceLevel, JobType } from '../../domain/jobHunt/searchFilters';
import {
  profileJobs,
  jobs,
  type Profile,
  type ProfileJob,
  type MatchBand,
  type MatchEvidence,
} from '../schema/jobHunt';

export interface ProfileJobService {
  getProfileJobs(profileId: number): Promise<ProfileJob[]>;
  getProfileJobById(profileJobId: number): Promise<ProfileJob | null>;
  bulkInsertProfileJobs(items: InsertProfileJobInput[]): Promise<ProfileJob[]>;
  getJobsForProfile(profileId: number): Promise<ProfileJobWithDetails[]>;
  getMatchKeysForProfile(profileId: number): Promise<MatchKey[]>;
  pruneExcludedMatches(
    profile: Pick<Profile, 'id' | 'experienceLevels' | 'jobTypes'>,
  ): Promise<void>;
}

/** What deciding whether a match needs (re)scoring reads, and nothing more. */
export interface MatchKey {
  jobId: number;
  jobHash: string;
  knowledgeVersion: number | null;
}

/** The scoring keys of a profile's matches. */
export async function getMatchKeysForProfile(profileId: number): Promise<MatchKey[]> {
  return await db
    .select({
      jobId: profileJobs.jobId,
      jobHash: profileJobs.jobHash,
      knowledgeVersion: profileJobs.knowledgeVersion,
    })
    .from(profileJobs)
    .where(eq(profileJobs.profileId, profileId))
    .orderBy(asc(profileJobs.id));
}

/**
 * Deletes the profile's matches whose job has a known seniority level or
 * employment type outside the profile's chosen values. This is the rule of
 * `matchesJobCriteria`: an unknown value and an empty choice keep the match.
 */
export async function deleteExcludedMatches(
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

/** Deletes the profile's matches its current filters exclude (#355). */
export async function pruneExcludedMatches(
  profile: Pick<Profile, 'id' | 'experienceLevels' | 'jobTypes'>,
): Promise<void> {
  await deleteExcludedMatches(db, profile);
}

export interface InsertProfileJobInput {
  profile_id: number;
  job_id: number;
  job_hash: string;
  /** Match score, 0-100. */
  score?: number | null;
  /** Band derived from the score. */
  band?: MatchBand | null;
  explanation?: string | null;
  first_skill_match?: string | null;
  second_skill_match?: string | null;
  third_skill_match?: string | null;
  summary?: string | null;
  /** The knowledge corpus version the match was scored against; null when none was used. */
  knowledge_version?: number | null;
  /** The documents retrieved as background for the match. */
  evidence?: MatchEvidence[];
}

export async function getProfileJobs(profileId: number): Promise<ProfileJob[]> {
  return await db
    .select()
    .from(profileJobs)
    .where(eq(profileJobs.profileId, profileId))
    .orderBy(asc(profileJobs.id));
}

export async function getProfileJobById(
  profileJobId: number
): Promise<ProfileJob | null> {
  const [pj] = await db
    .select()
    .from(profileJobs)
    .where(eq(profileJobs.id, profileJobId));
  return pj ?? null;
}

export async function bulkInsertProfileJobs(
  items: InsertProfileJobInput[]
): Promise<ProfileJob[]> {
  if (items.length === 0) {
    return [];
  }

  const values = items.map((item) => ({
    profileId: item.profile_id,
    jobId: item.job_id,
    jobHash: item.job_hash,
    score: item.score ?? null,
    band: item.band ?? null,
    explanation: item.explanation ?? null,
    firstSkillMatch: item.first_skill_match ?? null,
    secondSkillMatch: item.second_skill_match ?? null,
    thirdSkillMatch: item.third_skill_match ?? null,
    summary: item.summary ?? null,
    knowledgeVersion: item.knowledge_version ?? null,
    evidence: item.evidence ?? [],
  }));

  return await db
    .insert(profileJobs)
    .values(values)
    .onConflictDoUpdate({
      target: [profileJobs.profileId, profileJobs.jobId],
      set: {
        jobHash: sql`excluded.job_hash`,
        score: sql`excluded.score`,
        band: sql`excluded.band`,
        explanation: sql`excluded.explanation`,
        firstSkillMatch: sql`excluded.first_skill_match`,
        secondSkillMatch: sql`excluded.second_skill_match`,
        thirdSkillMatch: sql`excluded.third_skill_match`,
        summary: sql`excluded.summary`,
        knowledgeVersion: sql`excluded.knowledge_version`,
        evidence: sql`excluded.evidence`,
        updatedAt: new Date(),
      },
    })
    .returning();
}

export interface ProfileJobWithDetails extends ProfileJob {
  job: {
    id: number;
    sourceId: string | null;
    sourceJobId: string;
    link: string;
    company: string;
    position: string;
    location: string | null;
    datePosted: string | null;
    /** LinkedIn `f_E` value the posting lists; null when it shows none (#350). */
    seniorityLevel: ExperienceLevel | null;
    /** LinkedIn `f_JT` value the posting lists; null when it shows none (#350). */
    employmentType: JobType | null;
  };
}

/**
 * Matches for a profile, with the job posting they refer to.
 *
 * The job details are joined in because a match row on its own says nothing
 * about which job was scored. Only what the match list shows is joined: the
 * posting's full description stays out of the listing.
 */
export async function getJobsForProfile(
  profileId: number
): Promise<ProfileJobWithDetails[]> {
  return await db
    .select({
      id: profileJobs.id,
      profileId: profileJobs.profileId,
      jobId: profileJobs.jobId,
      jobHash: profileJobs.jobHash,
      score: profileJobs.score,
      band: profileJobs.band,
      explanation: profileJobs.explanation,
      firstSkillMatch: profileJobs.firstSkillMatch,
      secondSkillMatch: profileJobs.secondSkillMatch,
      thirdSkillMatch: profileJobs.thirdSkillMatch,
      summary: profileJobs.summary,
      knowledgeVersion: profileJobs.knowledgeVersion,
      evidence: profileJobs.evidence,
      createdAt: profileJobs.createdAt,
      updatedAt: profileJobs.updatedAt,
      job: {
        id: jobs.id,
        sourceId: jobs.sourceId,
        sourceJobId: jobs.sourceJobId,
        link: jobs.link,
        company: jobs.company,
        position: jobs.position,
        location: jobs.location,
        datePosted: jobs.datePosted,
        seniorityLevel: jobs.seniorityLevel,
        employmentType: jobs.employmentType,
      },
    })
    .from(profileJobs)
    .innerJoin(jobs, eq(profileJobs.jobId, jobs.id))
    .where(eq(profileJobs.profileId, profileId))
    // Best match first; unscored matches last; among equal scores, the newest match first.
    .orderBy(sql`${profileJobs.score} desc nulls last`, desc(profileJobs.id));
}
