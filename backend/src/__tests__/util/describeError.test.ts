import {
  describeError,
  MAX_CAUSE_DEPTH,
  scrub,
  scrubStack,
  scrubbedStack,
} from '../../util/describeError';

// The backend's tsconfig lib predates ErrorOptions, so attach the cause by hand.
function withCause(message: string, cause: unknown): Error {
  return Object.assign(new Error(message), { cause });
}

function econnrefused(address: string): Error {
  return Object.assign(new Error(`connect ECONNREFUSED ${address}`), { code: 'ECONNREFUSED' });
}

describe('describeError', () => {
  it('names the connection error behind a Drizzle failed-query wrapper', () => {
    const output = describeError(
      withCause('Failed query: select 1', econnrefused('127.0.0.1:54322')),
    );
    expect(output).toContain('Failed query');
    expect(output).toContain('ECONNREFUSED 127.0.0.1:54322');
  });

  it('walks the whole cause chain', () => {
    const error = withCause('a', withCause('b', new Error('c')));
    expect(describeError(error)).toBe('a\n  cause: b\n  cause: c');
  });

  it('stops on a cyclic cause chain and a self-referential cause', () => {
    const a = new Error('a');
    Object.assign(a, { cause: withCause('b', a) });
    expect(describeError(a)).toBe('a\n  cause: b');
    const e = new Error('e');
    Object.assign(e, { cause: e });
    expect(describeError(e)).toBe('e');
  });

  it('caps the chain depth', () => {
    let error: Error = new Error('e0');
    for (let i = 1; i < 30; i += 1) error = withCause(`e${i}`, error);
    expect(describeError(error).split('\n')).toHaveLength(MAX_CAUSE_DEPTH + 1);
  });

  it('redacts bound query params and keeps later cause lines', () => {
    const error = withCause(
      'Failed query: select * from users where email = $1\nparams: a@b.c,hunter2',
      new Error('connection refused'),
    );
    const output = describeError(error);
    expect(output).toContain('Failed query: select * from users');
    expect(output).toContain('params: [redacted]');
    expect(output).not.toContain('hunter2');
    expect(output).toContain('cause: connection refused');
  });

  it('masks connection strings, credentials and key-value secrets', () => {
    const error = withCause(
      'bad url postgresql://user:hunter2@db.example.com:5432/app password=abc123 end',
      new Error('fetch https://admin:p@ss@host.example/x failed, Bearer abc.def-ghi'),
    );
    const output = describeError(error);
    for (const leaked of ['hunter2', 'abc123', 'ss@', 'p@ss', 'abc.def', 'user:']) {
      expect(output).not.toContain(leaked);
    }
    expect(output).toContain('bad url');
    expect(output).toContain('end');
    expect(output).toContain('failed');
  });

  it('lists each sub-error of an AggregateError', () => {
    const aggregate = Object.assign(new Error(''), {
      name: 'AggregateError',
      code: 'ECONNREFUSED',
      errors: [econnrefused('::1:54322'), econnrefused('127.0.0.1:54322')],
    });
    expect(describeError(withCause('Failed query: select 1', aggregate))).toBe(
      [
        'Failed query: select 1',
        '  cause: AggregateError (ECONNREFUSED)',
        '  cause: connect ECONNREFUSED ::1:54322',
        '  cause: connect ECONNREFUSED 127.0.0.1:54322',
      ].join('\n'),
    );
  });

  it('survives values that cannot be stringified', () => {
    const bare = Object.create(null) as Record<string, unknown>;
    expect(describeError(bare)).toBe('[unprintable]');
    expect(describeError(withCause('outer', { message: 'plain object' }))).toBe(
      'outer\n  cause: plain object',
    );
    expect(describeError('plain')).toBe('plain');
  });

  it('scrubs the stack', () => {
    const error = new Error('connect postgres://u:pw@host/db failed');
    expect(scrubbedStack(error)).not.toContain('pw@');
    expect(scrubbedStack('nope')).toBeUndefined();
  });

  it('redacts from params: to the end of the text', () => {
    const text = 'Failed query: a\nparams: one\n    at f (x.js:1:1)\nFailed query: b\nparams: two';
    const out = scrub(text);
    expect(out).toBe('Failed query: a\nparams: [redacted]');
  });

  it('does not let a bound value forge a stack frame to end the mask', () => {
    const forged = `Failed query: insert\nparams: Work\n    at our Toronto office,${'hunter2'}`;
    expect(scrub(forged)).not.toContain('hunter2');
    const error = new Error(forged);
    const stack = scrubbedStack(error) ?? '';
    expect(stack).not.toContain('hunter2');
    expect(stack).not.toContain('Toronto');
    expect(stack).toMatch(/\n\s+at \S/);
  });

  it('splits a stack whose message is not in it at its trailing frames', () => {
    const stack =
      'Error: Failed query\nparams: a\n    at forged,hunter2\nmore\n    at f (x.js:1:1)';
    const out = scrubStack(stack);
    expect(out).not.toContain('hunter2');
    expect(out).toContain('    at f (x.js:1:1)');
  });

  it('keeps the stack frames after redacted params', () => {
    const error = new Error('Failed query: select 1\nparams: secret');
    const stack = scrubbedStack(error) ?? '';
    expect(stack).toContain('params: [redacted]');
    expect(stack).not.toContain('secret');
    expect(stack).toContain('    at ');
  });

  it('masks prefixed, JSON-style and quoted secrets and JWTs', () => {
    const text = [
      'access_token=abc1',
      'DB_PASSWORD: abc2',
      'x_api_key=abc3',
      '{"password":"abc4"}',
      'client_secret="abc 5 six"',
      'jwt eyJhbGciOi.eyJzdWIiOiIx.sig-nature',
      'postgres://u:p"w@host/db',
    ].join(' ');
    const output = describeError(new Error(text));
    for (const leaked of ['abc1', 'abc2', 'abc3', 'abc4', 'abc 5', 'six', 'eyJ', 'p"w']) {
      expect(output).not.toContain(leaked);
    }
  });

  it('shows two identical string sub-errors twice', () => {
    const aggregate = Object.assign(new Error('multi'), { errors: ['refused', 'refused'] });
    expect(describeError(aggregate)).toBe('multi\n  cause: refused\n  cause: refused');
  });
});
