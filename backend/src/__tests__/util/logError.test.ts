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
    expect(serializeError(once)).toBe(once);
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
});
