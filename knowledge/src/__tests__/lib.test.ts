import { describe, expect, it } from 'vitest';
import { describeError } from '../lib/describeError.js';

describe('describeError', () => {
  it('prints the message, and the cause when it is an Error', () => {
    expect(describeError(new Error('Failed query'))).toBe('Failed query');
    expect(
      describeError(new Error('Failed query', { cause: new Error('relation "x" does not exist') })),
    ).toBe('Failed query\n  cause: relation "x" does not exist');
  });

  it('names a connection error behind a failed query, with its code', () => {
    const connection = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:54322'), {
      code: 'ECONNREFUSED',
    });
    const output = describeError(new Error('Failed query: select 1', { cause: connection }));
    expect(output).toContain('Failed query');
    expect(output).toContain('ECONNREFUSED 127.0.0.1:54322');
  });

  it('adds the code when the message lacks it', () => {
    const cause = Object.assign(new Error('refused'), { code: 'ECONNREFUSED' });
    expect(describeError(new Error('x', { cause }))).toBe('x\n  cause: refused (ECONNREFUSED)');
  });

  it('stops on a cyclic cause chain', () => {
    const a = new Error('a');
    const b = new Error('b', { cause: a });
    a.cause = b;
    expect(describeError(a)).toBe('a\n  cause: b');
  });

  it('masks connection strings and credentials', () => {
    const error = new Error('bad postgresql://user:hunter2@db.example.com:5432/app', {
      cause: new Error('fetch https://admin:secret@host.example/x failed'),
    });
    const output = describeError(error);
    expect(output).not.toContain('hunter2');
    expect(output).not.toContain('secret');
  });

  it('stringifies a non-Error cause and non-errors', () => {
    expect(describeError(new Error('outer', { cause: 'just a string' }))).toBe(
      'outer\n  cause: just a string',
    );
    expect(describeError('plain')).toBe('plain');
    expect(describeError(42)).toBe('42');
  });
});
