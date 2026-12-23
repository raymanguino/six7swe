# Job hunter

The signed-in tool under `/hunter/*` (API: `/job-hunt/*`). A refresh scrapes LinkedIn's logged-out search for a profile's keywords and geoId and scores each posting against the profile. LinkedIn honours only the date filter (`f_TPR`). The first page comes from the guest endpoint behind "See more jobs", then up to `LINKEDIN_MAX_EXTRA_BATCHES` more batches load (default 5, ceiling 24; production sets 24, about 250 results); see [linkedin-logged-out-filters.md](./linkedin-logged-out-filters.md); the `/hunter` pages are in the [frontend routes](./architecture.md#frontend).

## Refresh pipeline

```mermaid
sequenceDiagram
  participant C as Client
  participant A as API
  participant W as Scraper worker
  participant F as LinkedIn fetcher (Puppeteer)
  participant K as Knowledge service
  participant D as PostgreSQL

  C->>A: POST /job-hunt/profiles/:id/jobs/refresh {datePosted?}
  A->>D: queue refresh_status row (PENDING, unclaimed)
  A-->>C: 202 {refreshStatusId}
  W->>D: claim the oldest queued row (for update skip locked)
  W->>W: resolve the search window, start heartbeats
  W->>K: /version, then the overall background
  W->>F: search, then each posting page
  loop each batch of 3 postings (awaited)
    F->>W: batch
    W->>D: store the jobs
    W->>W: drop excluded jobs, select jobs to score
    W->>K: retrieve(job title + description) per job
    W->>D: store the matches
  end
  W->>D: prune excluded matches, mark COMPLETED
  C->>A: GET /job-hunt/profiles/:id/jobs/refresh/:refreshId
```

The batch callback is awaited, so `COMPLETED` follows the last stored batch; any failure marks the run `FAILED` (`services/jobHunt/jobRefreshService.ts`).

## The queue and the scraper worker

`refresh_status` is the queue (`services/jobHunt/refreshQueue.ts`). `enqueue` checks the profile and its geoId, then inserts a `PENDING` row with no claim. A partial unique index allows one active (`PENDING` or `IN_PROGRESS`) row per profile; a second request gets 409. With no worker running, a row stays "Queued; waiting for the job worker to start it." until recovery fails it.

- **Only the worker runs refreshes and launches Chrome** (`backend/src/worker.ts`, `services/jobHunt/refreshWorker.ts`); `src/__tests__/apiImportGraph.test.ts` fails if the API imports puppeteer.
- **One run at a time.** Each tick first asks the scheduler, at most every 5 minutes, whether a profile in `JOB_REFRESH_PROFILE_IDS` is due (its latest run, rescores included, is older than `JOB_REFRESH_INTERVAL_HOURS`, default 24) and queues it. It then claims the oldest queued row and awaits the run. An idle worker polls every 5 s.
- **`pnpm jobs:refresh -- --profile <id> [--wait]`** queues too; `--wait` reports a row no worker picked up within 2 minutes.
- **Claims and heartbeats.** A claim records `claimed_by` and `claimed_at`. The run moves `heartbeat_at` every minute and writes its row only while it holds the claim; once the row is no longer its own, it stops at its next checkpoint. A fetch in progress is not interrupted; its results are dropped when it reports them.
- **Stale-claim recovery** (`staleRefreshReaper.ts`) runs at API and worker startup and every 5 minutes. It fails a claimed row whose heartbeat is older than `JOB_REFRESH_STALE_MINUTES` (default 30, at least 3), and a queued (unclaimed) row with "No job worker started this refresh" once it is an hour old (or twice the stale window, if longer) and no refresh run, finished or not, has heartbeaten within that time. A row waiting behind other refreshes therefore stays queued; rescores do not count, as the API runs them.
- **Shutdown.** On SIGTERM or SIGINT the worker claims nothing more (a row claimed mid-shutdown is released). The run in progress gets 20 s, then is failed under its claim, freeing its profile at once.

## Rescores

`POST /job-hunt/profiles/:id/jobs/rescore` runs in the API (no Chrome). It prunes excluded matches and answers 204 when none is stale; otherwise it inserts a `RESCORE` row (`refresh_status.kind`) claimed by the API process, answers 202 and rescores from the stored postings. It answers 404 for an unknown profile, 409 while a run is active, and 503 when the profile has no knowledge-backed scoring or the service is unreachable.

## Date range per run

The refresh body's optional `datePosted` is `auto` (default), `24h`, `2d`, `3d`, `4d`, `week` or `month` (anything else is a 400), stored in `refresh_status.requested_date_posted`. The worker resolves it to seconds when the run starts (`domain/jobHunt/searchFilters.ts`) and writes `search_window_seconds`; LinkedIn receives it as `f_TPR=r<seconds>`.

- **Auto** reaches back to the start of the profile's last completed search (`claimed_at`, else `created_at`) plus an hour of overlap, at most a week (a week when there is none), measured from the run's actual start.
- Only completed refresh runs, presets included, count as a last search. Scheduled refreshes and `pnpm jobs:refresh` always use Auto.
- `GET /job-hunt/profiles/:id` returns `searchWindow`: what Auto would search now.

## Criteria filtering and pruning

Logged-out search ignores experience level and employment type, so they apply after the scrape. The worker reads each posting page's "Seniority level" and "Employment type", stores them on `jobs.seniority_level` / `jobs.employment_type` as `f_E` / `f_JT` values, and scores a job only when its known values are among the profile's `experience_levels` / `job_types` (`domain/jobHunt/jobCriteria.ts`). A value the page omits or shows as "Not Applicable" is unknown and never drops a job; nor does an empty profile choice.

Matches the profile's filters now exclude are deleted (`pruneExcludedMatches` in `db/api/profileJob.ts`): in the same transaction when a profile update sets either filter, at the end of every refresh that completes, and before a rescore. The last two read the profile as it is then. `workplace_types` and `verified_only` are stored and accepted by the API but not applied.

## Named geoIds

A profile's `location` is a numeric LinkedIn geoId (`domain/jobHunt/jobs.ts`), required to refresh. Each user can name geoIds in `geo_locations` (`/job-hunt/geo-locations`, CRUD; a repeated geoId or name answers 409). Names are display only: `profiles.location` keeps the geoId, so renaming or deleting a name changes no search.

## Scoring

Jobs go through the canonical matcher (`services/ai/jobMatch.ts`), three at a time. A scored job is skipped unless its content hash changed or its score is stale (`selectJobsToScore` in `domain/jobHunt/filtering.ts`). The score maps to a band (`LOW`, `MEDIUM`, `HIGH`, `TOP`; `domain/jobHunt/score.ts`).

- **Knowledge-backed scoring is owner-only.** It applies only to profiles whose user's `auth_id` is `OWNER_AUTH_ID` (read from the profile's user row, so scheduled runs are gated too). Other profiles, and all of them without `KNOWLEDGE_URL` / `KNOWLEDGE_SERVICE_KEY`, are scored on their own fields with `knowledge_version` null; `GET /job-hunt/knowledge` answers `{ configured: false }`.
- **Background.** For the owner, each job is scored against an overall background (one fixed retrieval, cached by corpus version) plus chunks retrieved with the job title and description (`services/jobHunt/knowledgeSource.ts`, `profileContext.ts`). A long posting is searched by its extracted requirements, stored on `jobs.requirements` with their `requirements_hash` ([rag-pipeline.md](./rag-pipeline.md)).
- **Staleness.** A match records the corpus version (`profile_jobs.knowledge_version`) and its source documents (`evidence`). A match on an older version is stale (`isScoreStale`): a refresh that fetches the job again rescores it, and a rescore does without scraping. A run that could not read the overall background, and a long posting scored on the plain cut because its requirements extraction failed, store no version, so those rows stay stale.
- **Untrusted input.** Postings, profile notes and retrieved background are fenced in tags; the matcher must never quote the background verbatim.

## Data model

`backend/src/db/schema/jobHunt.ts` defines the tables. Every foreign key cascades on delete.

| Table | Holds | Unique on |
|---|---|---|
| `users` | `name`, `email` (nullable: a token may carry none), `auth_id` (the Supabase subject, the identity key) | `email`; `auth_id` |
| `profiles` | A search: `name`, `keywords`, `location` (geoId), `additional_context`, and the filters `experience_levels`, `job_types`, `workplace_types`, `verified_only` | `user_id`, `name` |
| `geo_locations` | A user's names for geoIds: `geo_id`, `name` | `user_id`, `geo_id`; `user_id`, `name` |
| `jobs` | A posting: `source_id`, `source_job_id`, `link`, `company`, `position`, `description`, `location`, `date_posted` (the source's relative label), `hash` (change detection), `seniority_level`, `employment_type`, `requirements` and `requirements_hash` | `source_id`, `source_job_id` |
| `profile_jobs` | A match: `job_hash` (the job's hash when scored), `score` (0-100), `band`, `explanation`, `summary`, three skill matches, `knowledge_version`, `evidence` | `profile_id`, `job_id` |
| `refresh_status` | A run: `kind` (`REFRESH`, `RESCORE`), `status` (`PENDING`, `IN_PROGRESS`, `COMPLETED`, `FAILED`), `step`, `description`, `claimed_by`, `claimed_at`, `heartbeat_at`, `requested_date_posted`, `search_window_seconds` (null on rescores) | One active row per `profile_id` |

## Matches

`GET /job-hunt/profiles/:id/jobs` lists matches best score first, unscored last, newest first among equal scores.
