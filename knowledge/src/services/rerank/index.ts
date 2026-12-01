import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import type { RerankerConfig } from '../../config/env.js';
import type { RetrievedChunk } from '../../db/api/repository.js';

/**
 * The optional rerank stage of retrieval (#218). pgvector returns a larger
 * pool of candidates by cosine similarity, and a cross-encoder reads the query
 * with each candidate and reorders them before the cut to `k`. A long query (a
 * whole job description, from fitcheck and the job hunter) matches short
 * chunks much better this way than through one embedding.
 *
 * Retrieval never fails because of the reranker: on an error or a timeout the
 * candidates are returned in cosine order, and a warning is logged.
 */
export interface Reranker {
  /** Identifies the model, for logs. */
  readonly name: string;
  /**
   * The documents' indexes with their relevance scores, most relevant first,
   * at most `topN` of them. Throws when the ranking could not be done.
   */
  rerank(
    query: string,
    documents: string[],
    topN: number,
    signal: AbortSignal,
  ): Promise<RerankResult[]>;
}

export interface RerankResult {
  /** The position in the `documents` passed in. */
  index: number;
  /** Higher is more relevant; only comparable within one call. */
  score: number;
}

/** The reranker with how many candidates it reads; null or unset means no rerank stage. */
export interface RerankStage {
  reranker: Reranker;
  /** Chunks pgvector returns before the rerank cut to `k`. */
  candidates: number;
  /** A rerank call that takes longer is abandoned for the cosine order. */
  timeoutMs?: number;
}

/** The default `RERANK_CANDIDATES`. */
export const DEFAULT_RERANK_CANDIDATES = 40;
/** One Cohere search covers up to 100 documents; more would bill as a second search. */
export const MAX_RERANK_CANDIDATES = 100;
/** Long enough for a normal call, short enough that chat never waits long on a slow one. */
export const DEFAULT_RERANK_TIMEOUT_MS = 5_000;

/** What the cross-encoder reads for a chunk: its heading, then its text. */
export function rerankDocument(chunk: RetrievedChunk): string {
  return chunk.heading ? `${chunk.heading}\n\n${chunk.content}` : chunk.content;
}

class RerankTimeoutError extends Error {
  constructor(ms: number) {
    super(`The rerank took longer than ${ms} ms`);
    this.name = 'RerankTimeoutError';
  }
}

export type RerankLog = Pick<FastifyBaseLogger, 'warn'>;

/**
 * Reorders `candidates` (in cosine order) with the stage's reranker and cuts
 * them to `limit`. With no stage, it is the cosine cut. On any failure it
 * logs a warning and falls back to the cosine cut.
 */
export async function rerankChunks(
  stage: RerankStage | null | undefined,
  query: string,
  candidates: RetrievedChunk[],
  limit: number,
  log?: RerankLog,
): Promise<RetrievedChunk[]> {
  if (!stage || candidates.length === 0) return candidates.slice(0, limit);
  const timeoutMs = stage.timeoutMs ?? DEFAULT_RERANK_TIMEOUT_MS;
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  try {
    // The signal stops the call; the race covers a reranker that ignores it.
    const results = await Promise.race([
      stage.reranker.rerank(
        query,
        candidates.map(rerankDocument),
        Math.min(limit, candidates.length),
        controller.signal,
      ),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const error = new RerankTimeoutError(timeoutMs);
          controller.abort(error);
          reject(error);
        }, timeoutMs);
      }),
    ]);
    return applyRanking(candidates, results, limit);
  } catch (error) {
    log?.warn(
      { err: error, reranker: stage.reranker.name, candidates: candidates.length },
      'Rerank failed; returning chunks in cosine order',
    );
    return candidates.slice(0, limit);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The candidates in the reranker's order, each with its rerank score, cut to
 * `limit`. An index out of range or repeated is a broken answer and throws
 * (the caller falls back). A short answer is filled up in cosine order, so
 * the caller still gets `limit` chunks when there are that many.
 */
function applyRanking(
  candidates: RetrievedChunk[],
  results: RerankResult[],
  limit: number,
): RetrievedChunk[] {
  const seen = new Set<number>();
  const ranked: RetrievedChunk[] = [];
  for (const { index, score } of results) {
    const chunk = candidates[index];
    if (!Number.isInteger(index) || !chunk || seen.has(index) || !Number.isFinite(score)) {
      throw new Error(`The reranker returned an invalid result (index ${index})`);
    }
    seen.add(index);
    ranked.push({ ...chunk, rerankScore: score });
  }
  for (const [index, chunk] of candidates.entries()) {
    if (ranked.length >= limit) break;
    if (!seen.has(index)) ranked.push(chunk);
  }
  return ranked.slice(0, limit);
}

const CohereResponseSchema = z.object({
  results: z.array(z.object({ index: z.number(), relevance_score: z.number() })),
});

export interface CohereRerankerOptions {
  apiKey: string;
  model: string;
  /** The v2 rerank endpoint. */
  url?: string;
  fetchImpl?: typeof fetch;
}

export const COHERE_RERANK_URL = 'https://api.cohere.com/v2/rerank';

/** Cohere Rerank (`POST /v2/rerank`). Errors never carry the documents or the query. */
export function createCohereReranker(options: CohereRerankerOptions): Reranker {
  const fetchImpl = options.fetchImpl ?? fetch;
  const url = options.url ?? COHERE_RERANK_URL;
  return {
    name: `cohere:${options.model}`,
    async rerank(query, documents, topN, signal) {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${options.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ model: options.model, query, documents, top_n: topN }),
        signal,
      });
      if (!res.ok) {
        // Cohere's error body is a short message about the request; never the documents.
        const detail = (await res.text().catch(() => '')).slice(0, 300);
        throw new Error(`Cohere rerank request failed (${res.status}): ${detail}`);
      }
      let body: unknown;
      try {
        body = await res.json();
      } catch (error) {
        throw new Error('Cohere rerank response was not JSON', { cause: error });
      }
      const parsed = CohereResponseSchema.safeParse(body);
      if (!parsed.success) throw new Error('Cohere rerank response had an unexpected shape');
      return parsed.data.results.map((r) => ({ index: r.index, score: r.relevance_score }));
    },
  };
}

const words = (text: string) => new Set(text.toLowerCase().match(/[a-z0-9]+/g) ?? []);

/**
 * A deterministic, offline reranker for development and tests
 * (`RERANKER=stub`): it scores each document by the share of the query's
 * distinct words it contains, ties kept in the order given.
 */
export function createStubReranker(): Reranker {
  return {
    name: 'stub',
    async rerank(query, documents, topN) {
      const queryWords = words(query);
      return documents
        .map((doc, index) => {
          const docWords = words(doc);
          let shared = 0;
          for (const w of queryWords) if (docWords.has(w)) shared++;
          return { index, score: queryWords.size === 0 ? 0 : shared / queryWords.size };
        })
        .sort((a, b) => b.score - a.score || a.index - b.index)
        .slice(0, topN);
    },
  };
}

/** The configured rerank stage, or null when retrieval is cosine only. */
export function createRerankStage(config: RerankerConfig): RerankStage | null {
  switch (config.kind) {
    case 'none':
      return null;
    case 'stub':
      return { reranker: createStubReranker(), candidates: config.candidates };
    case 'cohere':
      return {
        reranker: createCohereReranker({ apiKey: config.apiKey, model: config.model }),
        candidates: config.candidates,
      };
  }
}
