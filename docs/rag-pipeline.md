# RAG pipeline

How the owner's background gets into the knowledge service, how it is retrieved, and how chat, the fit check, the job hunter and the public MCP server use it. Retrieval is the only source of background: there is no stuffed resume or profile to fall back on.

Routes, environment variables, the database layout and local setup are in [`knowledge/README.md`](../knowledge/README.md). This page covers the pipeline end to end.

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
- **Risk scan** (`knowledge/src/services/risk/`). Everything uploaded is treated as public, since chat answers from it and quotes it. Deterministic checks always run: email addresses, phone numbers, postal addresses, credential shapes and text aimed at the scan itself. A MiniMax pass then reads the text in 20,000-character windows (at most 8) and looks for personal details, compensation, confidential material and similar; the whole pass gives up after 5 minutes. Any finding holds the document in `needs_review`, which retrieval never serves, until the owner approves it or replaces the file. A scan that cannot finish adds a `scan_failed` finding, so a document never becomes `ready` unscanned. Production refuses to run without the model pass.
- **Chunking** (`knowledge/src/services/ingestion/chunk.ts`). Markdown is split into sections at ATX headings (ignoring fenced code), and consecutive sections are packed into one chunk while they fit 700 estimated tokens (about four characters per token). A packed chunk is labelled with the deepest heading path its sections share, such as `Experience > Acme`. A section longer than the limit, and any PDF or text file, falls back to a sliding window of at most 700 tokens over paragraphs, then sentences, then words, repeating up to 15% of each window at the start of the next.
- **Embedding.** The heading path and the content are embedded together, in batches of 64, with OpenAI's `text-embedding-3-small` (1536 dimensions; OpenRouter serves the same model). The column is `vector(1536)`, so any `EMBEDDING_MODEL` override must output 1536 dimensions.
- **Commit.** One transaction, under a per-owner lock, deletes the document's old chunks, inserts the new ones, stores the extracted text and the findings, and sets the status. A clean document becomes `ready` and bumps the owner's `corpus_version`. A flagged one becomes `needs_review` and leaves the version alone, since its chunks are not served; approving it later makes it `ready` and bumps the version then.
- **Failures.** Any failure marks the document `failed` with a short, user-facing reason; details go to the logs only. Re-uploading the file retries it.

## Corpus version

`corpus_version` (table `knowledge.corpus_state`, one row per owner) increases whenever the set of chunks retrieval can see changes: an ingest finishes clean, a held document is approved, a ready document is deleted, or a ready document leaves `ready` because a re-ingest started or failed. `GET /version` returns it, and every `/retrieve` response carries the version it was read at. It is the only cache key and the only invalidation signal anywhere downstream (see [Caching](#caching)).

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
- **Candidate pool.** With a reranker the search returns `RERANK_CANDIDATES` chunks (default 40, allowed 20 to 100), or `k` if that is larger. Without one (`RERANKER=none`) it returns exactly `k`, in cosine order.

### Reranker

`knowledge/src/services/rerank/` reorders the candidates with a cross-encoder that reads the query with each chunk. A long query, such as a whole job description, matches short chunks much better this way than through a single embedding. Production runs Cohere Rerank v2 with `rerank-v5.0-pro` (`RERANKER=cohere` in `.railway/railway.ts`).

- **Never fails retrieval.** An HTTP error, a response that is not JSON or not the expected shape, an index out of range or repeated, a non-finite score, or a call slower than 5 s (`DEFAULT_RERANK_TIMEOUT_MS`) all fall back to the cosine order, with a warning in the log. Error messages never carry the query or the documents.
- **Short answers.** If the reranker returns fewer than `k` results, the rest are filled in cosine order.
- **Scores.** Every chunk keeps its cosine `similarity`; reranked chunks also carry `rerankScore`. The eval set's gap and off-topic thresholds read the best cosine similarity of the candidate pool, never a rerank score.
- **Cost.** Cohere bills per search of up to 100 documents, which is why `RERANK_CANDIDATES` is capped at 100. Every retrieval that reaches the service is one search: one per chat or fit-check cache miss, one per scored job, one per cached-background refresh, one per public MCP search, and one per active question in each eval run.
- **Timeouts upstream.** The backend's per-request timeout for chat and fit-check retrieval (`KNOWLEDGE_TIMEOUT_MS`, default 3 s) is shorter than the rerank timeout. A rerank call that hangs therefore ends the chat retrieval as a timeout before the service falls back to cosine order. The job hunter waits up to 10 s, so it gets the fallback.

## Consumers

All of them call `/retrieve` with the service key.

| Consumer                                                                | Query                                                                        | `k`                        | Caching                     |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------- | --------------------------- |
| Chat (`backend/src/data/chatContext.ts`)                                | The question, preceded by the previous user turn when there is one           | 6 (`KNOWLEDGE_RETRIEVE_K`) | Cached retriever            |
| Fit check (`getFitcheckContext`, same file)                             | The job description, or its extracted requirements when it is too long       | 6                          | Cached retriever            |
| Job hunter, per job (`backend/src/services/jobHunt/knowledgeSource.ts`) | The job title, a newline, then the description or its extracted requirements | 8                          | None                        |
| Job hunter, overall background                                          | `Professional summary, current role and core skills`                         | 4                          | Keyed to the corpus version |
| Public MCP `search_background` (`backend/src/routes/publicMcp.ts`)      | The client's query                                                           | 1 to 8, default 6          | None                        |

- **Chat.** Each part of the query (the question and the previous user turn) is cut to just under half of the 2,000-character limit, so a follow-up such as "how long were you there?" still finds the right chunks. The chunks go into the prompt numbered, each with its file name and heading path. If retrieval fails or is not configured, chat still answers, with a note telling the model that the background is unavailable; if nothing matched, the note says there are no details on that.
- **Fit check** (`POST /fitcheck`). A posting longer than the 2,000-character query limit often opens with company boilerplate, so one small MiniMax call extracts its requirements and responsibilities, and that text becomes the query (#294; `backend/src/services/ai/roleRequirements.ts`). The extraction waits up to 8 s and falls back to the plain cut on any failure; a 100-entry cache keyed by a hash of the posting skips the call for a repeated posting. The response is newline-delimited JSON (#343): a `stage` event before each step (`extracting`, only for a long posting, then `retrieving`, then `assessing`), then one `result` or `error`. When retrieval is unavailable the stream ends with an `error` event, since a verdict without background would only be a guess.
- **Job hunter.** Each refresh reads the corpus version once, at the start of the run, and fails the run if it cannot. Each job is scored against its own retrieval plus the fixed overall background, which is retrieved once per corpus version however many jobs are scored. Long postings get the same requirements extraction as the fit check, with a 30 s timeout. The stored version marks which scores are stale after a corpus change. Only profiles of the knowledge owner (`OWNER_AUTH_ID`) are scored against the background.
- **Public MCP.** `search_background` returns the file name, heading, content and rounded similarity of each chunk, with no internal ids. It goes through the uncached client.

## Caching

Every background cache in the backend is keyed to the corpus version, and nothing is ever busted in process. An upload, approval or delete moves the version, so every replica sees the change the next time it reads the version, without a restart or a broadcast.

- **Chat and fit check** share one cached retriever (`backend/src/services/knowledgeRetrieval.ts`): up to 200 entries, least recently used evicted first, keyed by `(corpus version, normalized query)`. Normalizing folds case, Unicode form, whitespace and trailing `?!.`, so trivially different phrasings share an entry. The version is re-read at most every 30 s (`DEFAULT_VERSION_TTL_MS`), which bounds how stale an answer can be. A result is filed under the version the service reported for it, not the one the request started with.
- **Failure skip.** After any failed call, the cached retriever fails fast for 15 s instead of waiting on the service again, so an outage costs one timeout rather than one per chat turn. During that window a question already in the cache is still answered from it, under the last known version.
- **`/resume`** (`backend/src/services/resumeDownload.ts`) caches the primary resume PDF by corpus version and re-reads the version at most every 30 s.
- **Job hunter** caches only the overall background, by the version read at the start of each run (`backend/src/services/knowledge/versionKeyedCache.ts`). Concurrent requests for the same version share one load.

## Quality loop

### Eval set

The knowledge service keeps an evolving set of chat questions and re-runs them whenever the corpus changes (#85; `knowledge/src/services/evalSet/`). The owner manages it on the Knowledge page. Thresholds and limits are in `packages/knowledge-types/src/index.ts` and `evalSet.ts`.

- **Recording.** Chat sends `record: true` with the browser's per-session id, but only when the query is the visitor's current question alone; a follow-up's query carries the previous turn, which is not the visitor's question. A cache hit in the backend still records, with a background `k=1` retrieval. The public MCP endpoint records at most 5 searches per client and 100 overall per UTC day, each under a stable per-client session id. The service masks emails, links, handles and phone numbers, cuts the question to 300 characters, and stores sessions only as hashes. Recording runs on its own queue, so it never delays or fails a retrieval. Fit-check queries and the owner's `/search` are never recorded.
- **Clustering.** A recorded question reuses the query embedding retrieval just made. At a cosine similarity of 0.85 or more to an existing candidate or active question, it joins the nearest one, bumping its ask count, distinct sessions and last-asked time; otherwise it starts a new `candidate`.
- **Owner promotion.** Recording never changes a question's status, because session ids come from the client and counts can be gamed. A candidate asked in 2 or more distinct sessions, and not off-topic, is only marked as suggested. The owner promotes it, which retires the least recently asked unpinned active question to keep 10 active.
- **Gap and off-topic thresholds.** In a run, an active question whose best chunk is below 0.3 cosine similarity (`EVAL_GAP_SIMILARITY`), or that retrieves nothing, is flagged as a knowledge gap. A new candidate whose best chunk is below 0.15 (`EVAL_OFF_TOPIC_SIMILARITY`) is flagged off-topic and never suggested. Both defaults suit `text-embedding-3-small`.
- **Example questions.** The chat widget's example questions (`packages/knowledge-types/src/chatExamples.ts`, at most 6) are seeded as active, pinned questions, so every run checks that each suggestion gets a good answer. A click on an example only bumps its `example_clicks`.
- **Runs.** A run is queued after every ingest attempt and every delete, and on the owner's request, and is skipped when the newest completed run is already at the current version. For each active question it retrieves with the stored embedding, through the same rerank stage as chat, and records the chunk ids, the best cosine similarity, the gap flag and, with `EVAL_ANSWERER=minimax`, a model answer grounded in those chunks.
- **Diffs.** The owner's eval view compares the latest run with the newest completed run at an older corpus version. A result is `changed` when its chunks, gap flag or best similarity moved; a reworded answer is shown but does not count as a change, since model answers vary.

### `chat:eval`

`pnpm --filter @six7swe/backend chat:eval [--remote] [--out report.md]` (`backend/scripts/chat-eval.ts`) checks that retrieval does not cost answer quality. Each seed question is answered twice with the production chat prompt and model: once with the stuffed context (the extracted text of every ready document) and once with the context chat would retrieve. A blind judge, with the whole corpus as its reference, compares the two answers, and the script prints a Markdown report to attach to a pull request.

## Limits and abuse controls

Every per-client limit is keyed by the last `X-Forwarded-For` entry (the one Railway's edge appends), or the socket address locally. The daily caps are counted in process memory per UTC day; the backend runs one replica, so they are global, and a restart resets them.

| Endpoint           | Rate limit                                 | Daily caps                                                                                                                   |
| ------------------ | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `POST /chat`       | 10 messages a minute per client            | None                                                                                                                         |
| `POST /fitcheck`   | 5 a minute per client                      | 20 per client and 300 overall (`FITCHECK_CLIENT_DAILY_CAP`, `FITCHECK_DAILY_CAP`)                                            |
| `POST /mcp/public` | 20 HTTP requests per 10 minutes per client | 50 `search_background` calls per client and 500 overall; of those, 5 per client and 100 overall are recorded in the eval set |

- **Fit check.** Only requests that can reach a model count: an invalid body (400) does not, and a request that ends before any model call (retrieval unavailable, or the client leaving before the assessment on a posting short enough to skip the extraction) is given back. Validation errors (400) and both limits (429) return status codes before the stream starts.
- **Public MCP.** A search whose retrieval fails is given back. The `PUBLIC_MCP_*` variables override every limit and cap, and a daily cap of 0 turns that use off.
- **Uploads** pass the risk scan before anything they contain can be retrieved. A flagged upload waits for the owner, so chat and the public MCP server cannot quote it until it is approved.
