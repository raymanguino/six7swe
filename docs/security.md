# Security model

How the system is protected today.

To report a vulnerability, use "Report a vulnerability" on the repository's Security tab. Do not open a public issue.

## Routes are private by default

Every backend route requires an authenticated user unless it opts out with `PUBLIC_ROUTE`
(`backend/src/routes/access.ts`). The auth plugin skips token verification only for public
routes, and `requireAuthenticatedUser` answers 401 for any other route without a user. A URL
that matches no route gets the 404 handler, whatever token was sent.

Auth verifies Supabase JWTs against the project's JWKS (`backend/src/services/auth/`).
`AUTH_DEV_BYPASS=true` is for local use only. The identity key is the token's `sub` (`auth_id`),
not the email.

## The owner gate

The knowledge base belongs to one owner (`OWNER_AUTH_ID`). The owner's page calls the backend's
`/knowledge/*` proxy (`backend/src/routes/knowledge.ts`), which verifies the JWT, requires
`sub === OWNER_AUTH_ID` (403 otherwise), and forwards with `KNOWLEDGE_OWNER_KEY`. The user's token
is never forwarded.

## Knowledge service keys

The knowledge service (`knowledge/src/plugins/serviceAuth.ts`) is reachable only on Railway's
private network. Every route requires credentials unless declared public, and a route that
declares no access mode is treated as `service`.

| Key | Header | Opens |
|---|---|---|
| `KNOWLEDGE_SERVICE_KEY` | `x-knowledge-key` | `service` routes (backend retrieval) |
| `KNOWLEDGE_OWNER_KEY` | `x-knowledge-key` | `owner` routes (held by the backend proxy) |
| `KNOWLEDGE_MCP_KEY` | `Authorization: Bearer` | `mcp` routes (the owner's private MCP); unset closes them |

Each key opens only its own routes: another mode's key gets 401. Keys are at least 32 characters,
must differ from each other (`knowledge/src/config/env.ts`), and are compared in constant time.
An `mcp` request with any query string is rejected, so a key never lands in logs.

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

`pnpm run db:secure` applies these and must run after every migration. `db:reset` runs it, and the
Railway pre-deploy runs `db:deploy` (`db:migrate`, then `db:secure`). See [`deployment.md`](./deployment.md),
"Database roles".

## Secrets in output

- `GET /` returns only `getSafeEnv()`: `NODE_ENV`, `PORT` and `HOST`
  (`backend/src/config/env.ts`).
- The logger removes `req.headers.authorization`, `x-api-key`, `x-brain-key` and `set-cookie`
  (`backend/src/util/logError.ts`).
- `redactSecrets` masks secret formats in upstream error bodies (`backend/src/util/redact.ts`).
- Env files other than `backend/.env.example` are gitignored.

## Risk scan before search

Every document ingested by the knowledge service is scanned before it can be retrieved
(`knowledge/src/services/risk/`): deterministic pattern checks, plus a model pass when a model is
configured. A document with any finding becomes `needs_review` and is not served until the owner
approves it. The scan never reports a document clean when it could not look: a model failure adds
a `scan_failed` finding and holds the document. Retrieval reads only `ready` documents.

## Rate limits and daily caps

- Chat: 10 requests a minute per client (`backend/src/routes/chatRateLimit.ts`).
- Fit check: 5 a minute, plus per-client and global daily caps
  (`FITCHECK_CLIENT_DAILY_CAP`, `FITCHECK_DAILY_CAP`).
- Public MCP (`POST /mcp/public`): a per-client rate limit, and `search_background` calls capped
  per UTC day, globally and per client (`backend/src/config/publicMcp.ts`). Only a few searches
  a day are recorded in the eval set.

The daily caps live in process memory: the backend runs one replica, and a restart resets the day.

## Tests that enforce this

| Rule | Test |
|---|---|
| Health route exposes no secrets | `backend/src/__tests__/env.test.ts` |
| Secret masking | `backend/src/__tests__/util/redact.test.ts` |
| Lockdown statements and grants | `backend/src/__tests__/db/security.test.ts`, `lockdownStatements.test.ts` |
| Lockdown on a real database | `backend/src/__tests__/db/lockdown*.integration.test.ts` |
| Runtime and worker roles | `backend/src/__tests__/db/appRole.test.ts`, `workerRole.test.ts` |
| Owner gate and proxy | `backend/src/__tests__/routes/knowledgeProxy.test.ts` |
| Key separation | `knowledge/src/__tests__/app.test.ts` |
| Risk scan | `knowledge/src/__tests__/riskScan.test.ts` |
| Rate limits and caps | `chatRateLimit.test.ts`, `fitcheckRateLimit.test.ts`, `publicMcp.test.ts` (in `backend/src/__tests__/routes/`) |
