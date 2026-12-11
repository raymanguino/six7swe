import { describe, expect, it } from 'vitest';
import { readNdjson } from '../api';

const streamOf = (...chunks: string[]): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
};

const collect = async (body: ReadableStream<Uint8Array>): Promise<unknown[]> => {
  const out: unknown[] = [];
  for await (const value of readNdjson(body)) out.push(value);
  return out;
};

describe('readNdjson', () => {
  it('yields one value per line', async () => {
    expect(await collect(streamOf('{"a":1}\n{"b":2}\n'))).toEqual([{ a: 1 }, { b: 2 }]);
  });

  it('joins a line split across chunks, including inside a multi-byte character', async () => {
    const bytes = new TextEncoder().encode('{"a":"é"}\n');
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 7));
        controller.enqueue(bytes.slice(7));
        controller.close();
      },
    });
    expect(await collect(body)).toEqual([{ a: 'é' }]);
  });

  it('reads a last line with no trailing newline and skips blank lines', async () => {
    expect(await collect(streamOf('{"a":1}\n\n', '{"b":2}'))).toEqual([{ a: 1 }, { b: 2 }]);
  });
});
