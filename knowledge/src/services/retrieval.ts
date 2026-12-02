import { MAX_RETRIEVE_K } from '../contract.js';
import type { KnowledgeRepository, RetrievedChunk } from '../db/api/repository.js';
import type { KnowledgeDeps } from './deps.js';
import { rerankChunks, type RerankLog } from './rerank/index.js';

export interface RetrievalResult {
  /** The corpus version the results were read at; a cache key for callers. */
  version: number;
  chunks: RetrievedChunk[];
  /** The query's embedding; the eval set (#85) clusters recorded questions with it. */
  embedding: number[];
  /**
   * The best cosine similarity among the candidates, null when nothing was
   * found. The eval set's gap and off-topic thresholds read this, never a
   * rerank score: with a rerank stage the first chunk is not always the
   * closest by cosine.
   */
  topSimilarity: number | null;
}

/** What `retrieve` reads: only the repository's search and version. */
export type RetrievalDeps = Pick<KnowledgeDeps, 'embedder' | 'rerank'> & {
  repo: Pick<KnowledgeRepository, 'search' | 'getVersion'>;
};

/** The owner's corpus version: bumped whenever the set of retrievable chunks changes. */
export async function getCorpusVersion(
  deps: Pick<KnowledgeDeps, 'repo'>,
  ownerId: string,
): Promise<number> {
  return deps.repo.getVersion(ownerId);
}

export interface RankedSearch {
  chunks: RetrievedChunk[];
  topSimilarity: number | null;
}

/**
 * The `k` best ready chunks for an already-embedded query. Without a rerank
 * stage it is the cosine search for `k`, exactly. With one, pgvector returns
 * the stage's larger candidate pool and the reranker picks `k` of it (the
 * cosine order when the reranker fails).
 */
export async function searchRanked(
  deps: { repo: Pick<KnowledgeRepository, 'search'>; rerank?: KnowledgeDeps['rerank'] },
  ownerId: string,
  query: string,
  embedding: number[],
  k: number,
  log?: RerankLog,
): Promise<RankedSearch> {
  const limit = Math.min(Math.max(Math.trunc(k), 1), MAX_RETRIEVE_K);
  const stage = deps.rerank ?? null;
  const pool = stage ? Math.max(stage.candidates, limit) : limit;
  const candidates = await deps.repo.search(ownerId, embedding, pool);
  return {
    chunks: await rerankChunks(stage, query, candidates, limit, log),
    topSimilarity: candidates[0]?.similarity ?? null,
  };
}

/** Embeds the query and returns the `k` most relevant ready chunks for the owner. */
export async function retrieve(
  deps: RetrievalDeps,
  ownerId: string,
  query: string,
  k: number,
  log?: RerankLog,
): Promise<RetrievalResult> {
  // Read the version before searching (in parallel with the query
  // embedding): if an ingest lands mid-request, the caller sees the older
  // version and refetches next time instead of caching new data under an
  // old key.
  const [version, [embedding]] = await Promise.all([
    deps.repo.getVersion(ownerId),
    deps.embedder.embed([query]),
  ]);
  if (!embedding) throw new Error('Embedder returned no vector for the query');
  const { chunks, topSimilarity } = await searchRanked(deps, ownerId, query, embedding, k, log);
  return { version, chunks, embedding, topSimilarity };
}
