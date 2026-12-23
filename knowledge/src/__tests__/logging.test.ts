import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, loggerOptions } from '../app.js';
import { createHashingEmbedder } from '../services/embedding/hashing.js';
import { createMemoryFileStore } from './support/fixtures.js';
import { createMemoryEvalRepository } from './support/memoryEvalRepository.js';
import { createMemoryRepository } from './support/memoryRepository.js';

const MCP_KEY = 'm'.repeat(40);
const SERVICE_KEY = 'k'.repeat(40);
const bearer = { authorization: `Bearer ${MCP_KEY}` };

let app: FastifyInstance;
let output: string;

beforeEach(async () => {
  output = '';
  const stream = new Writable({
    write(chunk: Buffer, _enc, done) {
      output += chunk.toString();
      done();
    },
  });
  app = await buildApp({
    deps: {
      repo: createMemoryRepository(),
      files: createMemoryFileStore(),
      embedder: createHashingEmbedder(256),
    },
    evaluation: { repo: createMemoryEvalRepository(), answerer: null },
    serviceKey: SERVICE_KEY,
    ownerKey: 'o'.repeat(40),
    mcpKey: MCP_KEY,
    ownerId: 'owner',
    maxUploadBytes: 1024,
    // The production options, only written somewhere the test can read.
    logger: { ...loggerOptions, stream },
  });
});

afterEach(async () => {
  await app.close();
});

/** The `req` object of each "incoming request" line. */
const loggedRequests = () =>
  output
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { msg: string; req?: Record<string, unknown> })
    .filter((line) => line.msg === 'incoming request')
    .map((line) => line.req);

describe('request logging', () => {
  it.each([
    { name: 'a rejected MCP key', method: 'POST', path: '/mcp', headers: {} },
    { name: 'a rejected MCP key beside a header', method: 'POST', path: '/mcp', headers: bearer },
    { name: 'a public route', method: 'GET', path: '/health', headers: {} },
  ] as const)(
    'logs the path without the query string: $name',
    async ({ method, path, headers }) => {
      await app.inject({
        method,
        url: `${path}?key=${MCP_KEY}`,
        headers: { ...headers, 'accept-version': '1.0.0' },
      });

      expect(output).not.toContain(MCP_KEY);
      expect(output).not.toContain('?key=');
      expect(loggedRequests()).toEqual([
        expect.objectContaining({
          method,
          url: path,
          version: '1.0.0',
          host: expect.any(String),
          remoteAddress: expect.any(String),
        }),
      ]);
    },
  );
});

describe('unknown path logging', () => {
  const url = `/nope?key=${MCP_KEY}`;

  it('logs the method and path of a 404 without the query string', async () => {
    const res = await app.inject({ url, headers: { 'x-knowledge-key': SERVICE_KEY } });

    expect(res.statusCode).toBe(404);
    // The response is Fastify's default, which echoes the URL back to the caller.
    expect(res.json()).toEqual({
      message: `Route GET:${url} not found`,
      error: 'Not Found',
      statusCode: 404,
    });
    expect(output).not.toContain(MCP_KEY);
    expect(output).not.toContain('?key=');
    expect(output).toContain('"msg":"Route GET:/nope not found"');
  });

  it('answers 401 without the service key', async () => {
    const res = await app.inject({ url });

    expect(res.statusCode).toBe(401);
    expect(output).not.toContain(MCP_KEY);
    expect(output).not.toContain('not found');
  });
});
