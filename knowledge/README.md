# @six7swe/knowledge

The knowledge service holds the owner's professional background: resumes and supporting documents (PDF, Markdown, text). It scans, chunks and embeds each upload, and serves vector retrieval (pgvector) with an optional rerank stage. It is the only source of that background: chat, the fit check and the job hunter retrieve their context from it, and the backend's `/resume` serves its primary resume.

It is a separate ESM service (Fastify, Drizzle), on a private network only. Everything uploaded is treated as public, so a risk scan holds anything it flags until the owner approves it.

## Run it

From the repository root, with the local Supabase stack running (`supabase start`):

```sh
cp knowledge/.env.example knowledge/.env          # set the two keys and OWNER_AUTH_ID
pnpm --filter @six7swe/knowledge db:migrate
pnpm dev:knowledge                                # http://127.0.0.1:3100
```

The example file runs offline (`EMBEDDER=hashing`, `FILE_STORE=local`), so no API key is needed. Every variable is described in [`.env.example`](./.env.example). To connect the backend and use the Knowledge page, see [docs/setup.md](../docs/setup.md#6-background-and-resume).

To upload a file and query it, load the keys into the shell first (the file is plain `KEY=value` lines):

```sh
. knowledge/.env
curl -X POST "http://127.0.0.1:3100/documents?kind=resume" -H "x-knowledge-key: $KNOWLEDGE_OWNER_KEY" \
  -F file=@resume.pdf
curl -X POST http://127.0.0.1:3100/retrieve -H "x-knowledge-key: $KNOWLEDGE_SERVICE_KEY" \
  -H 'content-type: application/json' -d '{"query":"distributed systems experience"}'
```

## Test it

```sh
pnpm --filter @six7swe/knowledge test
pnpm --filter @six7swe/knowledge typecheck
```

The unit tests need no database. One behavioural suite (`src/__tests__/support/repositoryContract.ts`) runs against both the in-memory repository and the Drizzle one, so the test double cannot drift from the real thing. The Postgres suite runs when `KNOWLEDGE_TEST_DATABASE_URL` points at a migrated database and is skipped otherwise; in CI it is required. Each test writes under its own random owner id and its rows are removed afterwards:

```sh
KNOWLEDGE_TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres \
  pnpm --filter @six7swe/knowledge test
```

## The wire contract

[`packages/knowledge-types`](../packages/knowledge-types) (`@six7swe/knowledge-types`) holds the Zod schemas and types this service shares with the backend; `src/contract.ts` re-exports it, and the database enums derive from it. It compiles to CommonJS in `dist/`, which `pnpm install` does not build. The `build`, `typecheck`, `test` and root `dev:knowledge` scripts build it first; anything else that reads it, such as an editor, needs `pnpm build:types` after a change.

## More

- [docs/rag-pipeline.md](../docs/rag-pipeline.md): ingestion, the risk scan, retrieval, the reranker, the eval set, the [routes](../docs/rag-pipeline.md#service-api) and the private MCP server
- [docs/deployment.md](../docs/deployment.md#8-knowledge-service): variables, the database and its migrations, and the first deploy
- [docs/security.md](../docs/security.md#knowledge-service-keys): the owner gate and the service's keys
- [docs/decisions.md](../docs/decisions.md): why it is built this way
