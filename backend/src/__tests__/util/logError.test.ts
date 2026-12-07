import { serializeError } from '../../util/logError';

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
});
