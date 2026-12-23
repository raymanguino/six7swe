# RAG pipeline

How the owner's background gets into the knowledge service, how it is retrieved, and how chat, the fit check, the job hunter and the public MCP server use it. Retrieval is the only source of background: when it is unavailable, chat says so and the fit check ends with an `error` event.

This page covers the pipeline end to end, and the knowledge service's [routes](#service-api). Its environment variables, database and deploy steps are in [deployment.md](./deployment.md#8-knowledge-service), and running it locally is in [setup.md](./setup.md#6-background-and-resume).

## Ingestion

The owner uploads a PDF, Markdown or plain-text file on the Knowledge page (`/hunter/knowledge`), through the backend's owner proxy. The knowledge service stores the bytes, creates a `pending` document row and queues it. One serial queue ingests one document at a time (`knowledge/src/services/ingestion/pipeline.ts`).

```mermaid
flowchart TD
  upload["Upload (.pdf, .md, .txt)"] --> store["File store + documents row: pending"]
  store --> queue["Serial ingestion queue"]
  queue --> processing["Mark processing"]
  processing --> extract["Extract text (unpdf for PDF; md/txt decoded)"]
  extract --> scan["Risk scan: deterministic patterns + MiniMax pass"]
  scan --> chunk{"Markdown?"}
  chunk -- yes --> sections["Split at headings, pack sections up to 700 tokens; window long sections"]
  chunk -- no --> windows["~700-token windows, 15% overlap"]
  sections --> embed["Embed heading path + content: text-embedding-3-small, 1536 dimensions"]
  windows --> embed
  embed --> tx["One transaction: replace chunks, store findings"]
  tx --> findings{"Any finding?"}
  findings -- no --> ready["ready; bump corpus_version"]
  findings -- yes --> review["needs_review; not served, version unchanged"]
  review -- "owner approves" --> ready
  extract -. failure .-> failed["failed, with a short reason"]
  embed -. failure .-> failed
```

- **Text extraction.** PDFs go through `unpdf`, with pages merged; Markdown and text files are decoded. A PDF with no extractable text (scanned images) fails with a message that says so.
- **Risk scan** (`knowledge/src/services/risk/`). Everything uploaded is treated as public, since chat answers from it and quotes it. The scan is best effort, and the owner's approval is the final check.
  - _Deterministic checks_ always run and cannot be talked out of a finding: email addresses, phone numbers, US- and Canadian-style postal addresses (street addresses with common English suffixes, PO boxes, Canadian postal codes, US "City, ST 12345"), common credential formats (PEM key headers, AWS access key ids, GitHub tokens, `sk-` keys, `password:`-style assignments) and phrases aimed at the scan itself.
  - _Pattern rules._ The checks for phrases aimed at the scan read an NFKC-normalised copy with zero-width characters removed, so disguised letters do not slip past. Every pattern must stay bounded or anchored, so that it runs in linear time over a whole document.
  - _The MiniMax pass_ covers the rest (personal details, compensation, confidential material and similar) on a best-effort basis; it reads the document, so the document can try to steer it. It reads 20,000-character windows, at most 8, and gives up after 5 minutes. Text beyond about 160,000 characters is not scanned and adds a note, which holds the document like a finding. Production refuses to run without the model pass. With `RISK_SCANNER` unset, the model pass runs when `MINIMAX_API_KEY` is set; otherwise only the deterministic checks do.
  - _What the model looks for:_ personal contact details, a home address, compensation, references' details, employer-confidential or NDA material, health, family or immigration details, credentials, and negative remarks about named people or employers. The document is sent to MiniMax as delimited data, with the task restated after it.
  - _Findings_ are stored with the document: category, source (`pattern`, `model` or `scan`), excerpt, reason and character offset. At most 100 are kept; past that, the last one says how many more there were. Credentials are stored masked (a short prefix and the length), and logs carry only finding counts, never excerpts.
  - _On a new upload or a re-upload_, any finding holds the document in `needs_review`, which retrieval never serves, until the owner approves or deletes it. A scan that cannot finish adds a `scan_failed` finding, so a document never becomes `ready` unscanned. Uploading the same bytes again rescans a document only when its scan failed or its ingest `failed`; a document flagged for its content stays held.
  - _The exception_ is a `ready` document with no scan record. The boot backfill (`knowledge/src/services/risk/backfill.ts`) scans it once, and it stays searchable meanwhile and whatever the scan finds; the owner reviews the findings on the Knowledge page. A backfill scan whose model pass did not finish records nothing and is retried on the next boot. With no scan model configured the backfill does not run.
- **Chunking** (`knowledge/src/services/ingestion/chunk.ts`). Markdown is split into sections at ATX headings (ignoring fenced code), and consecutive sections are packed into one chunk while they fit 700 estimated tokens (about four characters per token). A packed chunk is labelled with the deepest heading path its sections share, such as `Experience > Acme`. A section longer than the limit, and any PDF or text file, falls back to a sliding window of at most 700 tokens over paragraphs, then sentences, then words, repeating up to 15% of each window at the start of the next.
- **Embedding.** The heading path and the content are embedded together, in batches of 64, with OpenAI's `text-embedding-3-small` (1536 dimensions; OpenRouter serves the same model). The column is `vector(1536)`, so any `EMBEDDING_MODEL` override must output 1536 dimensions.
- **Commit.** One transaction, under a per-owner lock, deletes the document's old chunks, inserts the new ones, stores the extracted text and the findings, and sets the status. A clean document becomes `ready` and bumps the owner's `corpus_version`. A flagged one becomes `needs_review` and leaves the version alone, since its chunks are not served; approving it later makes it `ready` and bumps the version then.
- **Failures.** Any failure marks the document `failed` with a short, user-facing reason; details go to the logs only. Re-uploading the file retries it. After a failed re-ingest the previous chunks stay in the table but are not served, since retrieval reads only `ready` documents.

### MiniMax calls

The risk scan and the eval answerer share one client (`knowledge/src/services/llm/minimax.ts`).

- An error reported inside a 200 response (`base_resp`) counts as a failure. A 429 is retried once with `MINIMAX_API_KEY_SECONDARY`, when set.
- Reasoning shares the 8,192-token completion budget with the answer. A reply cut off before any answer is a failure, and the risk scan also rejects a partial one.
- A failed scan shows the owner a fixed message in its `scan_failed` finding; a failed eval answer is left empty. MiniMax's own error text is redacted and goes to the logs only.

### Documents

- **Duplicates.** Uploading the bytes of a `ready` document again is a no-op and never changes which resume is primary. Re-uploading a file left `pending` or `processing` with nothing working on it stores the bytes again and retries it.
- **Recovery.** Ingestion runs in-process, with each document's status in the database, so documents left `pending` or `processing` are queued again on boot. On shutdown the service stops taking requests, drops queued documents (they stay `pending`) and waits up to 20 s for the one in progress.
- **Primary resume.** Whenever a resume finishes ingesting or is approved, or the primary is deleted, the newest (by upload time) `ready` resume becomes primary. One that failed or is held for review is never made primary. The owner can pick another `ready` resume, which holds until the rule next applies. A primary whose re-ingest fails stays primary until then.
- **Approval.** "Approve as is" on the Knowledge page makes a held document `ready` and records `approved_at`. There is no in-app editing, so the stored file and its searchable text never diverge.
- **Replacing.** The Knowledge page uploads the new file, waits until it is `ready`, and only then deletes the old one. If the scan holds the new file, a searchable old one is kept until the owner approves the new one on the page (after a reload, the owner deletes the old one by hand); an old one that is itself held is deleted at once. If the new file fails, or is still processing after 5 minutes, the old one is kept.
- **Deleting** a queued document also removes it from the queue, so it is never processed.

## Corpus version

`corpus_version` (table `knowledge.corpus_state`, one row per owner) increases whenever the set of chunks retrieval can see, or the primary resume, changes: an ingest finishes clean, a held document is approved into `ready`, a ready document is deleted, a ready document leaves `ready` because a re-ingest started or failed, or the primary resume is set or deleted. Approving a document that is already `ready` (a backfill finding) only records the approval and leaves the version alone. `GET /version` returns it, and every `/retrieve` response carries the version it was read at. It is the only cache key and the only invalidation signal anywhere downstream (see [Caching](#caching)).

## Retrieval

`POST /retrieve` (service key) and `POST /search` (owner key) take a query of at most 2,000 characters and a `k` from 1 to 20 (default 6). Both run the same code (`knowledge/src/services/retrieval.ts`).

```mermaid
sequenceDiagram
  participant C as Caller (backend)
  participant K as Knowledge service
  participant E as Embedding API
  participant P as Postgres (pgvector)
  participant R as Cohere Rerank

  C->>K: POST /retrieve {query, k}
  par
    K->>P: read corpus_version
  and
    K->>E: embed query
    E-->>K: 1536-d vector
  end
  K->>P: HNSW cosine search, iterative_scan = relaxed_order, LIMIT max(RERANK_CANDIDATES, k)
  P-->>K: candidates in cosine order
  K->>R: rerank(query, heading + content of each candidate, top_n = k)
  alt answer within 5 s and valid
    R-->>K: indexes + relevance scores
    K->>K: reorder, add rerankScore, fill any shortfall in cosine order
  else error, invalid answer or timeout
    K->>K: log a warning, keep cosine order
  end
  K-->>C: {version, chunks[k]}
```

- **Version first.** The version is read in parallel with the query embedding, before the search. If an ingest lands mid-request, the caller gets the older version and refetches next time, rather than caching new chunks under an old key.
- **Vector search.** Chunks have an HNSW index with `vector_cosine_ops`. The search filters to the owner's `ready` documents, which the index cannot do itself: on its own it returns its nearest `hnsw.ef_search` (40) chunks across all owners and statuses, and the filter could then leave fewer than requested. So the search sets `hnsw.iterative_scan = relaxed_order` for its transaction (pgvector 0.8+), which keeps reading the index until enough rows pass the filter, and re-sorts the rows in memory because relaxed order may return them slightly out of order. Similarity is `1 - cosine distance`.
- **Candidate pool.** With a reranker the search returns `RERANK_CANDIDATES` chunks, or `k` if that is larger. Without one (`RERANKER=none`) it returns exactly `k`, in cosine order.

### Reranker

`knowledge/src/services/rerank/` reorders the candidates with a cross-encoder that reads the query with each chunk. A long query, such as a whole job description, matches short chunks much better this way than through a single embedding. Production runs Cohere Rerank, so every query and its candidate chunks are sent to Cohere. The model, `RERANK_CANDIDATES` and the other settings are in [deployment.md](./deployment.md#knowledge-variables).

- **Never fails retrieval.** An HTTP error, a response that is not JSON or not the expected shape, an index out of range or repeated, a non-finite score, or a call slower than 5 s (`DEFAULT_RERANK_TIMEOUT_MS`) all fall back to the cosine order, with a warning in the log. Error messages never carry the query or the documents.
- **Short answers.** If the reranker returns fewer than `k` results, the rest are filled in cosine order.
- **Scores.** Every chunk keeps its cosine `similarity`; reranked chunks also carry `rerankScore`. The eval set's gap and off-topic thresholds read the best cosine similarity of the candidate pool, never a rerank score.
- **Cost.** Cohere bills per search of up to 100 documents, which is why `RERANK_CANDIDATES` is capped at 100. Every retrieval that reaches the service is one search: one per chat or fit-check cache miss, one per scored job, one per cached-background refresh, one per public MCP search, and one per active question in each eval run.
- **Timeouts upstream.** The backend's per-request timeout for chat and fit-check retrieval (`KNOWLEDGE_TIMEOUT_MS`, default 8 s) is longer than the rerank timeout plus embedding and search time, so a rerank call that hangs reaches the cosine fallback instead of failing the call and starting the 15 s [failure skip](#caching). A test pins that ordering; keep it if you change either value. The job hunter waits the longer of 10 s and `KNOWLEDGE_TIMEOUT_MS`, so it gets the fallback.

## Consumers

All of them call `/retrieve` with the service key.

| Consumer                                                                | Query                                                                        | `k`                                                                  | Caching                     |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------- | --------------------------- |
| Chat (`backend/src/data/chatContext.ts`)                                | The question, preceded by the previous user turn when there is one           | `KNOWLEDGE_RETRIEVE_K`: code default 6, range 1 to 20; production 10 | Cached retriever            |
| Fit check (`getFitcheckContext`, same file)                             | The job description, or its extracted requirements when it is too long       | Same as chat                                                         | Cached retriever            |
| Job hunter, per job (`backend/src/services/jobHunt/knowledgeSource.ts`) | The job title, a newline, then the description or its extracted requirements | 8                                                                    | None                        |
| Job hunter, overall background                                          | `Professional summary, current role and core skills`                         | 4                                                                    | Keyed to the corpus version |
| Public MCP `search_background` (`backend/src/routes/publicMcp.ts`)      | The client's query                                                           | 1 to 8, default 6                                                    | None                        |

- **Chat.** Each part of the query (the question and the previous user turn) is cut to just under half of the 2,000-character limit, so a follow-up such as "how long were you there?" still finds the right chunks. The chunks go into the prompt numbered, each with its file name and heading path. If retrieval fails or is not configured, chat still answers, with a note telling the model that the background is unavailable; if nothing matched, the note says there are no details on that.
- **Fit check** (`POST /fitcheck`). A posting longer than the 2,000-character query limit often opens with company boilerplate, so one small MiniMax call extracts its requirements and responsibilities, and that text becomes the query (`backend/src/services/ai/roleRequirements.ts`). The extraction waits up to 8 s and falls back to the plain cut on any failure. After an outage (an API error or timeout, not an empty answer), long postings skip the call for 60 s (`REQUIREMENTS_FAILURE_COOLDOWN_MS`) and use the plain cut. A 100-entry in-process cache keyed by a hash of the posting skips the call for a repeated posting. The response is newline-delimited JSON: a `stage` event before each step (`extracting`, only for a long posting, then `retrieving`, then `assessing`), then one `result` or `error`. When retrieval is unavailable the stream ends with an `error` event, since a verdict without background would only be a guess.
- **Job hunter.** Each refresh reads the corpus version once, at the start of the run, and fails the run if it cannot. Each job is scored against its own retrieval plus the fixed overall background, which is retrieved once per corpus version however many jobs are scored. Long postings get the same requirements extraction as the fit check, with a 30 s timeout and the same 60 s skip after an outage; each extraction is stored on the job row, keyed to the job's hash, rather than in an in-process cache. The stored version marks which scores are stale after a corpus change. Only profiles of the knowledge owner (`OWNER_AUTH_ID`) are scored against the background.
- **Public MCP** (`POST /mcp/public`, `backend/src/services/publicMcp/`). A stateless streamable-HTTP endpoint: each request gets a fresh server and transport, and `GET` and `DELETE` answer 405. Both tools are read-only. `search_background` returns the file name, heading, content and rounded similarity of each chunk, with no internal ids, through an uncached client with no failure skip. `get_resume_pdf` returns the PDF `/resume` serves as an embedded resource, or a tool error when there is none or it is over 5 MB. Tool failures are logged and answered with a generic message. It is not the knowledge service's own `/mcp`, which is the owner's private server.

## Caching

Every background cache in the backend is keyed to the corpus version, and nothing is ever busted in process. An upload, approval or delete moves the version, so every replica sees the change the next time it reads the version, without a restart or a broadcast.

- **Chat and fit check** share one cached retriever (`backend/src/services/knowledgeRetrieval.ts`): up to 200 entries, least recently used evicted first, keyed by `(corpus version, normalized query)`. Normalizing folds case, Unicode form, whitespace and trailing `?!.`, so trivially different phrasings share an entry. The version is re-read at most every 30 s (`DEFAULT_VERSION_TTL_MS`), which bounds how stale an answer can be. A result is filed under the version the service reported for it, not the one the request started with.
- **Failure skip.** After a failed `/version` or `/retrieve` call, the cached retriever (chat and fit check only) fails fast for 15 s instead of waiting on the service again, so an outage costs one timeout rather than one per chat turn. During that window a question already in the cache is still answered from it, under the last known version. A failed background recording does not start the skip, and recording is skipped while it is active. The job hunter and the public MCP server use uncached clients with no skip.
- **`/resume`** (`backend/src/services/resumeDownload.ts`) caches the primary resume PDF by corpus version and re-reads the version at most every 30 s.
- **Job hunter** caches only the overall background, by the version read at the start of each run (`backend/src/services/knowledge/versionKeyedCache.ts`). Concurrent requests for the same version share one load.

## Quality loop

### Eval set

The knowledge service keeps an evolving set of chat questions and re-runs them whenever the corpus changes (`knowledge/src/services/evalSet/`). The owner manages it on the Knowledge page. Thresholds and limits are in `packages/knowledge-types/src/index.ts` and `evalSet.ts`.

- **Recording.** Chat sends `record: true` with the browser's per-session id, but only when the query is the visitor's current question alone; a follow-up's query carries the previous turn, which is not the visitor's question. A cache hit in the backend still records, with a background `k=1` retrieval. The public MCP endpoint records at most 5 searches per client and 100 overall per UTC day, each under a per-client session id: an HMAC of the client key with a random per-process salt, so it is stable until the backend restarts. The service masks emails, links, handles and phone numbers, cuts the question to 300 characters, and stores sessions only as SHA-256 hashes, with no IP address or chat history. Recording runs on its own queue (at most 100 waiting; more are dropped), so it never delays or fails a retrieval. Fit-check queries and the owner's `/search` are never recorded.
- **Clustering.** A recorded question reuses the query embedding retrieval just made. At a cosine similarity of 0.85 or more to an existing candidate or active question, it joins the nearest one, bumping its ask count, distinct sessions and last-asked time; otherwise it starts a new `candidate`. Retired questions are never matched.
- **Owner promotion.** Recording never changes a question's status, because session ids come from the client and counts can be gamed. A candidate asked in 2 or more distinct sessions, and not off-topic, is only marked as suggested. The owner promotes it, which retires the least recently asked unpinned active question to keep 10 active. If every active question is pinned, the promotion is refused (409). The owner can also pin, unpin, retire, and set or clear the off-topic flag; flagging an active question retires it. These actions run under the same per-owner lock as promotion, so a pin never lands on a question a promotion just retired.
- **Gap and off-topic thresholds.** In a run, an active question whose best chunk is below the `EVAL_GAP_SIMILARITY` cosine similarity, or that retrieves nothing, is flagged as a knowledge gap. A new candidate whose best chunk is below `EVAL_OFF_TOPIC_SIMILARITY` is flagged off-topic and never suggested. The defaults are in [deployment.md](./deployment.md#knowledge-variables).
- **Seeding and purging.** The owner's first eval view, recording or run seeds the example questions and fills the remaining active slots with canned ones (`knowledge/src/services/evalSet/canned.ts`). Candidates not asked for 90 days, and visitor questions retired more than 90 days ago, are deleted; canned and example questions never are. Retirement is timed by `retired_at`, not the last ask, so a retired question stays listed and can be promoted again for the full 90 days. The purge runs at most hourly per owner, and a failed one is logged without failing the request. An owner keeps at most 500 candidates, and the least recently asked go first.
- **Example questions.** The chat widget's example questions (`packages/knowledge-types/src/chatExamples.ts`, at most 6) are seeded as active, pinned questions, so every run checks that each suggestion gets a good answer. Pinned questions are never evicted, so a test keeps the pool at or below the active size minus 4. An example that cannot be seeded yet (no free slot, or the embedder is down) is retried at most once a minute, and changing an example's text retires the old question at the next seeding. A click sends `/chat` with `example: true`. When the message is exactly an example, the backend leaves out the session id, so it is not recorded as a typed question, and once the turn has been answered it bumps that example's `example_clicks` through `POST /eval/example-clicks` (service key); a failed turn counts nothing. The click rides on the chat request it starts, so `/chat`'s rate limit covers it and only exact example texts count.
- **Runs.** A run is queued after every ingest attempt, every delete, every approval that makes a document `ready`, and on the owner's request, and is skipped when the newest completed run is already at the current version. For each active question it retrieves with the stored embedding, through the same rerank stage as chat, and records the chunk ids, the best cosine similarity, the gap flag and, with `EVAL_ANSWERER=minimax`, a model answer grounded in those chunks (given up after 60 s, recording retrieval only). It works on up to 3 questions at once, and a run cut off by a restart is marked failed on the next boot. Runs retrieve 6 chunks per question (`DEFAULT_RETRIEVE_K`), which can differ from what production chat retrieves (`KNOWLEDGE_RETRIEVE_K`).
- **Diffs.** The owner's eval view compares the latest run with the newest completed run at an older corpus version. A result is `changed` when its chunks, gap flag or best similarity moved; a reworded answer is shown but does not count as a change, since model answers vary.

### `chat:eval`

`pnpm --filter @six7swe/backend chat:eval [--remote] [--out report.md]` (`backend/scripts/chat-eval.ts`) checks that retrieval does not cost answer quality. Each seed question is answered twice with the production chat prompt and model: once with the stuffed context (the extracted text of every ready document) and once with the context chat would retrieve. A blind judge, with the whole corpus as its reference, compares the two answers, and the script prints a Markdown report to attach to a pull request. It retrieves 6 chunks per question unless `KNOWLEDGE_RETRIEVE_K` is set in the script's env file, so set it to match production chat when comparing against production.

## Limits and abuse controls

Every per-client limit is keyed by the last `X-Forwarded-For` entry (the one Railway's edge appends), or the socket address locally. That key holds only while all public traffic arrives through Railway's edge; the overall caps are the backstop. The daily caps are counted in process memory per UTC day; the backend runs one replica, so they are global, and a restart resets them.

| Endpoint           | Rate limit                                 | Daily caps                                                                                                                   |
| ------------------ | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `POST /chat`       | 10 messages a minute per client            | None                                                                                                                         |
| `POST /fitcheck`   | 5 a minute per client                      | 20 per client and 300 overall (`FITCHECK_CLIENT_DAILY_CAP`, `FITCHECK_DAILY_CAP`)                                            |
| `POST /mcp/public` | 20 HTTP requests per 10 minutes per client | 50 `search_background` calls per client and 500 overall; of those, 5 per client and 100 overall are recorded in the eval set |

- **Fit check.** The job description is at most 50,000 characters (400 above it). Only requests that can reach a model count: an invalid body (400) does not, and a request that ends before any model call (retrieval unavailable, or the client leaving before the assessment, on a posting short enough to skip the extraction) is given back, on the UTC day it was spent. A daily-cap 429 carries a `retry-after` of the seconds until 00:00 UTC. Validation errors (400) and both limits (429) return status codes before the stream starts.
- **Public MCP.** A search whose retrieval fails is given back. The `PUBLIC_MCP_*` variables override every limit and cap, and a daily cap of 0 turns that use off.
- **Uploads.** A new upload or re-upload passes the risk scan before anything it contains can be retrieved, and a flagged one waits for the owner, so chat and the public MCP server cannot quote it until it is approved. The exception is a `ready` document with no scan record, which stays searchable while the boot backfill scans it and whatever that finds (see [Ingestion](#ingestion)).

## Service API

Every route of the knowledge service declares who may call it; the keys are in [security.md](./security.md#knowledge-service-keys). `api/knowledge/` has Bruno examples for most of them, and `packages/knowledge-types` holds the request and response schemas.

| Access    | Route                                                       | Purpose                                                                                                                     |
| --------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `public`  | `GET /health`                                               | Liveness                                                                                                                    |
| `service` | `POST /retrieve`                                            | `{ query, k?, record?, sessionId? }` returns `{ version, chunks[] }`; `record` needs `sessionId`                            |
| `service` | `GET /version`                                              | The corpus version                                                                                                          |
| `service` | `GET /resume.pdf`                                           | The primary resume when it is a PDF; 404 otherwise                                                                          |
| `service` | `POST /eval/example-clicks`                                 | Counts a click on an exact example text (400 otherwise)                                                                     |
| `owner`   | `POST /documents`                                           | Multipart upload with one `file` part; `?kind=resume` for a resume. 202, or 200 for a duplicate                             |
| `owner`   | `GET /documents`, `GET /documents/:id`                      | Documents with status and chunk count                                                                                       |
| `owner`   | `GET /documents/:id/text`, `GET /documents/:id/findings`    | The extracted text (null until extracted); the last scan's findings                                                         |
| `owner`   | `POST /documents/:id/approve`, `PUT /documents/:id/primary` | Approve the findings as they are; make a `ready` resume primary. 409 when it cannot apply                                   |
| `owner`   | `DELETE /documents/:id`                                     | Deletes the document, its chunks and its file (204)                                                                         |
| `owner`   | `POST /search`                                              | The same retrieval as `/retrieve`, never recorded                                                                           |
| `owner`   | `GET /eval`, `POST /eval/runs`                              | The eval set and its latest run with diffs; start a run (202)                                                               |
| `owner`   | `POST /eval/questions/:id`                                  | `{ action }`: `pin`, `unpin`, `retire`, `promote`, `off-topic` or `on-topic`; 409 when it cannot apply                      |
| `mcp`     | `POST /mcp`                                                 | The owner's private MCP server (below); `GET` and `DELETE` answer 405                                                       |

### Private MCP server

`POST /mcp` is a stateless streamable-HTTP MCP server for the owner's own Claude clients, acting for `OWNER_AUTH_ID`. Its tools are `search_background` (the same retrieval as `/search`), `list_documents` and `get_resume_pdf` (a tool error when there is no PDF resume or it is over 5 MB). It opens only with `KNOWLEDGE_MCP_KEY` as a bearer token, and is disabled when that key is unset. The service has no public domain, so reach it over a private route, such as a tunnel or VPN into Railway's network:

```sh
claude mcp add --transport http six7swe-knowledge http://<knowledge-host>:3100/mcp --header "Authorization: Bearer $KNOWLEDGE_MCP_KEY"
```
