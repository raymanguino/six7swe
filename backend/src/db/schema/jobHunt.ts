import {
  pgTable,
  serial,
  varchar,
  timestamp,
  integer,
  text,
  pgEnum,
  unique,
  uniqueIndex,
  index,
  jsonb,
  boolean,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import {
  DATE_POSTED_VALUES,
  DEFAULT_DATE_POSTED,
  DEFAULT_PROFILE_SEARCH_FILTERS,
  PROFILE_DATE_POSTED_VALUES,
  type ExperienceLevel,
  type JobType,
  type WorkplaceType,
} from '../../domain/jobHunt/searchFilters';

// ============================================================
// JOB-HUNTER PRODUCT SCHEMA
//
// Tables owned by the job-search product: users, per-search profiles,
// scraped job postings, matches and refresh progress.
// These are independent of the public portfolio site; see ./portfolio.ts
// for the portfolio owner's public profile.
// ============================================================

export const jobSourceEnum = pgEnum('job_source', [
  'LINKEDIN',
  'INDEED',
  'GLASSDOOR',
  'COMPANY_WEBSITE',
  'OTHER',
]);

export const refreshUpdateStatusEnum = pgEnum('refresh_update_status', [
  'PENDING',
  'IN_PROGRESS',
  'COMPLETED',
  'FAILED',
]);

/** What a `refresh_status` row records: a LinkedIn refresh, or a rescore of stored matches. */
export const refreshKindEnum = pgEnum('refresh_kind', ['REFRESH', 'RESCORE']);

export const refreshUpdateStatusStepEnum = pgEnum('refresh_update_status_step', [
  'PENDING',
  'FETCHING_JOBS',
  'FILTERING_JOBS',
]);

/** The date range a profile used to store; unused, dropped next (#369). */
export const profileDatePostedEnum = pgEnum('profile_date_posted', PROFILE_DATE_POSTED_VALUES);

/** How far back one refresh searches, chosen per run (`domain/jobHunt/searchFilters.ts`, #368). */
export const refreshDatePostedEnum = pgEnum('refresh_date_posted', DATE_POSTED_VALUES);

export const matchBandEnum = pgEnum('match_band', [
  'LOW',
  'MEDIUM',
  'HIGH',
  'TOP',
]);

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  // Nullable: an authenticated identity may carry no email claim. Postgres
  // treats NULLs as distinct in a unique index, so several email-less users
  // can coexist. `auth_id` is the real identity key; the email is an
  // attribute that may be missing.
  email: varchar('email', { length: 255 }).unique(),
  /** External auth provider id (Supabase auth user id). */
  authId: varchar('auth_id', { length: 255 }).unique(),
  createdAt: timestamp('created_at').defaultNow(),
  updatedAt: timestamp('updated_at').defaultNow(),
});

export const profiles = pgTable('profiles', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  name: varchar('name', { length: 255 }).notNull(),
  keywords: varchar('keywords', { length: 255 }).array(),
  location: varchar('location', { length: 255 }),
  additionalContext: text('additional_context'),
  // The candidate's background is no longer pasted into each profile: matches
  // are scored against the owner's knowledge base (see
  // services/jobHunt/candidateContext.ts), so `resume` was dropped.
  //
  // LinkedIn search filters (#316). The defaults are the filters every search
  // used before they were configurable, so an existing profile searches as it
  // did. The allowed values are in domain/jobHunt/searchFilters.ts; an empty
  // array leaves that filter out. None of them reaches LinkedIn:
  // experience_levels and job_types filter the scraped jobs (#350), and
  // workplace_types and verified_only are stored and not applied (#340). The
  // date range is chosen per run, on refresh_status (#368); date_posted is
  // no longer read and is dropped next (#369).
  datePosted: profileDatePostedEnum('date_posted')
    .notNull()
    .default(DEFAULT_PROFILE_SEARCH_FILTERS.datePosted),
  experienceLevels: varchar('experience_levels', { length: 8 })
    .array()
    .$type<ExperienceLevel[]>()
    .notNull()
    .default([...DEFAULT_PROFILE_SEARCH_FILTERS.experienceLevels]),
  jobTypes: varchar('job_types', { length: 8 })
    .array()
    .$type<JobType[]>()
    .notNull()
    .default([...DEFAULT_PROFILE_SEARCH_FILTERS.jobTypes]),
  workplaceTypes: varchar('workplace_types', { length: 8 })
    .array()
    .$type<WorkplaceType[]>()
    .notNull()
    .default([...DEFAULT_PROFILE_SEARCH_FILTERS.workplaceTypes]),
  verifiedOnly: boolean('verified_only')
    .notNull()
    .default(DEFAULT_PROFILE_SEARCH_FILTERS.verifiedOnly),
  createdAt: timestamp('created_at').defaultNow(),
  updatedAt: timestamp('updated_at').defaultNow(),
}, (table) => ({
  userNameUnique: unique().on(table.userId, table.name),
}));

/**
 * A user's names for LinkedIn geoIds (#361), shown in place of the numeric id
 * a profile's `location` holds. Display only: `profiles.location` stays the
 * geoId and has no foreign key here, so renaming or deleting a name never
 * touches a profile or its search. Each user has their own list.
 */
export const geoLocations = pgTable('geo_locations', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  geoId: varchar('geo_id', { length: 255 }).notNull(),
  name: varchar('name', { length: 255 }).notNull(),
  createdAt: timestamp('created_at').defaultNow(),
  updatedAt: timestamp('updated_at').defaultNow(),
}, (table) => ({
  // Named so a unique violation tells which of the two a write repeated
  // (`db/api/geoLocation.ts`).
  userGeoIdUnique: unique('geo_locations_user_geo_id_unique').on(table.userId, table.geoId),
  userNameUnique: unique('geo_locations_user_name_unique').on(table.userId, table.name),
}));

export const jobs = pgTable('jobs', {
  id: serial('id').primaryKey(),
  sourceId: jobSourceEnum('source_id').default('LINKEDIN'),
  sourceJobId: varchar('source_job_id', { length: 255 }).notNull(),
  link: varchar('link', { length: 512 }).notNull(),
  company: varchar('company', { length: 255 }).notNull(),
  position: varchar('position', { length: 255 }).notNull(),
  description: text('description').notNull(),
  // Location as displayed by the source (e.g. "Toronto, Ontario, Canada").
  location: varchar('location', { length: 255 }),
  // Raw relative label from the source (e.g. "2 days ago"), not a timestamp.
  datePosted: varchar('date_posted', { length: 64 }),
  hash: varchar('hash', { length: 64 }).notNull(),
  // The posting's requirements, extracted by a model call to serve as the
  // retrieval query when the description is longer than the query limit
  // (#294), and the `hash` they were extracted from. A rescrape that changes
  // `hash` leaves them mismatched, so the next scoring extracts again.
  requirements: text('requirements'),
  requirementsHash: varchar('requirements_hash', { length: 64 }),
  // The seniority level and employment type the job page lists (#350), as
  // the `f_E` / `f_JT` values a profile's filters use
  // (domain/jobHunt/jobCriteria.ts). Null when the page shows none, or
  // "Not Applicable": a refresh keeps a job whose value is unknown.
  seniorityLevel: varchar('seniority_level', { length: 8 }).$type<ExperienceLevel>(),
  employmentType: varchar('employment_type', { length: 8 }).$type<JobType>(),
  createdAt: timestamp('created_at').defaultNow(),
  updatedAt: timestamp('updated_at').defaultNow(),
}, (table) => ({
  sourceJobUnique: unique().on(table.sourceId, table.sourceJobId),
  sourceJobIdx: index('idx_jobs_source_job_lookup').on(table.sourceId, table.sourceJobId),
}));

export const refreshStatus = pgTable('refresh_status', {
  id: serial('id').primaryKey(),
  profileId: integer('profile_id')
    .notNull()
    .references(() => profiles.id, { onDelete: 'cascade' }),
  status: refreshUpdateStatusEnum('status').default('PENDING'),
  step: refreshUpdateStatusStepEnum('step').default('PENDING'),
  description: varchar('description', { length: 512 }),
  createdAt: timestamp('created_at').defaultNow(),
  updatedAt: timestamp('updated_at').defaultNow(),
  // The queue (#253). A PENDING row with no claim is queued; a claimed row is
  // being run by the process `claimed_by` names, which moves `heartbeat_at`
  // while it runs. Recovery fails a claim whose heartbeat has gone stale
  // (`db/api/refreshStatus.ts`), so a live run is never reaped.
  claimedBy: varchar('claimed_by', { length: 128 }),
  claimedAt: timestamp('claimed_at'),
  heartbeatAt: timestamp('heartbeat_at'),
  // The date range the refresh was asked for (#368): a preset, or `auto`,
  // which the worker resolves when it starts the run. Rescores ignore it.
  requestedDatePosted: refreshDatePostedEnum('requested_date_posted')
    .notNull()
    .default(DEFAULT_DATE_POSTED),
  // The `f_TPR` window, in seconds, a search run asked LinkedIn for (#316),
  // resolved from `requested_date_posted`. Set when a refresh starts its
  // search; null on rescores, which search nothing, and on runs from before it
  // was recorded. An `auto` run reaches back to the start of the profile's
  // latest COMPLETED row that has one.
  searchWindowSeconds: integer('search_window_seconds'),
  // Whether the row is a refresh or a rescore (#331). `search_window_seconds`
  // cannot tell them apart: it is also null on a refresh that is still queued
  // or failed before its search.
  kind: refreshKindEnum('kind').notNull().default('REFRESH'),
}, (table) => ({
  // At most one refresh may be active for a profile at a time.
  //
  // The application also checks for an active refresh before starting one,
  // but that check and the insert are separate statements, so two concurrent
  // requests can both observe "no active refresh" and both insert. This
  // partial unique index makes the database the authority: the second insert
  // fails with a unique violation instead of creating a duplicate run.
  //
  // It is partial so that finished rows (COMPLETED / FAILED) never block a
  // later refresh, and so the full history of past refreshes is kept.
  activeProfileUnique: uniqueIndex('refresh_status_active_profile_unique')
    .on(table.profileId)
    .where(sql`${table.status} in ('PENDING', 'IN_PROGRESS')`),
  // The per-profile lookups (last completed search, latest and active refresh)
  // filter by profile and read the newest id.
  profileIdIdx: index('refresh_status_profile_id_idx').on(table.profileId, table.id),
  // The claim reads the oldest queued row.
  queuedIdx: index('refresh_status_queued_idx')
    .on(table.id)
    .where(sql`${table.status} = 'PENDING' and ${table.claimedAt} is null`),
}));

/** A knowledge document cited as evidence for a match. */
export interface MatchEvidence {
  documentId: string;
  filename: string;
}

export const profileJobs = pgTable('profile_jobs', {
  id: serial('id').primaryKey(),
  profileId: integer('profile_id')
    .notNull()
    .references(() => profiles.id, { onDelete: 'cascade' }),
  jobId: integer('job_id')
    .notNull()
    .references(() => jobs.id, { onDelete: 'cascade' }),
  jobHash: varchar('job_hash', { length: 64 }).notNull(),
  score: integer('score'),
  band: matchBandEnum('band'),
  explanation: text('explanation'),
  firstSkillMatch: text('first_skill_match'),
  secondSkillMatch: text('second_skill_match'),
  thirdSkillMatch: text('third_skill_match'),
  summary: text('summary'),
  // The knowledge corpus version (`corpus_version` in the knowledge service)
  // this match was scored against. Null when it was scored without the
  // knowledge base. A match whose version differs from the current one is
  // stale and is rescored (domain/jobHunt/filtering.ts).
  knowledgeVersion: integer('knowledge_version'),
  // The documents whose chunks were retrieved as background for this match.
  evidence: jsonb('evidence').$type<MatchEvidence[]>().notNull().default([]),
  createdAt: timestamp('created_at').defaultNow(),
  updatedAt: timestamp('updated_at').defaultNow(),
}, (table) => ({
  profileJobUnique: unique().on(table.profileId, table.jobId),
}));

// ============================================================
// TYPE EXPORTS
// ============================================================

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

export type Profile = typeof profiles.$inferSelect;
export type InsertProfile = typeof profiles.$inferInsert;

export type GeoLocation = typeof geoLocations.$inferSelect;
export type InsertGeoLocation = typeof geoLocations.$inferInsert;

export type Job = typeof jobs.$inferSelect;
export type InsertJob = typeof jobs.$inferInsert;

export type RefreshStatus = typeof refreshStatus.$inferSelect;
export type InsertRefreshStatus = typeof refreshStatus.$inferInsert;

export type ProfileJob = typeof profileJobs.$inferSelect;
export type InsertProfileJob = typeof profileJobs.$inferInsert;

export type JobSource = (typeof jobSourceEnum.enumValues)[number];
export type RefreshKind = (typeof refreshKindEnum.enumValues)[number];
export type RefreshUpdateStatus = (typeof refreshUpdateStatusEnum.enumValues)[number];
export type RefreshUpdateStatusStep = (typeof refreshUpdateStatusStepEnum.enumValues)[number];
export type MatchBand = (typeof matchBandEnum.enumValues)[number];
