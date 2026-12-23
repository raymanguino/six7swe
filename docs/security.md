# Security model

How the system is protected today.

To report a vulnerability, use "Report a vulnerability" on the repository's Security tab. Do not open a public issue.

## Routes are private by default

Every backend route requires an authenticated user unless it opts out with `PUBLIC_ROUTE`
(`backend/src/routes/access.ts`). The auth plugin skips token verification only for public
routes, and `requireAuthenticatedUser` answers 401 for any other route without a user. A URL
that matches no route gets the 404 handler, whatever token was sent.

Auth verifies Supabase JWTs against the project's JWKS (`backend/src/services/auth/`).
`AUTH_DEV_BYPASS=true` is for local use only: the server refuses to start when it is set with
`NODE_ENV=production`. It loads the auth config at startup (`backend/src/config/auth.ts`), so a
`SUPABASE_URL`, `SUPABASE_JWT_ISSUER` or `SUPABASE_JWKS_URL` that is not a URL stops startup too.
The identity key is the token's `sub` (`auth_id`),
not the email.

### Public routes

These opt out with `PUBLIC_ROUTE`: `GET /`, `GET /resume`, `POST /contact`, chat, `POST /fitcheck`
and `POST /mcp/public`. Everything else needs a verified token.

## The owner gate

The knowledge base belongs to one owner (`OWNER_AUTH_ID`). The owner's page calls the backend's
`/knowledge/*` proxy (`backend/src/routes/knowledge.ts`), which verifies the JWT, requires
`sub === OWNER_AUTH_ID` (403 otherwise, before the body is read), and forwards with
`KNOWLEDGE_OWNER_KEY`. The user's token is never forwarded, and the knowledge service does not check
it again: the owner key, held only by the backend, is what opens its owner routes.

## Per-user data

Search profiles, their matches and refreshes, and named geoIds are scoped to the signed-in user;
another user's answer 404. `GET /job-hunt/users/:id` returns only the caller's own record. Scraped
postings (`GET /job-hunt/jobs`) are shared: any signed-in user can read them.

## Knowledge service keys

The knowledge service (`knowledge/src/plugins/serviceAuth.ts`) is reachable only on Railway's
private network. Every route requires credentials unless declared public, and a route that
declares no access mode is treated as `service`.

| Key | Header | Opens |
|---|---|---|
| `KNOWLEDGE_SERVICE_KEY` | `x-knowledge-key` | `service` routes (backend retrieval) |
| `KNOWLEDGE_OWNER_KEY` | `x-knowledge-key` | `owner` routes (held by the backend proxy) |
| `KNOWLEDGE_MCP_KEY` | `Authorization: Bearer` | `mcp` routes (the owner's private MCP); unset closes them |

Each key opens only its own routes: another mode's key gets 401. An unknown path answers 401 without
the service key and 404 with it. Keys are at least 32 characters,
must differ from each other (`knowledge/src/config/env.ts`), and are compared in constant time.
An `mcp` request with any query string is rejected, so a key passed in a URL never works. The
logged `req.url` and the "Route ... not found" line omit the query string
(`knowledge/src/app.ts`). They still include the path, so a key placed in the path itself is logged.

## Database lockdown

Supabase grants `anon` and `authenticated` broad privileges on `public` and leaves row level
security off, so the rules in `backend/src/db/security.ts` and `appRole.ts` close it:

- RLS is enabled on every application table, and the `anon` and `authenticated` grants are
  revoked, including the default privileges, so a later table does not inherit them.
- Function EXECUTE is revoked from `PUBLIC`, with the global `ALTER DEFAULT PRIVILEGES` form,
  so no function is callable as an RPC by the anon key.
- The backend connects as a runtime role that owns nothing. One policy per table admits only
  that role.
- The scraper worker (the only process that launches Chrome) has its own role from
  `DATABASE_WORKER_URL`, with a table allowlist (`WORKER_TABLE_ACCESS` in
  `backend/src/db/workerRole.ts`): no default privileges, only `users.id` and `users.auth_id`
  readable, and DELETE only on `profile_jobs`.
- Migrations connect as the table owner (`DATABASE_MIGRATION_URL`), which the running servers
  never hold.
- No migration grants `anon` or `authenticated` access to the `knowledge` and
  `knowledge_migrations` schemas. Locally PostgREST exposes only `public` and `graphql_public`
  (`supabase/config.toml`). The hosted project's exposed schemas are a dashboard setting: keep these
  two out of it.

`pnpm run db:secure` applies these and must run after every migration. `db:reset` runs it, and the
Railway pre-deploy runs `db:deploy` (`db:migrate`, then `db:secure`). See [`deployment.md`](./deployment.md),
"Database roles".

## Secrets in output

- `GET /` returns only `getSafeEnv()`: `NODE_ENV`, `PORT` and `HOST`
  (`backend/src/config/env.ts`).
- The backend logger removes `req.headers.authorization`, `x-api-key` and `set-cookie`
  (`backend/src/util/logError.ts`). The knowledge logger removes `authorization` and
  `x-knowledge-key`, and omits the query string from its logged `req.url` and "Route ... not
  found" line (`knowledge/src/app.ts`).
- Error text is scrubbed before it is logged or returned: `describeError` in both services
  (`backend/src/util/describeError.ts`, `knowledge/src/lib/describeError.ts`), and `redactSecrets`
  in both (`backend/src/util/redact.ts`, `knowledge/src/lib/redact.ts`). `redactSecrets` masks
  known secret formats in upstream error text, then truncates it to 500 characters.
- Any `.env.example` is tracked; other env files are gitignored.

## Risk scan before search

Every document ingested by the knowledge service is scanned before it can be retrieved
(`knowledge/src/services/risk/`): deterministic pattern checks, plus a model pass when a model is
configured. Production refuses `RISK_SCANNER=none` (`knowledge/src/config/env.ts`). A document
with any finding becomes `needs_review` and is not served until the owner approves it. The scan
never reports a document clean when it could not look: a model failure adds a `scan_failed`
finding and holds the document. Retrieval reads only `ready` documents. The exception
is a `ready` document with no scan record: the boot backfill scans it, and it stays searchable
meanwhile and whatever the scan finds, until the owner acts on the findings.

## Stored files

Uploaded files, the resume PDF included, are in the Supabase Storage bucket `portfolio-files`
(`STORAGE_BUCKET`), which must stay private. The knowledge service reads and writes it with a secret
key and creates no public or signed URLs, so files are reachable only through that service.

## Rate limits and daily caps

- Chat, the fit check and `POST /mcp/public` are rate limited per client
  (`backend/src/routes/chatRateLimit.ts`, `fitcheckRateLimit.ts`, `backend/src/config/publicMcp.ts`).
- The fit check has per-client and global daily caps (`FITCHECK_CLIENT_DAILY_CAP`,
  `FITCHECK_DAILY_CAP`). `search_background` is capped per UTC day, globally and per client, and
  only a few searches a day are recorded in the eval set.
- `POST /contact` sends an email, so it is limited to 3 requests per client per minute, and 10 per
  client and 100 overall per UTC day (`backend/src/routes/contactRateLimit.ts`, in process
  memory). Only valid requests count toward the daily caps, and a 5xx gives its unit back. Over a
  limit it answers 429.
- `GET /resume` has no rate limit today.

## Tests that enforce this

| Rule | Test |
|---|---|
| Route access (private by default) | `backend/src/__tests__/auth/accessControl.test.ts` |
| `AUTH_DEV_BYPASS` production guard | `backend/src/__tests__/config/auth.test.ts` |
| Production startup refuses a runtime role with owner rights | `backend/src/__tests__/services/databaseRole.test.ts` |
| Safe-env allowlist (`getSafeEnv`) | `backend/src/__tests__/env.test.ts` |
| Secret masking | `backend/src/__tests__/util/redact.test.ts`, `knowledge/src/__tests__/redact.test.ts` |
| Lockdown statements and grants | `backend/src/__tests__/db/security.test.ts`, `lockdownStatements.test.ts` |
| Lockdown on a real database | `backend/src/__tests__/db/lockdown*.integration.test.ts` |
| Runtime and worker roles | `backend/src/__tests__/db/appRole.test.ts`, `workerRole.test.ts` |
| Owner gate and proxy | `backend/src/__tests__/routes/knowledgeProxy.test.ts` |
| Key separation | `knowledge/src/__tests__/app.test.ts`, `mcp.test.ts`, `env.test.ts` |
| No query string in the knowledge service's logged `req.url` or "Route ... not found" line | `knowledge/src/__tests__/logging.test.ts` |
| Risk scan | `knowledge/src/__tests__/riskScan.test.ts` |
| Rate limits and caps | `chatRateLimit.test.ts`, `fitcheckRateLimit.test.ts`, `contactRateLimit.test.ts`, `publicMcp.test.ts` (in `backend/src/__tests__/routes/`) |
