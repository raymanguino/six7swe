import { describe, expect, it, vi } from 'vitest';
import { loadEnv } from '../config/env.js';
import type { RetrievedChunk } from '../db/api/repository.js';
import { toChunkDto } from '../routes/mappers.js';
import {
  createCohereReranker,
  createRerankStage,
  createStubReranker,
  rerankChunks,
  type Reranker,
  type RerankStage,
} from '../services/rerank/index.js';
import { retrieve, type RetrievalDeps } from '../services/retrieval.js';
import { createStubEmbedder } from './support/stubEmbedder.js';

const DIMS = 8;
const OWNER = 'owner';
const QUERY = 'kubernetes platform migration';

/** Candidates in cosine order; only the last ones mention the query's words. */
const CANDIDATES: RetrievedChunk[] = [
  chunk(0, 'Led the frontend redesign in React', 0.9),
  chunk(1, 'Mentored junior engineers', 0.8),
  chunk(2, 'Wrote the billing service in Go', 0.7),
  chunk(3, 'Ran the kubernetes platform migration end to end', 0.6),
  chunk(4, 'Kubernetes operator for the data platform', 0.5),
];

function chunk(n: number, content: string, similarity: number): RetrievedChunk {
  return {
    chunkId: `00000000-0000-4000-8000-00000000000${n}`,
    documentId: '00000000-0000-4000-8000-000000000100',
    filename: 'resume.md',
    heading: null,
    content,
    ordinal: n,
    similarity,
  };
}

/** A repository that serves CANDIDATES (in cosine order) and records each search's `k`. */
function fakeRepo() {
  const searches: number[] = [];
  return {
    searches,
    repo: {
      search: async (_owner: string, _embedding: number[], k: number) => {
        searches.push(k);
        return CANDIDATES.slice(0, k);
      },
      getVersion: async () => 7,
    } as unknown as RetrievalDeps['repo'],
  };
}

function setup(rerank: RerankStage | null) {
  const { repo, searches } = fakeRepo();
  const deps: RetrievalDeps = { repo, embedder: createStubEmbedder({}, DIMS), rerank };
  return { deps, searches };
}

const stub = (candidates = 40): RerankStage => ({ reranker: createStubReranker(), candidates });

function warnLog() {
  return { warn: vi.fn() };
}

const ids = (chunks: RetrievedChunk[]) => chunks.map((c) => c.ordinal);

describe('retrieval rerank stage (#218)', () => {
  it('without a reranker, searches for k and keeps the cosine order', async () => {
    const { deps, searches } = setup(null);
    const result = await retrieve(deps, OWNER, QUERY, 3);
    expect(searches).toEqual([3]);
    expect(ids(result.chunks)).toEqual([0, 1, 2]);
    expect(result.chunks.every((c) => c.rerankScore === undefined)).toBe(true);
    expect(result).toMatchObject({ version: 7, topSimilarity: 0.9 });
  });

  it('reranks the candidate pool and cuts it to k', async () => {
    const { deps, searches } = setup(stub());
    const result = await retrieve(deps, OWNER, QUERY, 2);
    // The pool is RERANK_CANDIDATES, not k.
    expect(searches).toEqual([40]);
    // Chunk 3 has all three query words, chunk 4 two of them.
    expect(ids(result.chunks)).toEqual([3, 4]);
    expect(result.chunks[0]).toMatchObject({ similarity: 0.6, rerankScore: 1 });
    expect(result.chunks[1]?.rerankScore).toBeCloseTo(2 / 3);
    // The eval thresholds stay on the best cosine similarity of the pool.
    expect(result.topSimilarity).toBe(0.9);
  });

  it('never searches for fewer than k candidates', async () => {
    const { deps, searches } = setup(stub(3));
    const result = await retrieve(deps, OWNER, QUERY, 5);
    expect(searches).toEqual([5]);
    expect(result.chunks).toHaveLength(5);
  });

  it('falls back to the cosine order and warns when the reranker throws', async () => {
    const failing: Reranker = {
      name: 'failing',
      rerank: async () => {
        throw new Error('provider down');
      },
    };
    const { deps } = setup({ reranker: failing, candidates: 40 });
    const log = warnLog();
    const result = await retrieve(deps, OWNER, QUERY, 3, log);
    expect(ids(result.chunks)).toEqual([0, 1, 2]);
    expect(result.chunks.every((c) => c.rerankScore === undefined)).toBe(true);
    expect(log.warn).toHaveBeenCalledOnce();
    expect(log.warn.mock.calls[0]?.[0]).toMatchObject({ reranker: 'failing', candidates: 5 });
  });

  it('falls back when the reranker times out, and aborts its call', async () => {
    let signal: AbortSignal | undefined;
    const hanging: Reranker = {
      name: 'hanging',
      rerank: (_q, _d, _n, s) => {
        signal = s;
        return new Promise(() => {});
      },
    };
    const log = warnLog();
    const chunks = await rerankChunks(
      { reranker: hanging, candidates: 40, timeoutMs: 10 },
      QUERY,
      CANDIDATES,
      2,
      log,
    );
    expect(ids(chunks)).toEqual([0, 1]);
    expect(signal?.aborted).toBe(true);
    expect(log.warn).toHaveBeenCalledOnce();
  });

  it('falls back on an index out of range or repeated', async () => {
    for (const results of [
      [{ index: 9, score: 1 }],
      [
        { index: 3, score: 1 },
        { index: 3, score: 0.5 },
      ],
    ]) {
      const broken: Reranker = { name: 'broken', rerank: async () => results };
      const log = warnLog();
      const chunks = await rerankChunks(
        { reranker: broken, candidates: 40 },
        QUERY,
        CANDIDATES,
        2,
        log,
      );
      expect(ids(chunks)).toEqual([0, 1]);
      expect(log.warn).toHaveBeenCalledOnce();
    }
  });

  it('fills a short answer up in cosine order', async () => {
    const short: Reranker = { name: 'short', rerank: async () => [{ index: 4, score: 0.9 }] };
    const chunks = await rerankChunks({ reranker: short, candidates: 40 }, QUERY, CANDIDATES, 3);
    expect(ids(chunks)).toEqual([4, 0, 1]);
    expect(chunks.map((c) => c.rerankScore)).toEqual([0.9, undefined, undefined]);
  });

  it('returns nothing for an empty corpus without calling the reranker', async () => {
    const rerank = vi.fn<Reranker['rerank']>();
    const chunks = await rerankChunks(
      { reranker: { name: 'x', rerank }, candidates: 40 },
      QUERY,
      [],
      3,
    );
    expect(chunks).toEqual([]);
    expect(rerank).not.toHaveBeenCalled();
  });

  it('sends each chunk with its heading to the reranker', async () => {
    const rerank = vi.fn<Reranker['rerank']>(async () => []);
    const headed = { ...chunk(0, 'Body text', 0.5), heading: 'Experience' };
    await rerankChunks({ reranker: { name: 'x', rerank }, candidates: 40 }, QUERY, [headed], 1);
    expect(rerank.mock.calls[0]?.[1]).toEqual(['Experience\n\nBody text']);
    expect(rerank.mock.calls[0]?.[2]).toBe(1);
  });

  it('puts the rounded rerank score on the wire only when there is one', () => {
    const plain = toChunkDto(chunk(0, 'x', 0.123456));
    expect(plain).not.toHaveProperty('rerankScore');
    expect(toChunkDto({ ...chunk(0, 'x', 0.5), rerankScore: 0.987654 }).rerankScore).toBe(0.9877);
  });
});

describe('Cohere reranker', () => {
  it('calls the v2 rerank endpoint and maps its results', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      Response.json({
        id: 'x',
        results: [
          { index: 1, relevance_score: 0.9 },
          { index: 0, relevance_score: 0.2 },
        ],
      }),
    );
    const reranker = createCohereReranker({
      apiKey: 'co-key',
      model: 'rerank-v5.0-pro',
      fetchImpl,
    });
    expect(reranker.name).toBe('cohere:rerank-v5.0-pro');
    const signal = new AbortController().signal;
    const results = await reranker.rerank('query', ['a', 'b'], 2, signal);
    expect(results).toEqual([
      { index: 1, score: 0.9 },
      { index: 0, score: 0.2 },
    ]);
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe('https://api.cohere.com/v2/rerank');
    expect(init?.signal).toBe(signal);
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer co-key');
    expect(JSON.parse(String(init?.body))).toEqual({
      model: 'rerank-v5.0-pro',
      query: 'query',
      documents: ['a', 'b'],
      top_n: 2,
    });
  });

  it('throws on an error status or an unexpected body', async () => {
    const failing = createCohereReranker({
      apiKey: 'k',
      model: 'm',
      fetchImpl: async () => new Response('echoed: secret chunk text', { status: 429 }),
    });
    const error = await failing
      .rerank('q', ['a'], 1, new AbortController().signal)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('Cohere rerank request failed (429)');
    const garbled = createCohereReranker({
      apiKey: 'k',
      model: 'm',
      fetchImpl: async () => Response.json({ nope: true }),
    });
    await expect(garbled.rerank('q', ['a'], 1, new AbortController().signal)).rejects.toThrow(
      /unexpected shape/,
    );
  });
});

describe('RERANKER configuration', () => {
  const base = {
    DATABASE_URL: 'postgres://localhost/db',
    KNOWLEDGE_SERVICE_KEY: 'k'.repeat(32),
    KNOWLEDGE_OWNER_KEY: 'o'.repeat(32),
    OWNER_AUTH_ID: 'owner',
    EMBEDDER: 'hashing',
    FILE_STORE: 'local',
  };

  it('is off by default', () => {
    const env = loadEnv(base);
    expect(env.reranker).toEqual({ kind: 'none' });
    expect(createRerankStage(env.reranker)).toBeNull();
  });

  it('builds the stub and Cohere stages', () => {
    const stubEnv = loadEnv({ ...base, RERANKER: 'stub', RERANK_CANDIDATES: '30' });
    expect(stubEnv.reranker).toEqual({ kind: 'stub', candidates: 30 });
    expect(createRerankStage(stubEnv.reranker)?.reranker.name).toBe('stub');

    const cohere = loadEnv({ ...base, RERANKER: 'cohere', COHERE_API_KEY: 'co' });
    expect(cohere.reranker).toEqual({
      kind: 'cohere',
      apiKey: 'co',
      model: 'rerank-v5.0-pro',
      candidates: 40,
    });
    expect(createRerankStage(cohere.reranker)).toMatchObject({
      reranker: { name: 'cohere:rerank-v5.0-pro' },
      candidates: 40,
    });
    expect(
      loadEnv({
        ...base,
        RERANKER: 'cohere',
        COHERE_API_KEY: 'co',
        RERANK_MODEL: 'rerank-v5.0-fast',
      }).reranker,
    ).toMatchObject({ model: 'rerank-v5.0-fast' });
  });

  it('requires the Cohere key, keeps the stub out of production and bounds the pool', () => {
    expect(() => loadEnv({ ...base, RERANKER: 'cohere' })).toThrow(
      /COHERE_API_KEY is required when RERANKER=cohere/,
    );
    expect(() =>
      loadEnv({
        ...base,
        NODE_ENV: 'production',
        EMBEDDER: 'openai',
        OPENAI_API_KEY: 'sk',
        MINIMAX_API_KEY: 'mm',
        RERANKER: 'stub',
      }),
    ).toThrow(/RERANKER=stub is for development/);
    const bounds = /RERANK_CANDIDATES must be an integer from 20 to 100/;
    for (const value of ['5', '101', '30.5', 'many']) {
      expect(() => loadEnv({ ...base, RERANKER: 'stub', RERANK_CANDIDATES: value })).toThrow(
        bounds,
      );
    }
    // Empty is unset.
    expect(loadEnv({ ...base, RERANKER: 'stub', RERANK_CANDIDATES: '' }).reranker).toEqual({
      kind: 'stub',
      candidates: 40,
    });
  });

  it('never blocks boot on RERANK_CANDIDATES when the reranker is off', () => {
    for (const value of ['', '5', '101']) {
      expect(loadEnv({ ...base, RERANKER: 'none', RERANK_CANDIDATES: value }).reranker).toEqual({
        kind: 'none',
      });
    }
  });
});
