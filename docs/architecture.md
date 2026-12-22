# System Architecture

Six7SWE contains **two products** that share one backend process and one AI
client, but are kept apart by an explicit boundary. Only the job hunter has
PostgreSQL tables; the portfolio's background comes from the knowledge service.

- **Portfolio** — the public personal site and its AI assistant. Read-only for
  visitors, no authentication.
- **Job Hunter** — a signed-in tool for scraping job postings and scoring them
  against search profiles. Everything it exposes lives under `/job-hunt/*` and
  requires authentication.

Both use the MiniMax client, the knowledge-service clients and the long-posting
requirements extraction (`services/ai/roleRequirements.ts`); schema, routes and
tables are product-specific.

## High-Level Overview

```mermaid
flowchart TB
  subgraph Browser["Browser"]
    UI["Portfolio SPA (Vite)"]
    Chat["ChatAssistant widget"]
    Hunter["/hunter pages (signed in)"]
  end

  subgraph Backend["Backend (Fastify, Node.js)"]
    Fastify["Fastify HTTP Server\nbackend/src/index.ts"]
    Auth["Auth plugin\nJWT -> request context user"]
    Routes["Route modules\nbackend/src/routes"]
    Guard["Access guard\nprivate by default"]
  end

  subgraph Portfolio["Portfolio product"]
    PRoutes["routes/portfolio.ts"]
    PSvc["services/ai/\nchat, fitcheck"]
    PContext["data/chatContext.ts\nretrieval"]
  end

  subgraph Hunter["Job Hunter product"]
    HRoutes["routes/jobHunt.ts"]
    HService["services/jobHunt/\njobRefreshService"]
    HMatch["services/ai/\njobMatch"]
    HWorker["worker.ts\nscraper worker"]
    HFetcher["services/jobFetchers/\nPuppeteer"]
    HDomain["domain/jobHunt/\nscore, refresh, filtering, jobs"]
  end

  subgraph Data["Data Layer"]
    DB[("PostgreSQL")]
    Drizzle["Drizzle ORM\nbackend/src/db"]
  end

  subgraph AI["AI"]
    MiniMax["MiniMax client\nservices/minimaxService.ts"]
  end

  Knowledge["Knowledge service\nretrieval, /version, resume PDF"]

  UI --> Fastify
  Chat --> Fastify
  Hunter --> Fastify
  Fastify --> Auth --> Guard --> Routes
  Routes --> Portfolio
  Routes --> Hunter
  PRoutes --> PSvc --> PContext --> Knowledge
  PSvc --> MiniMax
  HService --> HDomain
  HWorker --> HService
  HWorker -- "worker only" --> HFetcher
  HService --> HMatch --> MiniMax
  HService --> Knowledge
  HService --> Drizzle --> DB
```

## The boundary

The boundary is expressed in four places, and all four are checked by tests or
by the compiler.

| Boundary | Where |
|---|---|
| Database tables | `backend/src/db/schema/jobHunt.ts` only; the portfolio has none |
| HTTP surface | `/job-hunt/*` vs the public portfolio paths |
| Services | `backend/src/services/ai/` (shared) vs `backend/src/services/jobHunt/` and `backend/src/services/jobFetchers/` |
| Frontend | `/` (public) vs `/hunter/*` (signed in) |

The portfolio never touches the database, and no service is shared by both
products except the AI client, the knowledge-service clients and the
requirements extraction.

## Authentication & Authorization

Routes are **private by default**. Each route declares whether it is public via
the `public` route config (`backend/src/routes/access.ts`), and the guard in
`backend/src/index.ts` reads that flag off the registered route. Adding an
endpoint therefore cannot accidentally expose it.

```text
Authorization: Bearer <supabase access token>
        │
        ▼
plugins/auth.ts ──► verifies the JWT against the Supabase JWKS endpoint
        │
        ▼
requestContext user { id, email, authId }
        │
        ▼
routes/access.ts ──► private routes require a real user, else 401
```

The verified identity is linked to a local `users` row through
`users.auth_id`. The row is created on first sign-in. `users.id` stays a serial
because `profiles.user_id` references it.

Every job-hunter query that takes a profile id is scoped by the authenticated
user, so a caller cannot reach another user's profile by guessing an id.

The full security model (key separation, database lockdown, rate limits and the
tests that enforce them) is in [security.md](./security.md).

> `AUTH_DEV_BYPASS=true` impersonates the seeded user for local development.
> It is refused when `NODE_ENV=production`.

## Frontend

**Stack & location**

- **Framework**: React 19, React Router 7, TypeScript.
- **Bundler**: Vite.
- **Key files**:
  - `frontend/src/main.tsx` – bootstraps the React app.
  - `frontend/src/App.tsx` – routing; the public portfolio and the job-hunter.
  - `frontend/src/components/ChatAssistant.tsx` – floating chat widget.
  - `frontend/src/contexts/AuthContext.tsx` – Supabase session for the job-hunter.
  - `frontend/src/pages/hunter/` – the job-hunter pages.
  - `frontend/src/utils/api.ts` – API client; attaches the access token.

**Routing**

| Route | Rendering |
|---|---|
| `/` | Portfolio landing page, rendered from static content in `frontend/src/content/` (about, projects, skills, hobbies, fit check, contact) |
| `/work`, `/contacts` | Redirects into anchors on `/` |
| `/hunter/login` | Sign in |
| `/hunter/profiles` | Search profile list, with one form that creates a profile or, under `?edit=<id>`, edits one (search filters included) |
| `/hunter/profiles/:id` | Refresh controls and scored matches |
| `/hunter/profiles/:id/edit` | Redirects to `/hunter/profiles?edit=:id` |
| `/hunter/knowledge` | Knowledge base (owner only): upload, risk review, documents, text preview, "ask as a visitor" playground, eval set |

**API communication**

`apiRequest(endpoint, options)` builds the URL from `VITE_API_URL`, falling
back to the `/api` proxy prefix, and attaches the current access token when the
auth context has registered one.

## Backend

**Entry point** — `backend/src/index.ts`:

- Loads environment (`dotenv/config`).
- Creates a Fastify instance with pino logging and header redaction.
- Registers CORS, static file serving from `../public` under `/public/`, and
  `@fastify/request-context`.
- Registers the auth plugin, then the service plugins, then the routes.
- Registers a health check at `/` returning only allowlisted env values.
- Runs stale-refresh recovery on startup and every 5 minutes, then listens.
- Never loads puppeteer: it queues refreshes for the scraper worker
  (`backend/src/worker.ts`). `src/__tests__/apiImportGraph.test.ts` walks its
  import graph to keep it so.

**Route modules**

| Module | Routes |
|---|---|
| `routes/portfolio.ts` | `GET /resume` (the knowledge service's primary resume), `POST /chat`, `POST /fitcheck`, `POST /contact` (to `CONTACT_TO_EMAIL`), and the public MCP server (`routes/publicMcp.ts`) |
| `routes/jobHunt.ts` | `/job-hunt/jobs`, `/job-hunt/profiles` (CRUD), `/job-hunt/geo-locations` (CRUD), `/job-hunt/profiles/:id/jobs`, `.../jobs/refresh[/latest\|/:refreshId]`, `.../jobs/rescore`, `/job-hunt/knowledge`, `/job-hunt/users` |
| `routes/knowledge.ts` | `GET /knowledge/access`; owner only: `/knowledge/documents` (list, upload, get, text, findings, approve, primary, delete), `POST /knowledge/search`, `/knowledge/eval` |

**AI layer** — `backend/src/services/ai/`:

| Module | Purpose |
|---|---|
| `chat.ts` | Chat assistant, grounded in the chunks retrieved for each question |
| `fitcheck.ts` | First-person fit assessment, grounded in the chunks retrieved for the job description |
| `jobMatch.ts` | **The canonical matcher**, used by the job hunter. Profile-source agnostic. |
| `roleRequirements.ts` | A long posting's requirements, used as its retrieval query |
| `prReview.ts` | The QA agent's review call |

Prompts live in `backend/src/services/ai/prompts/`. `minimaxService.ts` is
transport only: it sends the request, parses the response and applies the
supplied Zod schema. A malformed model response is an error, never a
fabricated result.

**Public endpoints.** Chat, the fit check (newline-delimited JSON stages) and
the public MCP server (`POST /mcp/public`: `search_background` and
`get_resume_pdf`, no key) answer from knowledge-service retrieval. Their
consumers, rate limits and daily caps are in
[rag-pipeline.md](./rag-pipeline.md). Add the MCP server to Claude Code with:

```sh
claude mcp add --transport http ray-manguino https://mcp.ray-manguino.dev/mcp/public
```

## Data Layer

**Schema** — the job hunter's only:

| File | Tables |
|---|---|
| `db/schema/jobHunt.ts` | `users`, `profiles`, `geo_locations`, `jobs`, `profile_jobs`, `refresh_status` |

Enums: `job_source`, `refresh_update_status`, `refresh_update_status_step`,
`refresh_kind`, `refresh_date_posted`, `match_band`.

The schema is the source of truth: `pnpm --filter @six7swe/backend db:generate`
writes a migration from a change, and `db:migrate` applies it.

**Background caches** — every cache of the owner's background is keyed to the
knowledge corpus version (`/version`) and never busted in process, so every
replica picks a change up on its own: chat and fitcheck retrieval and `/resume`
within 30 s, the job hunter at the start of each run. See
[rag-pipeline.md](./rag-pipeline.md#caching).

## Knowledge Service

`knowledge/` is a separate deployable (Fastify, Drizzle, pgvector) and the only
source of the owner's background: resumes and supporting pdf, md and txt files,
held as embedded chunks behind a risk scan. It owns the `knowledge` and
`knowledge_migrations` schemas and never touches `public`. On Railway it is
private-network only; callers use the service key (retrieval, `/version`, the
resume PDF, example clicks) or the owner key (documents, search, the eval set).
The owner's Knowledge page goes through the backend's `/knowledge/*` proxy,
which requires `sub === OWNER_AUTH_ID` (403 otherwise) and forwards with the
owner key. The wire contract is `@six7swe/knowledge-types`
(`packages/knowledge-types`).

Ingestion, retrieval, the reranker, caching and the eval set are in
[rag-pipeline.md](./rag-pipeline.md), with the service's
[routes](./rag-pipeline.md#service-api); its settings, database and deploy steps
are in [deployment.md](./deployment.md#8-knowledge-service).

## Job Hunter

Search profiles, LinkedIn refreshes and scored matches. Refreshes are queued on
`refresh_status` and run one at a time by the scraper worker, the only process
that launches Chrome; rescores run in the API. Scoring uses the owner's
knowledge base for the owner's profiles only. The pipeline, the queue, the
date range, criteria filtering and scoring are in
[job-hunter.md](./job-hunter.md); how the scraper reads LinkedIn is in
[linkedin-logged-out-filters.md](./linkedin-logged-out-filters.md).

## Domain layer

`backend/src/domain/` holds the pure logic, with no IO and no framework
imports. `domain/jobHunt/`:

| Module | Purpose |
|---|---|
| `score.ts` | Score to band thresholds (`scoreBand`) |
| `refresh.ts` | Refresh status state machine |
| `filtering.ts` | Which jobs still need scoring (`selectJobsToScore`, `isScoreStale`) |
| `jobs.ts` | Search query construction and geoId validation |
| `identity.ts` | Which local row an authenticated subject maps to |
| `searchFilters.ts` | Filter values, defaults and the per-run search window |
| `jobCriteria.ts` | Parsing a posting's seniority level and employment type, and whether a profile keeps it |
| `geoLocations.ts` | The named-geoId conflict error |

`domain/qa/` holds the QA agent's diff budget, review and verdict logic, and
`domain/chatEval/` the `chat:eval` comparison.

## Environment & Configuration

| Variable | Scope | Purpose |
|---|---|---|
| `DATABASE_URL` | backend | PostgreSQL connection string (the job hunter's tables), as a runtime role that owns no table |
| `DATABASE_MIGRATION_URL` | backend (pre-deploy) | The table owner's connection, for `db:migrate`, `db:secure` and `db:reset` only; falls back to `DATABASE_URL`, and the start command strips it from the server |
| `DATABASE_WORKER_URL` | backend (pre-deploy) | The scraper worker role's connection; `db:secure` provisions the role from it. The job-worker's `DATABASE_URL` references it |
| `JOB_REFRESH_PROFILE_IDS`, `JOB_REFRESH_INTERVAL_HOURS` | job-worker | Profiles refreshed on schedule (comma-separated; empty: none) and how often (default 24) |
| `MINIMAX_API_KEY` | backend (job-worker and knowledge reference it) | AI provider key |
| `MINIMAX_API_KEY_SECONDARY` | backend (job-worker and knowledge reference it) | Optional key for one retry when the primary request gets HTTP 429 |
| `CORS_ORIGINS` | backend | Browser origins allowed to call the API; required in production |
| `RESEND_API_KEY` | backend | Contact form delivery |
| `RESEND_FROM_EMAIL` | backend | Sender address for outbound mail |
| `RESEND_FROM_NAME` | backend | Display name for the sender (optional) |
| `CONTACT_TO_EMAIL` | backend | Where contact form messages go (the form answers 503 without it) |
| `SUPABASE_URL` | backend (knowledge references it) | Auth provider; derives the JWKS endpoint |
| `SUPABASE_JWKS_URL` | backend | Explicit JWKS endpoint (optional) |
| `SUPABASE_JWT_SECRET` | backend | Legacy HS256 mode (optional) |
| `AUTH_DEV_BYPASS` | backend | Dev-only user impersonation |
| `LINKEDIN_MAX_EXTRA_BATCHES` | job-worker | Batches of LinkedIn results loaded after the first search page, through "See more jobs" (default 5, at most 24, about 250 jobs; the job-worker sets 24; 0: first page only). Loading also ends on an empty batch, a batch of already-seen jobs, or a sign-in wall |
| `JOB_REFRESH_STALE_MINUTES` | backend | Minutes without a heartbeat before a refresh is failed as abandoned (default 30, at least 3) |
| `OWNER_AUTH_ID` | backend (job-worker and knowledge reference it) | Supabase subject that owns the knowledge base |
| `KNOWLEDGE_URL` | backend | Knowledge service base URL, used by retrieval (chat, fitcheck, `/resume`, job hunter) and the owner proxy (private network on Railway); required in production |
| `KNOWLEDGE_SERVICE_KEY` | backend (job-worker and knowledge reference it) | Service credential for retrieval, `/version`, `/resume.pdf` and example clicks; required in production |
| `KNOWLEDGE_OWNER_KEY` | backend (the knowledge service references it) | Owner credential the backend proxy sends to the service |
| `PUBLIC_MCP_RATE_LIMIT_MAX`, `PUBLIC_MCP_RATE_LIMIT_WINDOW_MS` | backend | Public MCP requests per client per window (default 20 per 600000 ms) |
| `PUBLIC_MCP_DAILY_SEARCH_CAP`, `PUBLIC_MCP_CLIENT_DAILY_SEARCH_CAP` | backend | Public MCP `search_background` calls per UTC day, all clients and per client (default 500 and 50; per process) |
| `PUBLIC_MCP_DAILY_RECORD_CAP`, `PUBLIC_MCP_CLIENT_DAILY_RECORD_CAP` | backend | Public MCP searches recorded in the eval set per UTC day, all clients and per client (default 100 and 5; per process) |
| `FITCHECK_DAILY_CAP`, `FITCHECK_CLIENT_DAILY_CAP` | backend | `/fitcheck` requests per UTC day, all clients and per client (default 300 and 20, at least 1; per process) |
| `VITE_API_URL` | frontend | Backend base URL |
| `VITE_SUPABASE_URL` | frontend | Supabase project URL |
| `VITE_SUPABASE_ANON_KEY` | frontend | Supabase anon key |


## Deployment Considerations

- **Local development** — run the backend (`pnpm dev`) and the frontend
  (`pnpm dev`); the Vite dev server proxies `/api` to the backend. Run
  `pnpm --filter @six7swe/backend worker:dev` to refresh from the UI.
- **Production** — the backend, the scraper worker (`@six7swe/job-worker`,
  built from the backend image), the knowledge service and the static frontend
  run on Railway; see [deployment.md](./deployment.md).

## QA agent

Every pull request is reviewed by an LLM-based QA agent
(`.github/workflows/qa-review.yml`, `backend/src/domain/qa/`). It is advisory:
it comments and never blocks a merge. See [qa-agent.md](./qa-agent.md).
