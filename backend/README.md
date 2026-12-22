# @six7swe/backend

The Fastify API behind both products, and the job hunter's scraper worker. TypeScript, Drizzle ORM on Supabase Postgres, MiniMax for the AI endpoints and Resend for the contact form.

- **Portfolio** (public): chat, the fit check, the contact form, the resume download and the public MCP server. No database; the owner's background comes from the [knowledge service](../knowledge/README.md).
- **Job hunter** (`/job-hunt/*`, signed in): search profiles, LinkedIn refreshes and scored matches.
- **Knowledge proxy** (`/knowledge/*`, owner only): the Knowledge page's way into the knowledge service.

Routes are private by default; each declares its access with `src/routes/access.ts`.

## Run it

From the repository root (Node 26, pnpm, the Supabase CLI and Docker):

```sh
pnpm install
supabase start
cp backend/.env.example backend/.env             # add your API keys
pnpm --filter @six7swe/backend db:migrate
pnpm dev                                         # http://localhost:3000
```

Every variable is described in [`.env.example`](./.env.example). The full walkthrough, including sign-in, the knowledge service and seed data, is in [docs/setup.md](../docs/setup.md).

## Test it

```sh
pnpm --filter @six7swe/backend test
pnpm --filter @six7swe/backend test:watch
pnpm --filter @six7swe/backend test:coverage
```

The unit tests need no database. The lockdown integration tests run only when `LOCKDOWN_TEST_DATABASE_URL` is set, as in CI. [`api/`](../api/README.md) has runnable Bruno examples for the HTTP routes. To call the public MCP server:

```sh
curl -X POST http://localhost:3000/mcp/public \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"search_background","arguments":{"query":"distributed systems","k":3}}}'
```

## Scripts

Run these from `backend/` with `pnpm run <script>`. The `db:migrate`, `db:secure`, `db:reset` and `db:seed` scripts use the local database, or the hosted one with `-- --remote` (which reads `.env.remote`).

| Script | Purpose |
|---|---|
| `worker:dev` | Run the scraper worker, which runs the queued refreshes |
| `jobs:refresh -- --profile <id> [--wait]` | Queue a refresh for the worker |
| `browsers:install` | Install the Chrome the worker launches |
| `db:generate` | Write a migration from a schema change |
| `db:migrate` | Apply the pending migrations |
| `db:secure` | Lock the database down; run it after every migration ([docs/security.md](../docs/security.md#database-lockdown)) |
| `db:reset` | Drop `public` and replay the migrations; `-- --seed` adds development data |
| `db:seed` | Insert the development users and profiles |
| `db:studio` | Open Drizzle Studio |
| `chat:eval` | Compare chat answers from retrieval and from the whole background |

## Project structure

```text
src/
├── index.ts       # API entry point: hooks, health check
├── worker.ts      # Scraper worker entry point; the only process that launches Chrome
├── config/        # Environment parsing
├── data/          # Chat and fit-check context from retrieval
├── db/            # Client, schema/, queries per domain (api/), roles and lockdown
├── domain/        # Pure logic, no IO
│   ├── chatEval/  # The chat:eval comparison
│   ├── jobHunt/   # Scoring, refresh state, filtering, search window
│   └── qa/        # The QA agent's diff budget, review and verdicts
├── plugins/       # Fastify decorators (auth, services)
├── routes/        # access.ts, portfolio.ts, publicMcp.ts, jobHunt.ts, knowledge.ts, handlers/
├── services/
│   ├── ai/           # Chat, fit check, job matcher, PR review, prompts/
│   ├── auth/         # Supabase JWT verification
│   ├── github/       # GitHub API client for the QA agent
│   ├── jobFetchers/  # Puppeteer scrapers
│   ├── jobHunt/      # Refresh queue, worker loop, scheduler, recovery
│   ├── knowledge/    # Knowledge service clients, owner gate, version-keyed cache
│   └── publicMcp/    # The public MCP server and its daily caps
├── util/          # Retry, hashing, redaction, logging
└── __tests__/
```

## More

- [docs/architecture.md](../docs/architecture.md): how the products fit together, the route modules and the environment variables
- [docs/rag-pipeline.md](../docs/rag-pipeline.md): retrieval, the public endpoints' limits and the public MCP server
- [docs/job-hunter.md](../docs/job-hunter.md): refreshes, scoring and the database tables
- [docs/security.md](../docs/security.md): auth, database roles and secrets
- [docs/deployment.md](../docs/deployment.md): Railway, the hosted database and the Docker image
- [docs/qa-agent.md](../docs/qa-agent.md): the pull request review agent
