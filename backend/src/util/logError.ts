import { describeError, scrub, scrubStack, scrubbedStack } from './describeError';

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

function keptFields(source: unknown): Partial<LoggedError> {
  const kept: Partial<LoggedError> = {};
  if (typeof source !== 'object' || source === null) return kept;
  const record = source as Record<string, unknown>;
  for (const key of KEPT_FIELDS) {
    if (record[key] !== undefined) kept[key] = record[key];
  }
  return kept;
}

/**
 * The shape logged for an error: `describeError`'s masked message and cause
 * chain plus a masked stack. Pino's default `err` serializer prints the raw
 * message (a failed Drizzle query carries its bound params) and skips the
 * masking. Install this as a logger's `err` serializer (see `loggerOptions`).
 * It is idempotent: an already-serialized error is scrubbed again and keeps
 * only the allowlisted fields, so a look-alike object is never trusted. (A
 * second pass masks from a `params:` line to the end of the message, so cause
 * lines after it are dropped; nothing serializes twice today.)
 */
export function serializeError(error: unknown): LoggedError {
  if (isLoggedError(error)) {
    return {
      ...keptFields(error),
      type: error.type,
      message: scrub(error.message),
      stack: scrubStack(error.stack),
    };
  }
  return {
    ...keptFields(error),
    type: error instanceof Error ? error.name : typeof error,
    message: describeError(error),
    stack: scrubbedStack(error) ?? '',
  };
}

const REDACTED_PATHS = [
  'req.headers.authorization',
  'req.headers["x-api-key"]',
  'req.headers["x-brain-key"]',
  'res.headers["set-cookie"]',
];

type LogMethodArgs = [unknown, ...unknown[]];

// Keys of the merge object that carry message text: pino writes an explicit
// `msg` as the log message, and a top-level `message` (an error-like object
// logged as the merge object) is written as a field. Several call sites log an
// error's text as a string `error` field. Only string values are masked; an
// Error belongs under `err`, which the serializer handles.
const MESSAGE_KEYS = ['msg', 'message', 'error'] as const;

/** A copy of the merge object with its message keys masked; the caller's object is not changed. */
function scrubMessageFields(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value;
  const record = value as Record<string, unknown>;
  if (!MESSAGE_KEYS.some((key) => typeof record[key] === 'string')) return value;
  const copy: Record<string, unknown> = { ...record };
  for (const key of MESSAGE_KEYS) {
    const text = copy[key];
    if (typeof text === 'string') copy[key] = scrub(text);
  }
  return copy;
}

function isErrorLike(value: unknown): boolean {
  return (
    value instanceof Error ||
    (typeof value === 'object' &&
      value !== null &&
      typeof (value as { message?: unknown }).message === 'string')
  );
}

/**
 * pino `hooks.logMethod`: masks the message and its string format arguments.
 * Fastify logs a route error as `log.error({ err }, error.message)` and pino
 * takes `err.message` as the message for `log.error(err)`, so the raw Drizzle
 * `params:` text would otherwise land in `msg`.
 */
export function scrubLogMessage(
  this: unknown,
  args: LogMethodArgs,
  method: (...args: unknown[]) => void,
): void {
  const [first, ...others] = args;
  // Format arguments are interpolated into `msg`: strings are masked, and an
  // error (pino's `%s` prints its raw message) becomes its masked description.
  const scrubStrings = (values: unknown[]): unknown[] =>
    values.map((value) => {
      if (typeof value === 'string') return scrub(value);
      if (isErrorLike(value)) return describeError(value);
      return value;
    });
  let next: unknown[];
  if (typeof first === 'string') {
    next = [scrub(first), ...scrubStrings(others)];
  } else if (first instanceof Error) {
    // `log.error(err, 'context')` keeps its message; without one pino would
    // use the raw error message as `msg`.
    next =
      typeof others[0] === 'string'
        ? [{ err: first }, ...scrubStrings(others)]
        : [{ err: first }, scrub(first.message), ...scrubStrings(others.slice(1))];
  } else {
    next = [scrubMessageFields(first), ...scrubStrings(others)];
    const err =
      typeof first === 'object' && first !== null ? (first as { err?: unknown }).err : undefined;
    const message =
      typeof err === 'object' && err !== null ? (err as { message?: unknown }).message : undefined;
    const hasMsg = (first as { msg?: unknown } | null)?.msg !== undefined;
    if (others[0] === undefined && !hasMsg && typeof message === 'string') {
      next = [next[0], scrub(message)];
    }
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
