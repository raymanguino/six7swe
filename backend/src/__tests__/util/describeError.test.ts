import { describeError } from '../../util/describeError';

// The backend's tsconfig lib predates ErrorOptions, so attach the cause by hand.
function withCause(message: string, cause: unknown): Error {
  return Object.assign(new Error(message), { cause });
}

describe('describeError', () => {
  it('names the connection error behind a Drizzle failed-query wrapper', () => {
    const connection = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:54322'), {
      code: 'ECONNREFUSED',
    });
    const output = describeError(withCause('Failed query: select 1 params: ', connection));
    expect(output).toContain('Failed query');
    expect(output).toContain('ECONNREFUSED 127.0.0.1:54322');
  });

  it('walks the whole cause chain', () => {
    const error = withCause('a', withCause('b', new Error('c')));
    expect(describeError(error)).toBe('a\n  cause: b\n  cause: c');
  });

  it('stops on a cyclic cause chain', () => {
    const a = new Error('a');
    const b = withCause('b', a);
    Object.assign(a, { cause: b });
    expect(describeError(a)).toBe('a\n  cause: b');
  });

  it('masks connection strings and credentials', () => {
    const error = withCause(
      'bad url postgresql://user:hunter2@db.example.com:5432/app',
      new Error('fetch https://admin:secret@host.example/x failed'),
    );
    const output = describeError(error);
    expect(output).not.toContain('hunter2');
    expect(output).not.toContain('secret');
    expect(output).not.toContain('user:');
  });

  it('stringifies non-errors', () => {
    expect(describeError('plain')).toBe('plain');
  });
});
