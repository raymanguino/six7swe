# Decisions

Short records of the decisions worth explaining: the context, the decision, what
follows from it, and the issue or pull request where it was made. Each record
describes the decision in force today. When a decision changes, its record is
replaced.

- [Retrieval instead of the whole background in the prompt](#retrieval-instead-of-the-whole-background-in-the-prompt)
- [The reranker never fails retrieval](#the-reranker-never-fails-retrieval)
- [A risk scan before anything is searchable](#a-risk-scan-before-anything-is-searchable)
- [Background caches keyed to the corpus version](#background-caches-keyed-to-the-corpus-version)
- [Only the scraper worker launches Chrome](#only-the-scraper-worker-launches-chrome)
- [The knowledge owner gate lives in the backend](#the-knowledge-owner-gate-lives-in-the-backend)
- [The public MCP server lives on the backend](#the-public-mcp-server-lives-on-the-backend)
- [The QA agent stays advisory](#the-qa-agent-stays-advisory)
- [LinkedIn: only the date filter is sent, results load from the guest endpoint](#linkedin-only-the-date-filter-is-sent-results-load-from-the-guest-endpoint)
- [Private by default, from routes to database roles](#private-by-default-from-routes-to-database-roles)
- [Embeddings from OpenAI, chat from MiniMax](#embeddings-from-openai-chat-from-minimax)
- [Railway as infrastructure as code, applied by hand](#railway-as-infrastructure-as-code-applied-by-hand)

## Retrieval instead of the whole background in the prompt

**Context.** The owner's background is a corpus of uploaded documents, too large
to put whole into every prompt. On the `chat:eval` comparison of 10 questions,
retrieved context at k=10 scored a mean of 9.20 against 8.50 for the whole
background, with about 60% of the context.

**Decision.** Every answer about the owner's background comes from
knowledge-service retrieval: chat retrieves for each question, fitcheck uses the
job description as the query, and the job hunter retrieves per job plus one
fixed overall-background query.

**Consequence.** Answers are only as good as retrieval, so the knowledge service
keeps an eval set that is re-run whenever the corpus changes. When retrieval is
down, chat says the background is unavailable instead of guessing.

**Source.** [#80](https://github.com/raymanguino/six7swe/issues/80),
[#122](https://github.com/raymanguino/six7swe/pull/122) (the eval report is a
comment on it), [#213](https://github.com/raymanguino/six7swe/issues/213).

## The reranker never fails retrieval

**Context.** Fitcheck and job matching send whole job descriptions as the query,
and one embedding of a long description is a weak match for short chunks. On
the eval set, Cohere Rerank changed the top chunk on 8 of 10 questions.

**Decision.** Retrieval has a rerank stage (`RERANKER=cohere` in production):
pgvector returns 40 candidates by cosine similarity and Cohere picks the best
`k`. A failed, invalid or slow (over 5 s) rerank falls back to the cosine order
with a warning.

**Consequence.** A Cohere outage degrades ranking, not availability; the hard
failures are config errors at boot, such as a missing `COHERE_API_KEY` with
`RERANKER=cohere`. The eval thresholds stay on cosine similarity, and removing
`RERANKER` turns the stage off with no data change.

**Source.** [#218](https://github.com/raymanguino/six7swe/issues/218),
[#293](https://github.com/raymanguino/six7swe/pull/293),
[#296](https://github.com/raymanguino/six7swe/issues/296).

## A risk scan before anything is searchable

**Context.** Everything uploaded is treated as public: chat answers from it and
quotes it, and the public MCP server returns raw chunks.

**Decision.** Every ingest scans the extracted text before the document can be
searched, with deterministic pattern checks plus a MiniMax pass for risky
categories. A document with no findings becomes `ready`; any finding, or a scan
that cannot finish, holds it in `needs_review`, which retrieval never serves,
until the owner approves it or replaces the file.

**Consequence.** The scan is best effort: the patterns catch only known shapes,
the model pass is a second opinion that can miss things, and the extracted text
is sent to MiniMax. Approving a flagged document makes it servable as it stands.

**Source.** [#212](https://github.com/raymanguino/six7swe/issues/212).

## Background caches keyed to the corpus version

**Context.** The backend caches retrieval results, the job hunter's overall
background and the `/resume` PDF. An upload or delete must reach every replica,
and a cache busted in one process would leave the others stale.

**Decision.** Each cache is keyed to the corpus version from the knowledge
service's `/version`, which an upload or delete moves, and nothing is
invalidated in process (`backend/src/services/knowledge/versionKeyedCache.ts`).
Chat, fitcheck and `/resume` re-read the version at most every 30 s; the job
hunter reads it at the start of every run.

**Consequence.** Every replica picks up a corpus change within 30 s, or on the
next job hunter run, with no invalidation call; a two-replica test checks it.

**Source.** [#213](https://github.com/raymanguino/six7swe/issues/213),
[#217](https://github.com/raymanguino/six7swe/pull/217).

## Only the scraper worker launches Chrome

**Context.** Chrome runs with `--no-sandbox` on Railway, so a renderer exploit
runs code as the Node process's user, which can read that process's
environment. A refresh in the API process would put Chrome next to the public
`/chat` endpoint and every API secret.

**Decision.** The scraper worker (`backend/src/worker.ts`), with few secrets and
its own database role, is the only process that runs refreshes and launches
Chrome. The API's refresh endpoint only queues a `refresh_status` row; rescores
stay in the API because they only score.

**Consequence.** A refresh needs the worker running, locally too. As a guard,
`src/__tests__/apiImportGraph.test.ts` follows literal `require`s
from the API entry point and fails on a `puppeteer*` package or a
`services/jobFetchers/` module. The backend image still includes Chrome, since
the worker shares it.

**Source.** [#127](https://github.com/raymanguino/six7swe/issues/127),
[#244](https://github.com/raymanguino/six7swe/issues/244),
[#254](https://github.com/raymanguino/six7swe/issues/254),
[#267](https://github.com/raymanguino/six7swe/pull/267).

## The knowledge owner gate lives in the backend

**Context.** Only the owner may upload, review or delete knowledge documents,
and the knowledge service is private-network only, with no public domain and
no CORS.

**Decision.** The owner's Knowledge page calls the backend's `/knowledge/*`
proxy (`backend/src/routes/knowledge.ts`), which verifies the Supabase JWT,
requires `sub === OWNER_AUTH_ID` (403 otherwise, and for everyone when
`OWNER_AUTH_ID` is unset), and forwards the request with `KNOWLEDGE_OWNER_KEY`.

**Consequence.** The knowledge service never sees user tokens. The backend
presents the owner key for the proxy; the owner's private `/mcp` has its own
key.

**Source.** [#83](https://github.com/raymanguino/six7swe/issues/83),
[#121](https://github.com/raymanguino/six7swe/pull/121).

## The public MCP server lives on the backend

**Context.** Prospective employers' AI clients should be able to query the
owner's background directly. A Railway public domain on the knowledge service
would expose all of its routes, not just one.

**Decision.** The public MCP server is the backend's `POST /mcp/public`, a
`PUBLIC_ROUTE` with two read-only tools, `search_background` and
`get_resume_pdf`. It calls the knowledge service with the service key and never
calls an owner route; the knowledge service's `/mcp` stays the owner's private
server.

**Consequence.** Each search costs an embedding, so the endpoint has a
per-client rate limit and daily search caps, globally and per client, held in
process memory (one replica).

**Source.** [#205](https://github.com/raymanguino/six7swe/issues/205).

## The QA agent stays advisory

**Context.** The QA agent reviews every pull request with MiniMax. Making its
check a blocking gate was considered; calibration shows its blocker/major
precision is below the 80% target, its recall on independently read pull
requests was 0 of 2, and a second review of the same commit often changes the
outcome ([qa-agent.md](./qa-agent.md#why-it-is-advisory) has the figures).

**Decision.** The agent stays advisory, in `comment-only` mode. Every pull
request gets a human approval, and that approval is the control.

**Consequence.** A blocking check would only add value by replacing a human
review, which depends on recall. `enforce` mode stays in the code and each run
logs the outcome it would have produced. It would be reconsidered to auto-merge
a defined class of non-dependency pull requests on the agent's say-so, with a
plan to measure recall on that class.

**Source.** [#59](https://github.com/raymanguino/six7swe/issues/59) (closed as
not planned, with the final verdicts),
[#51](https://github.com/raymanguino/six7swe/issues/51).

## LinkedIn: only the date filter is sent, results load from the guest endpoint

**Context.** The job hunter scrapes LinkedIn's logged-out job search, which
honours only the date-posted filter
([linkedin-logged-out-filters.md](./linkedin-logged-out-filters.md) has the
test). From the worker's IP, LinkedIn answers `/jobs/search/` with HTTP 429.

**Decision.** Only `f_TPR` is sent; experience level and employment type are
applied after scraping, from each job page. Every batch, the first included,
loads from the guest endpoint `seeMoreJobPostings/search` in batches of 10, up
to `LINKEDIN_MAX_EXTRA_BATCHES` extra batches (24 on the job worker, about 250
results; 5 by default).

**Consequence.** A blocked first batch fails the search after one retry. A later
batch that is blocked, empty or only duplicates ends loading and keeps what was
found. The workplace-type and verified-only profile columns are unused.

**Source.** [#340](https://github.com/raymanguino/six7swe/issues/340),
[#350](https://github.com/raymanguino/six7swe/issues/350),
[#351](https://github.com/raymanguino/six7swe/issues/351),
[#399](https://github.com/raymanguino/six7swe/pull/399),
[#404](https://github.com/raymanguino/six7swe/issues/404).

## Private by default, from routes to database roles

**Context.** An endpoint, table or role is easy to expose by mistake. Supabase
grants the `anon` and `authenticated` roles full privileges on `public` tables,
the anon key ships in the browser bundle, and a process holding the table
owner's URL could change the schema.

**Decision.** Routes are private by default and opt out with `PUBLIC_ROUTE`
(`backend/src/routes/access.ts`); `AUTH_DEV_BYPASS` is local-only and refused in
production. `db:secure` runs after every migration and enables row level
security, revoking the browser roles' grants and default privileges on what the
owner role creates. The API and the scraper worker each connect as a non-owner
role and, in production, refuse to start if it holds owner rights.

**Consequence.** A new route, or a table or function the owner creates, is
closed until opened on purpose; other roles' routines are listed in the deploy
log for a manual check. A leaked runtime environment exposes row access, not
DDL. [security.md](./security.md) has the full model.

**Source.** [#35](https://github.com/raymanguino/six7swe/pull/35),
[#127](https://github.com/raymanguino/six7swe/issues/127),
[#242](https://github.com/raymanguino/six7swe/issues/242),
[#243](https://github.com/raymanguino/six7swe/issues/243).

## Embeddings from OpenAI, chat from MiniMax

**Context.** MiniMax is the app's LLM provider: chat, fitcheck, job scoring, the
risk scan, the eval answerer and the QA agent all call its chat completions API.
Retrieval needs an embedding model.

**Decision.** Embeddings use OpenAI `text-embedding-3-small` (1536 dimensions)
through an OpenAI-compatible client that can also target OpenRouter. Embedding
providers are kept apart from chat providers (`EMBEDDING_PROVIDERS` in
`knowledge/src/config/env.ts`), so MiniMax cannot be the `EMBEDDER`.

**Consequence.** The knowledge service needs `OPENAI_API_KEY` as well as the
MiniMax keys. The embedding column and the eval thresholds are fixed to this
model, so changing it means re-embedding the corpus and re-tuning them.

**Source.** [#82](https://github.com/raymanguino/six7swe/issues/82),
[#90](https://github.com/raymanguino/six7swe/pull/90),
[#129](https://github.com/raymanguino/six7swe/pull/129).

## Railway as infrastructure as code, applied by hand

**Context.** Railway no longer supports `railway.json` (Config as Code).

**Decision.** Every service is declared in `.railway/railway.ts`, which Railway
does not read on deploy: a change is applied by hand with `railway config plan`
then `railway config apply`. Variables are managed, so an apply is declarative,
and secrets are `preserve()`. CI type-checks the file and never applies it.

**Consequence.** Changes are reviewed as a plan before they apply. A variable
missing from the file is deleted on the next apply, so applying from `main`
before a branch that adds variables has merged removes them. The Windows
workaround is in
[Changing Railway config](./deployment.md#changing-railway-config).

**Source.** [#102](https://github.com/raymanguino/six7swe/issues/102),
[#103](https://github.com/raymanguino/six7swe/pull/103).
