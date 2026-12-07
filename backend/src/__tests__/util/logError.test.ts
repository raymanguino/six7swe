import pino from 'pino';
import { loggerOptions, serializeError } from '../../util/logError';

const SECRET = 'hunter2-s3cret';

function dbFailure(): Error {
  const cause = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:54322'), {
    code: 'ECONNREFUSED',
  });
  const error = new Error(
    `Failed query: select * from users where token = $1\nparams: ${SECRET},postgres://u:${SECRET}@db/x`,
  );
  Object.assign(error, { cause });
  return error;
}

describe('serializeError', () => {
  it('drops bound params and credentials but keeps the cause chain', () => {
    const logged = serializeError(dbFailure());
    const text = JSON.stringify(logged);
    expect(text).not.toContain(SECRET);
    expect(text).toContain('ECONNREFUSED');
    expect(logged.type).toBe('Error');
    expect(logged.message).toContain('Failed query');
    expect(logged.message).toContain('params: [redacted]');
  });

  it('describes a non-error value', () => {
    expect(serializeError('boom')).toMatchObject({ type: 'string', message: 'boom' });
  });

  it('is idempotent', () => {
    const once = serializeError(new TypeError('x'));
    expect(serializeError(once)).toEqual(once);
    expect(serializeError(serializeError(new TypeError('x'))).type).toBe('TypeError');
  });

  it('keeps the Fastify request-error fields but not other own properties', () => {
    const error = Object.assign(new Error('bad body'), {
      statusCode: 400,
      code: 'FST_ERR_VALIDATION',
      validation: [{ keyword: 'required' }],
      validationContext: 'body',
      params: [SECRET],
      query: `select ${SECRET}`,
    });
    const logged = serializeError(error);
    expect(logged).toMatchObject({
      statusCode: 400,
      code: 'FST_ERR_VALIDATION',
      validation: [{ keyword: 'required' }],
      validationContext: 'body',
    });
    expect(JSON.stringify(logged)).not.toContain(SECRET);
  });
});

describe('loggerOptions', () => {
  function capture() {
    const chunks: string[] = [];
    const logger = pino(loggerOptions, { write: (chunk: string) => void chunks.push(chunk) });
    return { logger, lines: () => chunks.join('') };
  }

  it('masks bound params in the message of a string, an error and an err object', () => {
    const { logger, lines } = capture();
    logger.error(`Failed query\nparams: ${SECRET}`);
    logger.error(dbFailure());
    logger.error({ err: dbFailure() }, dbFailure().message);
    logger.error({ err: dbFailure() });
    const text = lines();
    expect(text).not.toContain(SECRET);
    expect(text).toContain('ECONNREFUSED');
    for (const line of text.trim().split('\n')) {
      expect(JSON.parse(line).msg).toContain('params: [redacted]');
    }
  });

  it('keeps the type of the error name', () => {
    const { logger, lines } = capture();
    logger.error({ err: new TypeError('x') }, 'boom');
    expect(JSON.parse(lines()).err.type).toBe('TypeError');
  });

  it('keeps the caller message of log.error(err, msg)', () => {
    const { logger, lines } = capture();
    logger.error(new TypeError('x'), 'context');
    const entry = JSON.parse(lines());
    expect(entry.msg).toBe('context');
    expect(entry.err.type).toBe('TypeError');
  });

  it('masks the message of an error-like err that is not an Error', () => {
    const { logger, lines } = capture();
    logger.error({ err: { message: `Failed query\nparams: ${SECRET}` } });
    const entry = JSON.parse(lines());
    expect(JSON.stringify(entry)).not.toContain(SECRET);
    expect(entry.msg).toContain('params: [redacted]');
  });

  it('does not override an explicit msg property', () => {
    const { logger, lines } = capture();
    logger.error({ err: new Error('x'), msg: 'explicit' });
    expect(JSON.parse(lines()).msg).toBe('explicit');
  });

  it('masks string format arguments', () => {
    const { logger, lines } = capture();
    logger.error('failed: %s', `params: ${SECRET}`);
    logger.error({ a: 1 }, 'failed: %s', `params: ${SECRET}`);
    expect(lines()).not.toContain(SECRET);
  });

  it('masks an explicit msg and a top-level message on the merge object', () => {
    const { logger, lines } = capture();
    const merge = { msg: `Failed query\nparams: ${SECRET}` };
    logger.error(merge);
    logger.error({ message: `Failed query\nparams: ${SECRET}` });
    logger.error({ message: `x params: ${SECRET}`, a: 1 }, 'ctx');
    const text = lines();
    expect(text).not.toContain(SECRET);
    const [first, , third] = text
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(first.msg).toBe('Failed query\nparams: [redacted]');
    expect(third).toMatchObject({ msg: 'ctx', a: 1 });
    // The caller's object is not changed.
    expect(merge.msg).toContain(SECRET);
  });

  it('masks a string error field on the merge object', () => {
    const { logger, lines } = capture();
    logger.warn({ error: `Failed query\nparams: ${SECRET}`, to: 'x' }, 'Contact email failed');
    expect(lines()).not.toContain(SECRET);
    expect(JSON.parse(lines())).toMatchObject({
      error: 'Failed query\nparams: [redacted]',
      to: 'x',
      msg: 'Contact email failed',
    });
  });

  it('leaves a non-string error field alone', () => {
    const { logger, lines } = capture();
    logger.info({ error: false, count: 2 }, 'ok');
    expect(JSON.parse(lines())).toMatchObject({ error: false, count: 2 });
  });

  it('masks an error passed as a format argument', () => {
    const { logger, lines } = capture();
    logger.error('query failed: %s', dbFailure());
    logger.error({ a: 1 }, 'query failed: %s', dbFailure());
    logger.error(new TypeError('x'), 'query failed: %s', dbFailure());
    const text = lines();
    expect(text).not.toContain(SECRET);
    for (const line of text.trim().split('\n')) {
      const { msg } = JSON.parse(line);
      expect(msg).toContain('params: [redacted]');
      expect(msg).toContain('ECONNREFUSED');
    }
  });
});

describe('serializeError spoofing', () => {
  it('scrubs a look-alike already-serialized object', () => {
    const logged = serializeError({
      type: 'x',
      message: `params: ${SECRET}`,
      stack: `params: ${SECRET}`,
      params: SECRET,
    });
    expect(JSON.stringify(logged)).not.toContain(SECRET);
  });
});
