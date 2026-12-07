import { describeError, scrub, scrubbedStack } from './describeError';

export type LoggedError = {
  type: string;
  /** The message and the cause chain, with credentials and bound params masked. */
  message: string;
  /** Empty when the error has no stack. */
  stack: string;
  /** Fastify's request-error fields, kept when the error has them. */
  statusCode?: unknown;
  code?: unknown;
  validation?: unknown;
  validationContext?: unknown;
};

// An allowlist: spreading the error's own properties would copy a Drizzle
// error's `params` and `query` into the log.
const KEPT_FIELDS = ['statusCode', 'code', 'validation', 'validationContext'] as const;

function isLoggedError(value: unknown): value is LoggedError {
  if (typeof value !== 'object' || value === null || value instanceof Error) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.type === 'string' &&
    typeof record.message === 'string' &&
    typeof record.stack === 'string'
  );
}

/**
 * The shape logged for an error: `describeError`'s masked message and cause
 * chain plus a masked stack. Pino's default `err` serializer prints the raw
 * message (a failed Drizzle query carries its bound params) and skips the
 * masking. Install this as a logger's `err` serializer (see `loggerOptions`);
 * it is idempotent, so an already-serialized error passes through unchanged.
 */
export function serializeError(error: unknown): LoggedError {
  if (isLoggedError(error)) return error;
  const logged: LoggedError = {
    type: error instanceof Error ? error.name : typeof error,
    message: describeError(error),
    stack: scrubbedStack(error) ?? '',
  };
  if (typeof error === 'object' && error !== null) {
    const record = error as Record<string, unknown>;
    for (const key of KEPT_FIELDS) {
      if (record[key] !== undefined) logged[key] = record[key];
    }
  }
  return logged;
}

const REDACTED_PATHS = [
  'req.headers.authorization',
  'req.headers["x-api-key"]',
  'req.headers["x-brain-key"]',
  'res.headers["set-cookie"]',
];

type LogMethodArgs = [unknown, ...unknown[]];

/**
 * pino `hooks.logMethod`: masks the message. Fastify logs a route error as
 * `log.error({ err }, error.message)` and pino takes `err.message` as the
 * message for `log.error(err)`, so the raw Drizzle `params:` text would
 * otherwise land in `msg`.
 */
export function scrubLogMessage(
  this: unknown,
  args: LogMethodArgs,
  method: (...args: unknown[]) => void,
): void {
  const [first, second, ...rest] = args;
  let next: unknown[] = args;
  if (typeof first === 'string') {
    next = [scrub(first), second, ...rest];
  } else if (first instanceof Error) {
    // pino would use the raw message as `msg`.
    next = [{ err: first }, scrub(first.message)];
  } else if (typeof second === 'string') {
    next = [first, scrub(second), ...rest];
  } else if (second === undefined && typeof first === 'object' && first !== null) {
    const err = (first as { err?: unknown }).err;
    if (err instanceof Error) next = [first, scrub(err.message)];
  }
  // pino counts the arguments, so do not pass a trailing undefined.
  while (next.length > 1 && next[next.length - 1] === undefined) next.pop();
  method.apply(this, next);
}

/** Options shared by the API's logger and the worker's, so they cannot drift. */
export const loggerOptions = {
  serializers: { err: serializeError },
  hooks: { logMethod: scrubLogMessage },
  redact: { paths: REDACTED_PATHS, remove: true },
};
