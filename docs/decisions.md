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

- **Context.** Chat used to put the whole resume and every content section into
  each prompt, and the job matcher used a resume pasted into each search
  profile. Nothing handled uploads, PDF parsing or embeddings.
- **Decision.** Every answer about the owner's background comes from
  knowledge-service retrieval: chat retrieves for each question, fitcheck uses
  the job description as the query, and the job hunter retrieves per job plus
  one fixed overall-background query. There is no other background source.
- **Evidence.** `pnpm --filter @six7swe/backend chat:eval` answers each eval
  question twice with the production prompt and model, once with the whole
  background stuffed in and once with retrieved chunks, and a blind judge
  scores both. On 10 questions, retrieved context at k=10 scored a mean of 9.20
  against 8.50 for the stuffed context, with 24,000 to 27,500 characters of
  context instead of 45,000. Retrieval lost 6 questions by at most 2 points; the
  stuffed context's two misses were larger (2 and 5 out of 10, where retrieval
  scored 10).
- **Consequence.** The answers can only be as good as retrieval, so the
  knowledge service carries an eval set that is re-run whenever the corpus
  changes. When retrieval is down, chat says the background is unavailable
  instead of guessing.
- **Source.** [#80](https://github.com/raymanguino/six7swe/issues/80),
  [#122](https://github.com/raymanguino/six7swe/pull/122) (the eval report is a
  comment on it), [#213](https://github.com/raymanguino/six7swe/issues/213).

## The reranker never fails retrieval

- **Context.** Fitcheck and job matching send whole job descriptions as the
  query, and one embedding of a long, multi-part description is a weak match
  for short background chunks. A cross-encoder reads the query and each chunk
  together. Turning on Cohere Rerank changed the chunks on all 10 eval
  questions, replaced 26 of 60 chunks, and changed the top chunk on 8.
- **Decision.** Retrieval has a rerank stage (`RERANKER=cohere` in production):
  pgvector returns 40 candidates by cosine similarity and Cohere picks the best
  `k`. A failed, invalid or slow (over 5 s) rerank falls back to the cosine
  order with a warning. Retrieval never fails because of the reranker.
- **Consequence.** A Cohere outage degrades ranking, not availability. The only
  hard failure is a missing `COHERE_API_KEY` with `RERANKER=cohere`, which stops
  the service at boot. Chunks keep their cosine `similarity`, and the eval gap
  and off-topic thresholds stay on cosine. Removing `RERANKER` turns the stage
  off with no data change.
- **Source.** [#218](https://github.com/raymanguino/six7swe/issues/218),
  [#293](https://github.com/raymanguino/six7swe/pull/293),
  [#296](https://github.com/raymanguino/six7swe/issues/296).

## A risk scan before anything is searchable

- **Context.** Everything uploaded is treated as public: chat answers from it
  and quotes it, and the public MCP server returns raw chunks.
- **Decision.** Every ingest scans the extracted text before the document can be
  searched: deterministic checks (contact details, addresses, credential shapes,
  text aimed at the scan) plus a MiniMax pass for risky categories such as
  compensation, confidential material or remarks about named people. No
  findings: the document becomes `ready`. Any finding: it becomes
  `needs_review`, which retrieval never serves, until the owner approves it or
  replaces the file. A scan that cannot finish holds the document for review; it
  never becomes `ready` unscanned.
- **Consequence.** The deterministic checks run even when the model is steered
  or down, so the model alone cannot clear a document. There is no in-app text
  editing, so the stored file and its searchable text never diverge.
- **Source.** [#212](https://github.com/raymanguino/six7swe/issues/212).

## Background caches keyed to the corpus version

- **Context.** The backend caches retrieval results, the job hunter's overall
  background and the `/resume` PDF. An upload or delete in the knowledge service
  must reach every backend replica, and a cache busted in one process would
  leave the others stale.
- **Decision.** Each cache is keyed to the corpus version that the knowledge
  service's `/version` reports, which an upload or delete moves. Nothing is
  invalidated in process (`backend/src/services/knowledge/versionKeyedCache.ts`).
  Chat, fitcheck and `/resume` re-read the version at most every 30 s; the job
  hunter reads it at the start of every run.
- **Consequence.** Every replica picks up a corpus change within 30 s, or on
  the next job hunter run, with no invalidation call. A test runs two replicas
  against one fake knowledge service and checks that both see a change.
- **Source.** [#213](https://github.com/raymanguino/six7swe/issues/213),
  [#217](https://github.com/raymanguino/six7swe/pull/217).

## Only the scraper worker launches Chrome

- **Context.** Chrome runs with `--no-sandbox` on Railway, so a renderer exploit
  runs code as the Node process's user, which can read that process's
  environment. A refresh in the API process put Chrome next to the public
  `/chat` endpoint and every API secret.
- **Decision.** The scraper worker (`backend/src/worker.ts`) is the only process
  that runs refreshes and launches Chrome. It holds a small set of secrets and
  its own database role. The API's refresh endpoint only queues a
  `refresh_status` row, and the worker claims and runs it. Rescores stay in the
  API because they only score. `src/__tests__/apiImportGraph.test.ts` walks
  every module reachable from the API's entry point and fails if puppeteer or a
  scraper module is reached.
- **Consequence.** A refresh needs the worker running, locally too
  (`pnpm --filter @six7swe/backend worker:dev`). The backend image still
  includes Chrome, because the worker is built from the same image.
- **Source.** [#127](https://github.com/raymanguino/six7swe/issues/127),
  [#244](https://github.com/raymanguino/six7swe/issues/244),
  [#254](https://github.com/raymanguino/six7swe/issues/254),
  [#267](https://github.com/raymanguino/six7swe/pull/267).

## The knowledge owner gate lives in the backend

- **Context.** Only the owner may upload, review or delete knowledge documents.
  The knowledge service is private-network only, with no public domain and no
  CORS.
- **Decision.** The owner's Knowledge page calls the backend's `/knowledge/*`
  proxy (`backend/src/routes/knowledge.ts`). The backend verifies the Supabase
  JWT, requires `sub === OWNER_AUTH_ID` (403 otherwise), and forwards the
  request with `KNOWLEDGE_OWNER_KEY`. It never forwards the user's token.
- **Consequence.** The knowledge service never sees user tokens, and the owner
  key is its only owner credential, held only by the backend.
- **Source.** [#83](https://github.com/raymanguino/six7swe/issues/83),
  [#121](https://github.com/raymanguino/six7swe/pull/121).

## The public MCP server lives on the backend

- **Context.** Prospective employers' AI clients should be able to query the
  owner's background directly. The knowledge service is private-network only,
  and a Railway public domain would expose all of its routes, not just one.
- **Decision.** The public MCP server is the backend's `POST /mcp/public`, a
  `PUBLIC_ROUTE` with two read-only tools, `search_background` and
  `get_resume_pdf`. It calls the knowledge service with the service key and
  never calls an owner route. The knowledge service's `/mcp` stays the owner's
  private server.
- **Consequence.** The public server needs its own limits, because each search
  costs an embedding: a per-client rate limit and daily caps on searches,
  globally and per client, held in process memory (one replica).
- **Source.** [#205](https://github.com/raymanguino/six7swe/issues/205).

## The QA agent stays advisory

- **Context.** The QA agent reviews every pull request with MiniMax
  ([qa-agent.md](./qa-agent.md)). A phase 2 would have made its check a
  blocking gate. Calibration of its judged findings, against an 80% precision
  target:
  - blocker/major precision was 66.7% on prompt v7 (9 findings) and 47.1% across
    all prompt versions;
  - recall was 0 of 2 defects on pull requests read independently;
  - a second review of the same, unchanged commit changed the enforce-mode
    outcome on 35.3% of commits (6 of 17), where the target was a few percent.
- **Decision.** The agent stays advisory, in `comment-only` mode. Every pull
  request gets a human approval, and that approval is the control. A blocking
  check only adds value if it replaces a human review, for example by
  auto-merging a class of pull requests the agent passes, and that depends on
  recall.
- **Consequence.** `enforce` mode stays in the code, and each run still logs
  the outcome it would have produced. What would reopen it: wanting to
  auto-merge a defined class of non-dependency pull requests on the agent's
  say-so, with a plan to measure recall on that class.
- **Source.** [#59](https://github.com/raymanguino/six7swe/issues/59) (closed as
  not planned, 2026-12-14, with the final verdicts),
  [#51](https://github.com/raymanguino/six7swe/issues/51).

## LinkedIn: only the date filter is sent, results load from the guest endpoint

- **Context.** The job hunter scrapes LinkedIn's logged-out job search. A test by
  hand showed that it honours the date-posted filter (`f_TPR`) and ignores
  experience level, employment type, workplace type and verified-only
  ([linkedin-logged-out-filters.md](./linkedin-logged-out-filters.md)). A
  search page lists only about 60 cards, and from the worker's IP LinkedIn
  answers `/jobs/search/` with HTTP 429 and a sign-in page.
- **Decision.**
  - Only `f_TPR` is sent. Experience level and employment type are applied after
    scraping, from each job page's criteria list.
  - Every batch, the first included, loads from the guest endpoint
    `seeMoreJobPostings/search`, stepping `start` by the cards each response
    returned. Loading stops at the batch limit, an empty batch, a batch of only
    duplicates, or the first sign-in wall or challenge, and keeps what was
    found. Batches are 2.5 s apart.
  - The batch limit is `LINKEDIN_MAX_EXTRA_BATCHES`: 24 on the job worker (about
    250 results, the depth of a manual search), 5 by default, capped at 24.
- **Consequence.** The workplace-type and verified-only profile columns stay in
  the database but nothing uses them: logged-out job pages show neither. A
  full run takes about 1.5 minutes more scraping and up to about 190 more
  scoring calls than the default limit.
- **Source.** [#340](https://github.com/raymanguino/six7swe/issues/340),
  [#350](https://github.com/raymanguino/six7swe/issues/350),
  [#351](https://github.com/raymanguino/six7swe/issues/351),
  [#399](https://github.com/raymanguino/six7swe/pull/399),
  [#404](https://github.com/raymanguino/six7swe/issues/404).

## Private by default, from routes to database roles

- **Context.** A hardcoded list of public routes made it easy to expose a new
  endpoint by mistake. Supabase grants the `anon` and `authenticated` roles
  full privileges on every `public` table, the anon key ships in the browser
  bundle, and the backend used to connect as the table owner.
- **Decision.**
  - **Routes** are private by default and opt out with `PUBLIC_ROUTE`
    (`backend/src/routes/access.ts`). Auth verifies Supabase JWTs against the
    project JWKS.
  - **The database lockdown** (`db:secure`, run after every migration in the
    pre-deploy) enables row level security on every application table with no
    policy for `anon` or `authenticated`, and revokes their grants and the
    default privileges, function execution included.
  - **Runtime roles.** The API connects as a role that reads and writes the
    tables but owns none of them; migrations use the owner through
    `DATABASE_MIGRATION_URL`, which the start command strips. The scraper
    worker has its own role, limited to the job tables it needs. Both refuse to
    start in production if their role holds owner rights.
- **Consequence.** A new route, table or function is closed until it is opened
  on purpose. A process that leaks its environment exposes row access, not
  DDL.
- **Source.** [#35](https://github.com/raymanguino/six7swe/pull/35),
  [#127](https://github.com/raymanguino/six7swe/issues/127),
  [#242](https://github.com/raymanguino/six7swe/issues/242),
  [#243](https://github.com/raymanguino/six7swe/issues/243). The route default
  came with the split into two products (commit `dc8822a`).

## Embeddings from OpenAI, chat from MiniMax

- **Context.** MiniMax is the app's LLM provider: chat, fitcheck, job scoring,
  the risk scan, the eval answerer and the QA agent all call its chat
  completions API. Retrieval needs an embedding model.
- **Decision.** Embeddings use OpenAI `text-embedding-3-small` (1536
  dimensions) through an OpenAI-compatible client that can also target
  OpenRouter. The knowledge service keeps embedding providers apart from chat
  providers (`EMBEDDING_PROVIDERS` in `knowledge/src/config/env.ts`), so MiniMax
  cannot be set as the `EMBEDDER`.
- **Consequence.** The knowledge service needs `OPENAI_API_KEY` as well as the
  MiniMax keys. The `chunks.embedding` column is fixed at 1536 dimensions, and
  the eval thresholds are tuned for this model, so changing the embedder means
  re-embedding the corpus and re-tuning them.
- **Source.** [#82](https://github.com/raymanguino/six7swe/issues/82),
  [#90](https://github.com/raymanguino/six7swe/pull/90),
  [#129](https://github.com/raymanguino/six7swe/pull/129).

## Railway as infrastructure as code, applied by hand

- **Context.** Railway retired Config as Code (`railway.json`) on 2026-12-01.
- **Decision.** Every service is declared in `.railway/railway.ts`. Railway does
  not read it on deploy: a change is applied by hand with `railway config plan`
  then `railway config apply`. Variables are managed, so an apply is
  declarative, and secrets are listed as `preserve()`, which keeps the value
  already set in Railway. CI type-checks the file and never applies it.
- **Consequence.** A variable missing from the file is deleted on the next apply,
  so applying from `main` before a branch that adds variables has merged
  removes them. Read the plan before every apply. The Windows `PATH` workaround
  for `railway config` is in
  [Changing Railway config](../DEPLOYMENT.md#changing-railway-config).
- **Source.** [#102](https://github.com/raymanguino/six7swe/issues/102),
  [#103](https://github.com/raymanguino/six7swe/pull/103).
