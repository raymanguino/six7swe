# Railway Deployment Guide

This monorepo is configured to deploy on Railway with separate services for the frontend, the
backend and the knowledge service. All of them are declared in `.railway/railway.ts` (Railway
Infrastructure as Code).

| Service   | Builder    | Build definition                                     |
| --------- | ---------- | ---------------------------------------------------- |
| backend   | Dockerfile | `backend/Dockerfile`, built from the repository root |
| frontend  | Railpack   | `cd frontend && pnpm build`                          |
| knowledge | Railpack   | `cd knowledge && pnpm build`                         |

The knowledge service's setup, variables and first-deploy checklist are in
`knowledge/README.md`, "Deploy".

The backend uses a Dockerfile because the job scraper launches Chrome, which needs system
libraries at runtime (see [Chrome for the job scraper](#chrome-for-the-job-scraper)). Only the
scraper worker launches it (#254): the API never loads puppeteer, but it runs the same image, so
the image still carries Chrome. A slimmer API image would need its own Dockerfile target or
service build. The frontend is a static SPA: Railpack builds it and serves `frontend/dist` with
Caddy.

Before deploying, complete the local setup steps in `SETUP.md` (install dependencies and configure environment variables). The owner's background (resume and supporting documents) is uploaded on the Knowledge page once the knowledge service is deployed.

## Node Version

The backend needs **Node 26** (the current LTS line, supported well past Node 22's April 2027
end of life). The root `package.json` declares it:

```json
"engines": { "node": ">=26 <27" }
```

22.12 is the lowest Node with `require(esm)` on by default, and is the lower bound
`runtimeDependencies.test.ts` enforces; the declared range (`>=26 <27`) is stricter. The backend
compiles to CommonJS, and `puppeteer` (25+) is ESM only, so on anything older than 22.12 the
backend crashes on startup with `ERR_REQUIRE_ESM`. Everything (CI, the image, Railpack) runs 26.

The backend image gets its Node version from the base image tag in `backend/Dockerfile`
(a `node:26.x-bookworm-slim` tag, pinned by digest), not from `engines`. Keep the two in
agreement: the tag must satisfy `engines.node`. Dependabot bumps the tag and its digest together
weekly and is told to ignore Node major versions (`.github/dependabot.yml`), so it stays on 26
until a deliberate major change.

Railpack builds both the frontend and the knowledge service (`.railway/railway.ts` sets the
`RAILPACK` builder for knowledge), and both read the root `engines.node` and install a matching
version. Confirming that Railpack resolves Node 26 for each is part of the Railway PR-environment
check.

> Node 18 crashes the backend on startup with `ERR_REQUIRE_ESM`. The
> `content-disposition` package that `@fastify/static` depends on is ESM only,
> and Node 18 cannot `require()` an ES module. The dependency is pinned to a
> CommonJS release through a pnpm override in `pnpm-workspace.yaml`. That override
> no longer makes older runtimes work on its own, because `puppeteer` is now ESM
> only too. Node 26 is the supported version and the one CI tests.
>
> `backend/src/__tests__/runtimeDependencies.test.ts` fails the build if the
> `engines.node` floor drops below 22.12, or if a dependency cannot be loaded with
> `require()`, so this cannot regress silently.

## Setup Instructions

### 1. Backend Service

The `backend` service in `.railway/railway.ts` sets the source repository, the Dockerfile
builder and its path (`backend/Dockerfile`), the start and pre-deploy commands, the restart
policy and the watch paths.
`railway config apply` creates the service if it does not exist (see
[Changing Railway config](#changing-railway-config)).

1. Leave the **Root Directory** at the default (`/`), the repository root. It is the
   Dockerfile's build context: the image needs the root `package.json`, `pnpm-lock.yaml`,
   `pnpm-workspace.yaml` and `tsconfig.base.json`, so a root directory of `backend` would make
   the build fail.
2. Railway runs a Dockerfile service's start command in exec form, without a shell, so a
   command with `cd` or `&&` does not work there. The image's working directory is
   `/app/backend`, so commands need no `cd`: the start command is
   `env -u DATABASE_MIGRATION_URL -u DATABASE_WORKER_URL pnpm start`, and the
   pre-deploy command is `pnpm db:deploy`, a package script (pnpm runs scripts in a shell).
   Write any new command for this service, such as a cron command, the same way. Running from
   `backend/` still uses the root `packageManager` (`backend/package.json` has none, so corepack
   walks up to `/app/package.json`), so build and runtime use the same pnpm version.
   The start command is prefixed with `env -u DATABASE_MIGRATION_URL`, so the server never holds
   the table owner's connection (see [Database roles](#database-roles)); `env` replaces itself
   with pnpm, so no process keeps the variable. The runtime
   stage prefetches its own copy into `COREPACK_HOME` at build time, and fails the build if the
   version it resolves differs from the root pin.
   The image sets `NODE_ENV=production`, which arms the guard that refuses to start with
   `AUTH_DEV_BYPASS` set.
3. Set environment variables on the service. `.railway/railway.ts` lists each secret as
   `preserve()`, which keeps the value set in Railway, so a new variable has to be added there as
   well or the next apply deletes it. The MiniMax keys, `KNOWLEDGE_SERVICE_KEY` and
   `OWNER_AUTH_ID` are shared variables, not set here
   ([Shared variables and references](#shared-variables-and-references)):
   - `DATABASE_URL` - PostgreSQL connection string for the backend's **runtime role**, which reads and writes the job hunter's rows and owns no table (see [Database roles](#database-roles))
   - `DATABASE_MIGRATION_URL` - PostgreSQL connection string for the **table owner** (`postgres`), used only by the pre-deploy command. The start command removes it from the server's environment
   - `DATABASE_WORKER_URL` - PostgreSQL connection string for the **scraper worker's role** (`six7swe_worker`), used only by the pre-deploy's `db:secure` to provision it (see [Scraper worker](#6-scraper-worker-and-scheduled-refreshes)). The worker's `DATABASE_URL` references it. Unset, no worker role is provisioned and a former one is shut out. The start command removes it
   - `PORT` - Port (Railway sets this automatically)
   - `NODE_ENV` - Set to `production`
   - `MINIMAX_API_KEY` - MiniMax API key. Shared variable
   - `MINIMAX_API_KEY_SECONDARY` - Optional MiniMax key used for one retry when the primary request receives HTTP 429. Shared variable
   - `RESEND_API_KEY` - Resend API key (contact form)
   - `RESEND_FROM_EMAIL` - Sender address for outbound mail. Must be on a domain verified in Resend, e.g. `no-reply@auth.your-domain.dev`
   - `RESEND_FROM_NAME` - Optional display name shown next to the sender address
   - `CONTACT_TO_EMAIL` - Where contact form messages are delivered. Unset, `/contact` answers 503. Listed as `preserve()` in `railway.ts`, so set it in Railway before the apply that adds it
   - `CORS_ORIGINS` - **Required in production.** Comma-separated browser origins allowed to call the API, e.g. `https://ray-manguino.dev,https://six7swe.up.railway.app` (scheme and host, no path). The literal lives in `.railway/railway.ts`, so an apply sets it. Unset or invalid makes the server refuse to start rather than allow every origin. Only `NODE_ENV=development` or `test` allows every origin
   - `SUPABASE_URL` - Supabase project URL; the JWKS endpoint is derived from it. Required for the job-hunter routes. The knowledge service references it
   - `SUPABASE_JWKS_URL` - Optional explicit JWKS endpoint
   - `JOB_REFRESH_STALE_MINUTES` - Optional; how long a refresh may go without a heartbeat before it is considered abandoned (default 30, at least 3)
   - `OWNER_AUTH_ID` - The knowledge base owner's Supabase auth user id. Shared variable. Only this user gets the Knowledge page (`/hunter/knowledge`); everyone else gets 403 on `/knowledge/*`
   - `KNOWLEDGE_URL` - Written in `railway.ts` as `http://six7sweknowledge.railway.internal:3100`, the knowledge service's private address. **Required in production** with `KNOWLEDGE_SERVICE_KEY`: chat, the fit check, `/resume` and the job hunter all retrieve from the knowledge service, and the server refuses to start without them
   - `KNOWLEDGE_SERVICE_KEY` - Shared variable, the key the knowledge service checks; opens retrieval, `/version` and `/resume.pdf`
   - `KNOWLEDGE_OWNER_KEY` - The knowledge service's owner key, set here; the knowledge service references it. The backend sends it to the service only after checking the caller is the owner

> `AUTH_DEV_BYPASS` must **not** be set in production. The server refuses to
> start with it enabled when `NODE_ENV=production`.

> `RESEND_FROM_EMAIL` is required for the contact form. The backend refuses to
> send mail without it and answers `/contact` with a 500, because the
> Resend shared sender (`onboarding@resend.dev`) only delivers to the account
> owner and would silently drop every message.

> Set production values in the Railway dashboard, not in a committed file. `backend/.env` and `backend/.env.*` are gitignored and never deployed.

> **IPv4 only:** Railway does not support outbound IPv6. Use Supabase's IPv4 connection string for `DATABASE_URL`. See [Railway Outbound Networking](https://docs.railway.com/networking/outbound-networking).

#### Database roles

The API no longer launches the `--no-sandbox` scraper Chrome (#254; the worker does, with its own
role), but a compromised server process could still read its environment, so `DATABASE_URL`
connects as a runtime role that reads and writes rows but owns nothing (no DDL, no
`TRUNCATE`, no turning RLS off). The owner (`postgres`) connects only through
`DATABASE_MIGRATION_URL`, for `db:migrate`, `db:secure` and `db:reset`. The fallback to
`DATABASE_URL` is local only: with `--remote` or `NODE_ENV=production` the scripts fail without
`DATABASE_MIGRATION_URL` or when both URLs name the same role, and the server refuses to start if
its role fails the checks described below (superuser, RLS bypass, membership of `postgres`,
owning an object in `public`). Chrome
itself gets only `PATH`, `HOME`, locale, temp and font variables
(`services/jobFetchers/browser.ts`).

`db:secure` provisions the role from `DATABASE_URL` (user `six7swe_app.<project-ref>` on the
pooler means role `six7swe_app`) in two transactions. The first creates the role if missing, sets
the URL's password (as a SCRAM verifier) and checks the role, rolling back on failure. The check
rejects reserved names (`pg_*`, `supabase_*`, `anon`, ...), passwords under 32 characters and a
role that is a superuser, bypasses RLS, can create roles or databases or replicate, is a member of
any role, owns any object in `public`, or can create there. The second grants row access, one RLS
policy per table and default privileges for later tables. The first is already committed when the
second runs, so a failed grant step can leave the password change applied: fix the cause, redeploy.

Provisioning on Railway. The old code cannot connect as a role that does not exist yet, so
`DATABASE_URL` changes only with the deploy of the new code:

1. Generate the password: `openssl rand -hex 32` (URL-safe). The URL is the only copy. Set it in
   the Railway dashboard, not `railway variables --set`; never paste it into chat, tickets or
   assistant sessions.
2. Add `DATABASE_MIGRATION_URL`, set to the current owner URL (user `postgres.<project-ref>`). The
   code from before #242 ignores it. Do not reset the owner password yet.
3. Apply `.railway/railway.ts` ([Changing Railway config](#changing-railway-config)).
   `preserve()` shows no change for an existing variable; only the start command does. An apply
   or auto-deploy can build the new code before step 4: pre-deploy then fails with
   `DATABASE_URL must name a runtime role other than DATABASE_MIGRATION_URL`, which is harmless
   because the old deployment keeps serving.
4. Change `DATABASE_URL` and deploy the new code together. The **user** changes from the owner to
   `six7swe_app.<project-ref>`, not only the password:

   ```text
   before: postgresql://postgres.<project-ref>:<owner-password>@aws-0-<region>.pooler.supabase.com:5432/postgres
   after:  postgresql://six7swe_app.<project-ref>:<new-password>@aws-0-<region>.pooler.supabase.com:5432/postgres
   ```

   If this deploy fails, restore the previous owner `DATABASE_URL`; a later restart of the old
   image would otherwise pick up a role that may not exist.
5. The pre-deploy log shows the `db:secure` line `The backend connects as six7swe_app: it reads
   and writes the rows and owns no table.` The line `The backend connects as the table owner
   (postgres). ...` means the change did not take effect.
6. Once the deploy is healthy, reset the `postgres` owner password in Supabase (Project ->
   Settings -> Database); the old one was exposed via the old `DATABASE_URL`. Update
   `DATABASE_MIGRATION_URL` in Railway and `backend/.env.remote`, and confirm the next pre-deploy
   still succeeds.

To rotate the runtime password, repeat step 1 and deploy with the new `DATABASE_URL` (same user).
The pre-deploy commits `ALTER ROLE ... PASSWORD` before the new container starts, so until it is
healthy the old deployment cannot open connections: roll out at a quiet time. If the deploy
fails after pre-deploy, redeploy, or restore the old `DATABASE_URL` and redeploy. After a suspected
leak, end the sessions open under the old password, then check that the old password is rejected:

```sql
select pg_terminate_backend(pid) from pg_stat_activity where usename like 'six7swe_app%';
```

The first production rollout confirmed that the Supabase pooler accepts `<role>.<project-ref>` and
that the hosted `postgres` role can create roles.

A one-off command on the backend service should be prefixed with
`env -u DATABASE_MIGRATION_URL -u DATABASE_WORKER_URL` like the start command, unless it is a
migration script. Scheduled refreshes run on the scraper worker, not as a cron on this service.

### 2. Frontend Service

The `frontend` service in `.railway/railway.ts` builds with Railpack. Railpack runs
`pnpm install` at the workspace root, then the build command `cd frontend && pnpm build`.

The service has **no start command**. `RAILPACK_SPA_OUTPUT_DIR=frontend/dist` tells Railpack to
serve that directory as a static site with Caddy, in a runtime image that holds only the built
files (no Node, no `vite`). Caddy falls back to `index.html` for unknown paths, so React Router
deep links such as `/hunter/knowledge` load. Caddy listens on `$PORT`, which is pinned to `8080`
in `.railway/railway.ts`, and the `ray-manguino.dev` domain targets that port. Do not add a start
command: it switches Railpack back to a Node image. `vite preview` is for local checks only
(`pnpm --filter @six7swe/frontend preview`).

Railpack adds Chrome's system packages to Node images that depend on `puppeteer`. Only the
backend does, and the backend builds from its Dockerfile. The frontend's runtime image is Caddy
plus the built files, so those packages should not be in it; check the first deploy's build log.

First-deploy checks for the static setup:

- The build log shows Railpack in SPA mode (a Caddy runtime stage), not a Node start command. The
  root `package.json` has a `start` script for the backend; Railpack checks
  `RAILPACK_SPA_OUTPUT_DIR` before looking at start scripts, but confirm the deployed image is
  Caddy and not a Node process booting the backend.
- Caddy serves from `frontend/dist`: the site loads, and `/hunter/knowledge` opened directly
  returns the app, not a 404.
- `VITE_API_URL`, `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are available at **build**
  time (Vite inlines them): the network tab shows requests to the backend, and sign-in works.
- Both `ray-manguino.dev` and `six7swe.up.railway.app` answer, on port 8080.

1. Leave the **Root Directory** at the default (`/`), the repository root, so Railpack sees the
   pnpm workspace and the lockfile.
2. Set environment variables (also listed in `.railway/railway.ts`):
   - `PORT` - `8080`, the port Caddy listens on and the custom domain targets
   - `RAILPACK_SPA_OUTPUT_DIR` - `frontend/dist`
   - `VITE_API_URL` - URL of your backend service (e.g., `https://your-backend.railway.app`)
   - `VITE_SUPABASE_URL` - Supabase project URL, for job-hunter sign-in
   - `VITE_SUPABASE_ANON_KEY` - Supabase anon key, for job-hunter sign-in

> Vite inlines `VITE_*` variables into the bundle at build time, not at runtime. Railpack passes
> service variables to the build, but after a builder change check that the deployed bundle
> points at the right backend: the site should load the portfolio, and the browser's network tab
> should show requests going to `VITE_API_URL`.

### 3. Apply the Migrations to the Remote Database

The schema must exist before the backend can serve requests. From your machine:

```bash
cd backend
pnpm run db:migrate -- --remote
```

The migrations are generated from `src/db/schema/` and applied in order. `db:migrate` applies
only the ones that have not been applied yet, so it is safe to run at any time.

A database that was created before the migration history existed has the tables but no
migration ledger, so `db:migrate` cannot apply anything to it. Run `db:reset` on such a
database once to rebuild it from the history.

To rebuild the database from scratch instead, drop everything in the `public` schema and replay
the migrations:

```bash
pnpm run db:reset -- --remote
```

This leaves the Supabase-managed schemas (`auth`, `storage`, `graphql_public`) alone, so
Supabase Auth users survive.

Because the reset destroys data, it prints the target host and asks you to type it back before it
drops anything. Pass `--yes` to skip the prompt when you have already checked the host:

```bash
pnpm run db:reset -- --remote --yes
```

The database is left **empty**. Add `--seed` to also insert the job-hunter development data:

```bash
pnpm run db:reset -- --remote --seed   # hosted database, with dev data
pnpm run db:reset -- --seed             # local database, with dev data
```

The database holds only the job hunter's tables. The portfolio's background lives in the
knowledge service, which keeps its own schemas and is not touched by the reset.

> Take a backup first (`pg_dump "$DATABASE_MIGRATION_URL" -Fc -f backup.dump`) if the hosted database holds
> anything you want to keep. It holds user emails: write it outside the repo, restrict its
> permissions and delete it afterwards.

### 3a. Schema on Deploy

The backend service applies the migrations as a **pre-deploy** command, so every deploy brings
the hosted database in line with `src/db/schema/`:

```ts
preDeploy: 'pnpm db:deploy',
```

`db:deploy` is a script in `backend/package.json`:
`pnpm db:migrate -- --remote && pnpm db:secure -- --remote`.

`preDeployCommand` runs inside the newly built backend image after the build succeeds and before
the new version starts, so the schema is in place before the code that depends on it. This is why
the image keeps dev dependencies: `db:migrate` and `db:secure` run through `tsx`. The frontend
service does not need a pre-deploy command.

> Railway PR environments inherit this command, and `--remote` requires `DATABASE_MIGRATION_URL`
> (no fallback), so a PR environment would run the branch's migrations as the production owner.
> Enable them only if both URLs point elsewhere than the hosted database.

Both steps connect as the table owner through `DATABASE_MIGRATION_URL` (see
[Database roles](#database-roles)), and `db:secure` also provisions the runtime role that
`DATABASE_URL` names.

The two steps are in that order on purpose. `db:migrate` applies the migrations, and a table that
a migration created starts out with the default Supabase grants, so `db:secure` has to run after
it to turn row level security back on and revoke the public grants. `docs/SECURITY.md` describes
what that does and why it matters.

`db:migrate` does not prompt, so it is safe to run unattended.

> A migration that drops a table or a column is applied to the hosted database automatically.
> Take a backup before deploying one.

`backend/.env.remote` is gitignored and needs both `DATABASE_URL` (the runtime role) and
`DATABASE_MIGRATION_URL` (the owner). Commands run from your machine with `--remote`
(`db:migrate`, `db:secure`, `db:reset`) throw without `DATABASE_MIGRATION_URL`.

### 4. Resume PDF

The frontend downloads the resume from the backend via `GET /resume`, and shows the Resume card only after a `HEAD /resume` probe on page load answers 2xx (it stays hidden on 404, 5xx or a network error). The backend serves only the knowledge service's primary resume (`/resume.pdf`), cached by the corpus `/version` (re-read every 30 s), so a new primary resume is served within about 30 s. There is no local or `public/` fallback: upload a PDF through the owner's knowledge page and mark it primary. `GET /resume` returns 404 (logged at `warn` as `Resume not found`) when there is no primary resume, or when `KNOWLEDGE_URL` / `KNOWLEDGE_SERVICE_KEY` are not set.

> Supabase Storage is **not** currently read by the backend — `@supabase/supabase-js` is not a dependency and no code path reads `SUPABASE_URL` or `SUPABASE_SECRET_KEY`. Serving the resume from Storage requires implementing that path first.

### 5. Update the Background and Contact Details

1. Upload the resume and supporting documents on the owner's Knowledge page (`/hunter/knowledge`). Chat, the fit check and the job matcher answer from them through retrieval; an upload or delete reaches every backend replica within about 30 s (the caches are keyed to the corpus `/version`), with no restart
2. The landing page's content and contact details are static: edit `frontend/src/content/`. The contact form delivers to `CONTACT_TO_EMAIL`

### 6. Scraper Worker and Scheduled Refreshes

`@six7swe/job-worker` (#243) is a long-lived service built from the backend image and started
with `node dist/worker.js` (`backend/src/worker.ts`, compiled; `pnpm start:worker` runs the same
thing locally). It is the only process that runs refreshes
(#254): the API's `POST /job-hunt/profiles/:id/jobs/refresh` only queues a `refresh_status` row,
and the worker claims it (every 5 seconds while idle), runs it and writes its progress to the same
row, which the frontend polls as before. Without a running worker, a queued refresh stays
`PENDING`, described as waiting for the job worker, until stale-claim recovery fails it (after
an hour, or twice `JOB_REFRESH_STALE_MINUTES` if longer). Rescores still run in the API: they
only score.

On SIGTERM (a deploy or restart) the worker claims nothing more and gives the refresh in progress
20 seconds (`WORKER_SHUTDOWN_GRACE_MS`), then fails it under its own claim, so the profile can be
refreshed again at once. Two settings in `.railway/railway.ts` make that work, and neither takes
effect until it is applied by hand (`railway config plan`, then `railway config apply`; see
[Changing Railway config](#changing-railway-config)):

- The worker's start command is `node dist/worker.js`, not `pnpm start:worker`. Railway runs it in
  exec form, so node is PID 1 and receives SIGTERM itself rather than relying on pnpm to pass it
  on. The image's working directory is `/app/backend`, where `dist/` is.
- The worker's `drainingSeconds` is 30, the time Railway waits between SIGTERM and SIGKILL.

Until then, a refresh cut off by SIGKILL is failed by stale-claim recovery once its heartbeat is
`JOB_REFRESH_STALE_MINUTES` old.

Every 5 minutes, unless its last scheduled refresh is still queued or running, the worker queues
one refresh for the first profile in `JOB_REFRESH_PROFILE_IDS` whose latest refresh (from any
process) began more than `JOB_REFRESH_INTERVAL_HOURS` (default 24) ago, and runs it from the queue
like the others. It runs one refresh at a time, so it never has two Chromes open. The schedule is
read from `refresh_status`, so a restart does not reset it. It runs as exactly one replica.

#254 changed neither role's grants nor any Railway variable: the API's runtime role already inserted
and updated `refresh_status` rows, and the worker role's read and write on `refresh_status`
covers the claim (`select ... for update skip locked`, then an update).

Its `DATABASE_URL` is the worker role (`six7swe_worker`), a reference to the backend's
`DATABASE_WORKER_URL`: read and write on `jobs`, `profile_jobs` and `refresh_status`, read on
`profiles` and `users.id`/`users.auth_id`, nothing else (`backend/src/db/workerRole.ts`; a table
added to the refresh goes there too). Scoring needs `MINIMAX_API_KEY*`, `KNOWLEDGE_URL` and
`KNOWLEDGE_SERVICE_KEY` (background retrieval), and `OWNER_AUTH_ID` (a user id, not a
credential) picks the profiles scored against it. All of them but the literal `KNOWLEDGE_URL` are
shared variables. In production it refuses to start with a forbidden variable
(`backend/src/config/worker.ts`: the owner URL, `RESEND_*`, `SUPABASE_*`, `KNOWLEDGE_OWNER_KEY`,
...) or a role other than the worker role. A reference reaches the worker under the name
`railway.ts` gives it, so referencing a forbidden variable fails the same check.

Provisioning, in this order (the role has to exist before the worker can connect):

1. Generate the worker password: `openssl rand -hex 32`. Set it in the Railway dashboard only.
2. On the **backend** service, add `DATABASE_WORKER_URL`: the runtime `DATABASE_URL` with the
   user `six7swe_worker.<project-ref>` and the new password. Code from before #243 ignores it.
3. Deploy the backend with the new code. The pre-deploy log shows `The scraper worker connects
   as six7swe_worker`.
4. Pass the pre-apply check (step 3 of the switch in
   [Shared variables and references](#shared-variables-and-references)), then apply
   `.railway/railway.ts` ([Changing Railway config](#changing-railway-config)). The plan creates
   `@six7swe/job-worker` with every variable but `JOB_REFRESH_PROFILE_IDS` already set.
5. On the worker, set `JOB_REFRESH_PROFILE_IDS` (empty runs only the refreshes users queue), then
   redeploy it. The log shows `Job worker started`.
6. Remove any cron that runs `jobs:refresh` on the backend service.

To rotate its password, change `DATABASE_WORKER_URL` on the backend (the worker's `DATABASE_URL`
references it), deploy the backend, whose pre-deploy sets the new password, then redeploy the
worker. Ship a schema change the refresh needs through the backend first.

`pnpm jobs:refresh -- --profile <id>` queues one by hand for the worker to run (`--wait` follows
it, and says when no worker picked it up). It launches no Chrome itself.

#### Chrome for the job scraper

The LinkedIn fetcher drives a headless Chrome through puppeteer. Chrome needs shared libraries
(nss, atk, gbm, cups, fonts and others) that the slim Node base image does not have.
`backend/Dockerfile` has three stages:

- **base** is the Node image with corepack, which the other two start from.
- **build** installs the backend's dependencies, downloads Chrome with
  `pnpm run browsers:install`, and compiles the backend. pnpm does not run puppeteer's
  postinstall, so the download is explicit. Chrome has its own layer, before the source is
  copied, so it is downloaded again only when the dependencies change.
- **runtime** installs Chrome's libraries with `apt-get`, then copies the app from the build
  stage. The list comes from the `deb.deps` file that ships with the Chrome build puppeteer
  downloaded, the same list `browsers install --install-deps` would use, so it follows Chrome
  rather than a hand-written list. It includes `ca-certificates` and `fonts-liberation`.

The image that is built is the image that runs, so the libraries the runtime stage installs are
there when the scraper launches Chrome. A builder with a separate, slimmer runtime image
(Railpack) would drop libraries installed during its build, and Chrome would fail only when a
refresh runs, not at boot.

- `backend/.puppeteerrc.cjs` sets puppeteer's cache to `backend/.cache/puppeteer`. Chrome is
  downloaded inside the app directory, so it is copied into the runtime stage with the app, and
  the runtime looks in the same place.
- The browser version follows the installed puppeteer release. A puppeteer upgrade picks up the
  new Chrome, and its library list, on the next deploy.
- The runtime stage runs as the unprivileged `node` user (`USER node`). `/app` is chowned to
  `node` and the app is copied with `COPY --chown=node:node`. `COREPACK_HOME` points at
  `/home/node/.cache/corepack`, where `corepack install` prefetches pnpm, so nothing is fetched
  at container start. The pre-deploy command and the cron run in this image as `node` too, so
  they may write under `/app`, `node`'s home, or the temp directory, and nowhere else.
- Chrome's sandbox cannot start on Railway, which gives containers no user namespaces (or
  `SYS_ADMIN`), so `services/jobFetchers/browser.ts` launches Chrome with `--no-sandbox`.
  Non-root limits what a compromised page can change in the container, but it does not keep
  secrets away from a compromised Chrome: the same user can read the Node process's
  environment. Chrome runs only in the worker (#254), whose environment is the reduced set above
  and whose `DATABASE_URL` is the worker role. The rest of the scraper and secret isolation is
  tracked in #127.

If a refresh fails with `Could not find Chrome`, check the build log for the `browsers:install`
step. A failure that names a missing `.so` file is a library missing from the runtime stage; add
an `apt-get install` for it there.

### 7. Running the Backend Image Locally

Build from the repository root, which is the build context Railway uses:

```bash
docker build -f backend/Dockerfile -t six7-backend .
```

`.dockerignore` keeps `node_modules`, `.env` files, build output, the Chrome cache and any
leftover local copy of the retired portfolio seed data out of the build context. Railway builds from git, so gitignored files
never reach its build either.

Check that the image runs as `node`, owns `/app`, and that pnpm and tsx (used by the pre-deploy
command and the cron) resolve without a download:

```bash
docker run --rm --network none six7-backend   sh -c 'id -un && stat -c "%U" /app /app/backend && pnpm --version && pnpm exec tsx --version'
```

Check that Chrome launches in the image. Do this before deploying a change to the Dockerfile or a
puppeteer upgrade:

```bash
docker run --rm six7-backend \
  node -e "require('puppeteer').launch({args:['--no-sandbox']}).then(b=>b.close()).then(()=>console.log('Chrome OK'))"
```

Run the server with your local environment file:

```bash
docker run --rm -p 3000:3000 --env-file backend/.env -e PORT=3000 six7-backend
```

The image runs with `NODE_ENV=production`, so the server refuses to start if `backend/.env` sets
`AUTH_DEV_BYPASS=true`.

### Rolling Back the Static Frontend

To go back to `vite preview` for the frontend (still on Railpack), in `.railway/railway.ts`:

1. Restore the start command `cd frontend && pnpm preview --host`.
2. Point the `ray-manguino.dev` domain, and the generated `six7swe.up.railway.app` domain under
   `networking.serviceDomains`, back at port `4173`.
3. Remove the `PORT` and `RAILPACK_SPA_OUTPUT_DIR` variables.
4. Restore `preview.allowedHosts` in `frontend/vite.config.ts` from git history: the last commit
   that has it is `7494644`, where the block was `preview: { port: 4173, host: true,
   allowedHosts: ['ray-manguino.dev', 'six7swe.up.railway.app'] }`
   (`git show 7494644:frontend/vite.config.ts`).

## Monorepo Structure

```
six7swe/
├── .railway/
│   └── railway.ts    # Railway services (Infrastructure as Code)
├── .dockerignore     # Build context filter for the backend image
├── backend/          # Backend service (Fastify API)
│   ├── Dockerfile    # Backend image (build context: repository root)
│   └── public/       # Static files (resume.pdf)
├── frontend/         # Frontend service (React app)
└── package.json      # Root workspace config
```

## Watch Paths

`.railway/railway.ts` sets watch paths per service, so a change in one service does not rebuild
the others:

- backend: `/backend/**`, plus the root files the Dockerfile reads (`/.dockerignore`,
  `/package.json`, `/pnpm-lock.yaml`, `/pnpm-workspace.yaml`, `/tsconfig.base.json`)
- frontend: `/frontend/**`, plus the root files its build reads (`/package.json`,
  `/pnpm-lock.yaml`, `/pnpm-workspace.yaml`, `/tsconfig.base.json`). Railpack installs from the
  workspace root, and `frontend/tsconfig.json` extends `tsconfig.base.json`.
- knowledge: `/knowledge/**`, plus the same root files as the frontend, for the same reasons.

A change to one of the shared root files rebuilds every service.

## Deploy Order for Knowledge Contract Changes

A change to the wire contract between the services (`packages/knowledge-types`) must go live in
this order:

1. The knowledge service, with its migration (its pre-deploy step applies it)
2. The backend
3. The frontend

Railway does not enforce this order. A push to `main` redeploys every service it touches, in
parallel. So a contract change must keep the public portfolio working against the previous release
of the other side, and its PR says what breaks while the services are mismatched. After the merge,
check that the knowledge deploy and its pre-deploy migration succeeded. If they failed, the backend
and frontend stay mismatched until the knowledge service is fixed and redeployed.

The removal of the published profile (#213) is one of these:

- The backend no longer calls `/profile/published`, so it works against either knowledge release.
  Its migration `0002_drop_portfolio` drops the portfolio tables on deploy; take a backup first if
  you want to keep them.
- The knowledge service's migration `0008_drop_profiles` drops `knowledge.profiles`. A backend or
  frontend still on the previous release loses only the profile review on the Knowledge page
  (its `/knowledge/profile*` calls answer 404) until it is deployed too.
- Set `CONTACT_TO_EMAIL` on the backend before it goes live, or the contact form answers 503.

## Changing Railway config

Railway does not read `.railway/railway.ts` during deploys. Code pushes to `main` deploy as usual,
but a change to the file itself (a command, a variable, a domain, a new service) reaches Railway
only when you apply it. This is done by hand; CI only type-checks the file.

One-time setup: install the Railway CLI (5.63 or later), then `railway login` and `railway link`
to the six7swe project and the production environment.

```bash
railway config plan    # read-only: what would change
railway config apply   # plans again, asks for confirmation, then applies
```

An apply is **declarative**: a service, variable or domain that exists in Railway but not in the
file is deleted. Read the plan before applying, and stop if it shows a destructive entry you did
not intend. In particular, every variable set on a service must appear in the file, with
`preserve()` for secrets. Never write a secret value into the file.

After an apply, `railway config plan` should report no changes.

> **Windows:** `railway/iac` 3.17 checks the CLI version by running `railway --version` through
> `execFileSync`, without a shell. The npm and pnpm installs ship a `railway.cmd`, a `railway.ps1`
> and a `railway` shell script, and Windows cannot spawn any of those without a shell, so the check
> throws "This version of railway/iac requires Railway CLI 5.42.1 or newer" even on a current CLI
> (5.74.0).
>
> The fix is the same in every shell: put the directory holding `railway.exe` on `PATH` ahead of
> the shims. The directory is `$(npm root -g)\@railway\cli\bin`.
>
> The SDK resolves the CLI with `execFileSync(process.env._ || "railway")`, so what `_` holds
> decides which one runs, and that differs by shell:
>
> - In PowerShell and cmd.exe, `_` is not set, so the SDK falls back to the bare name `railway`
>   and Windows resolves it against `PATH`.
> - In Git Bash, bash sets `_` to the command it just resolved, so `_` points at whichever
>   `railway` came first on `PATH`.
>
> Prepending the executable's directory settles both: in bash, `railway` resolves to that
> directory and `_` follows it; in PowerShell and cmd.exe, the fallback name resolves to the
> executable instead of the shim.
>
> PowerShell:
>
> ```powershell
> $env:PATH = "$(npm root -g)\@railway\cli\bin;$env:PATH"
> railway config plan    # now works
> ```
>
> cmd.exe (the `for /f` capture needs `%%i` instead of `%i` inside a batch file):
>
> ```cmd
> for /f "delims=" %i in ('npm root -g') do set "PATH=%i\@railway\cli\bin;%PATH%"
> railway config plan    # now works
> ```
>
> Git Bash (use `cygpath -u` on the result: `npm root -g` prints a Windows path, and its `C:` drive
> letter would otherwise split the `PATH` entry):
>
> ```bash
> export PATH="$(cygpath -u "$(npm root -g)")/@railway/cli/bin:$PATH"
> railway config plan    # now works
> ```

### Shared variables and references

A secret several services need is set in one place (#256), and rotated there:

| Variable | Source | Used by |
|---|---|---|
| `MINIMAX_API_KEY`, `MINIMAX_API_KEY_SECONDARY` | Shared variable | backend, job-worker, knowledge |
| `KNOWLEDGE_SERVICE_KEY` | Shared variable | backend, job-worker, knowledge |
| `OWNER_AUTH_ID` | Shared variable | backend, job-worker, knowledge |
| `KNOWLEDGE_OWNER_KEY` | backend | knowledge (reference) |
| `SUPABASE_URL` | backend | knowledge (reference) |
| `DATABASE_WORKER_URL` | backend | job-worker, as its `DATABASE_URL` (reference) |

`KNOWLEDGE_URL` is one literal in `railway.ts` (`knowledgeUrl`).

- A **shared variable** (`shared.NAME` in `railway.ts`, stored as `${{shared.NAME}}`) is created
  in the dashboard, Project Settings -> Shared Variables: the SDK can reference one but not define
  it. Railway documents typing that reference as enough, and sharing from the dashboard as
  creating the same reference (docs.railway.com/guides/variables), so do not share these from the
  dashboard: `railway.ts` already declares every service that uses one, and no other service may.
- A **reference** (`backend.env.NAME`) gives the other service only that variable, under the name
  `railway.ts` gives it, never the source's whole environment.
- `variables: managed` covers service variables only. A plan lists no shared variables, so an
  apply neither creates nor deletes one, and it does not check that one exists. What a reference
  to a missing variable resolves to (empty, or the literal `${{...}}` text) is not documented and
  has not been tried here, so never apply with one missing: a wrong value may not stop a service
  at startup.
- The apply turns each service's own value into its reference in place (an update, not a
  destroy). Railway keeps no copy of the value it replaced.
- `MINIMAX_API_KEY_SECONDARY` is referenced on all three services, so the shared variable must
  exist even without a second key. An empty value is treated as unset by the backend
  (`services/minimaxService.ts`) and the knowledge service (`config/env.ts`). If the dashboard
  will not save an empty value, remove the variable from the three services in `railway.ts`
  instead.

Rotating:

- `KNOWLEDGE_SERVICE_KEY` or `KNOWLEDGE_OWNER_KEY`: change it at its source, redeploy the
  knowledge service first, then the backend and the worker. Calls answer 401 until all have
  redeployed. `KNOWLEDGE_OWNER_KEY` must differ from `KNOWLEDGE_SERVICE_KEY` (the knowledge
  service refuses to start otherwise).
- The MiniMax keys: change the shared variable, redeploy all three services, and revoke the old
  key at MiniMax only after all three run the new one.
- `OWNER_AUTH_ID` and `SUPABASE_URL`: change at the source, redeploy every service that uses it.
  The worker role URL: see the scraper worker section.

Switching from per-service copies (once):

1. Record the old values. For each variable in the table, compare the backend's, the worker's
   and the knowledge service's values; if any differ, stop and find out why. Keep a copy of every
   old value in a password manager until step 4: the apply overwrites them in place, and Railway
   cannot give them back.
2. In Project Settings -> Shared Variables, create `MINIMAX_API_KEY`, `MINIMAX_API_KEY_SECONDARY`,
   `KNOWLEDGE_SERVICE_KEY` and `OWNER_AUTH_ID` with the recorded values (do not share them to
   services).
3. Before applying: confirm that each of the four exists under exactly that name and is
   non-empty (`MINIMAX_API_KEY_SECONDARY` may be empty only when there is no second key), and
   that every `→ shared.*` line in `railway config plan` names one you created. The plan must show
   only `Update variable` entries and nothing to destroy. Do not apply until all of this holds.
   Then `railway config apply`.
4. In the dashboard, check each service's resolved values against the recorded ones. The
   redeployed services come up healthy, and the worker logs `Job worker started`. Then delete the
   temporary copy of the old values.
