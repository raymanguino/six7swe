/** Shared types for the job-hunter UI, mirroring the API responses. */

export type MatchBand = 'LOW' | 'MEDIUM' | 'HIGH' | 'TOP';

export type RefreshStatus = 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'FAILED';

export type RefreshKind = 'REFRESH' | 'RESCORE';

export type RefreshStep = 'PENDING' | 'FETCHING_JOBS' | 'FILTERING_JOBS';

/** How far back a profile's search reaches; mirrors the backend's `DatePosted`. */
export type DatePosted = '24h' | 'week' | 'month' | 'since_last';
/** LinkedIn `f_E`: 1 internship, 2 entry, 3 associate, 4 mid-senior, 5 director, 6 executive. */
export type ExperienceLevel = '1' | '2' | '3' | '4' | '5' | '6';
/** LinkedIn `f_JT`: full-time, part-time, contract, temporary, internship, volunteer, other. */
export type JobType = 'F' | 'P' | 'C' | 'T' | 'I' | 'V' | 'O';

/**
 * The search filters the UI edits. LinkedIn's logged-out search honours only
 * the date (#340). Experience level and employment type are applied after
 * scraping, from each job page (#350). Workplace type and verified are not
 * offered; the API still stores them.
 */
export interface ProfileSearchFilters {
  datePosted: DatePosted;
  experienceLevels: ExperienceLevel[];
  jobTypes: JobType[];
}

export interface SearchProfile extends ProfileSearchFilters {
  id: number;
  userId: number;
  name: string;
  keywords: string[];
  location: string | null;
  additionalContext: string | null;
}

/**
 * `GET /job-hunt/profiles/:id`: the window the next search uses. Null when the
 * backend could not work it out; `lastSearch` is set only for "since last
 * search" with a completed earlier run.
 */
export interface SearchWindow {
  datePosted: DatePosted;
  seconds: number;
  lastSearch: { startedAt: string; windowSeconds: number } | null;
}

export interface ProfileJob {
  id: number;
  profileId: number;
  jobId: number;
  jobHash: string;
  score: number | null;
  band: MatchBand | null;
  explanation: string | null;
  firstSkillMatch: string | null;
  secondSkillMatch: string | null;
  thirdSkillMatch: string | null;
  summary: string | null;
  /** The knowledge corpus version the match was scored against; null when none was used. */
  knowledgeVersion: number | null;
  /** The knowledge documents retrieved as background for the match. */
  evidence: MatchEvidence[];
  /** Scored against an older version of the knowledge base than the current one. */
  stale: boolean;
}

export interface MatchEvidence {
  documentId: string;
  filename: string;
}

/**
 * `GET /job-hunt/profiles/:id/jobs`: where the knowledge base stands for these
 * matches. Only the knowledge owner gets the details; everyone else, and
 * everyone when the service is off, gets `{ configured: false }`.
 */
export type MatchKnowledgeState =
  | { configured: false }
  | {
      configured: true;
      /** The current corpus version; null when unknown. */
      version: number | null;
      staleCount: number;
    };

/** `GET /job-hunt/knowledge`: what matches are scored against (owner only). */
export type KnowledgeStatus =
  | { configured: false }
  | {
      configured: true;
      version: number | null;
      /** Ready documents; null when the backend cannot list them. */
      documentCount: number | null;
      /** When the newest ready document last changed. */
      updatedAt: string | null;
    };

export interface Job {
  id: number;
  sourceId: string;
  sourceJobId: string;
  link: string;
  company: string;
  position: string;
  description: string;
  location: string | null;
  datePosted: string | null;
  /** The seniority level the posting lists, as an `f_E` value; null when it shows none. */
  seniorityLevel: ExperienceLevel | null;
  /** The employment type the posting lists, as an `f_JT` value; null when it shows none. */
  employmentType: JobType | null;
}

export interface RefreshStatusRow {
  id: number;
  profileId: number;
  kind: RefreshKind;
  status: RefreshStatus;
  step: RefreshStep;
  description: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}
