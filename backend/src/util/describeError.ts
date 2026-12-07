/**
 * An error's message plus its chain of causes (and an AggregateError's
 * sub-errors), which is where postgres.js and Drizzle put the underlying
 * database error (ECONNREFUSED, auth failures). For CLI and startup output, not
 * for API responses. Connection strings, credentials and bound query params are
 * masked, and a cyclic or very deep chain is cut short.
 *
 * Keep in sync with `knowledge/src/lib/describeError.ts`, which is a copy of
 * this file (the knowledge service cannot import backend code).
 */

/** Deepest cause shown; the root error is depth 0. */
export const MAX_CAUSE_DEPTH = 8;

const POSTGRES_URL = /postgres(?:ql)?:\/\/\S+/gi;
// scheme://user:pass@host, up to the last '@' before the path, so a password
// holding an unencoded '@' does not leak its tail.
const URL_CREDENTIALS = /([a-z][a-z0-9+.-]*:\/\/)[^\s/]*@/gi;
// name=value, name: value and "name":"value", including prefixed names
// (access_token, DB_PASSWORD) and quoted values holding spaces.
const KEY_VALUE_SECRET =
  /(["']?[\w.-]*(?:password|passwd|pwd|secret|token|api[-_]?key)[\w.-]*["']?\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/gi;
const BEARER = /\bBearer\s+\S+/gi;
const JWT = /\beyJ[\w-]+\.[\w-]+\.[\w-]*/g;
// Drizzle appends the bound params to a failed query's message. Stops before a
// stack frame so the frames of a stack survive.
const QUERY_PARAMS = /\bparams:[\s\S]*?(?=\n\s+at |$)/gi;

/** Masks credentials, connection strings and bound params in error text. */
export function scrub(text: string): string {
  return text
    .replace(QUERY_PARAMS, 'params: [redacted]')
    .replace(POSTGRES_URL, 'postgres://[redacted]')
    .replace(URL_CREDENTIALS, '$1[redacted]@')
    .replace(KEY_VALUE_SECRET, '$1[redacted]')
    .replace(BEARER, 'Bearer [redacted]')
    .replace(JWT, '[redacted]');
}

function propertyOf(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

function stringify(value: unknown): string {
  const message = propertyOf(value, 'message');
  if (typeof message === 'string' && message) return message;
  try {
    return String(value);
  } catch {
    return '[unprintable]';
  }
}

function line(error: unknown): string {
  let text = error instanceof Error ? error.message || error.name : stringify(error);
  const rawCode = propertyOf(error, 'code');
  const code = typeof rawCode === 'string' || typeof rawCode === 'number' ? String(rawCode) : '';
  if (code && !text.includes(code)) text = text ? `${text} (${code})` : `(${code})`;
  return scrub(text);
}

function walk(error: unknown, depth: number, seen: Set<unknown>, lines: string[]): void {
  if (depth > MAX_CAUSE_DEPTH) return;
  // Only objects can form a cycle; two equal strings are two separate errors.
  if (typeof error === 'object' && error !== null) {
    if (seen.has(error)) return;
    seen.add(error);
  }
  lines.push(depth === 0 ? line(error) : `  cause: ${line(error)}`);
  const errors = propertyOf(error, 'errors');
  if (error instanceof Error && Array.isArray(errors)) {
    for (const sub of errors as unknown[]) walk(sub, depth + 1, seen, lines);
  }
  const cause = error instanceof Error ? propertyOf(error, 'cause') : undefined;
  if (cause !== undefined && cause !== null) walk(cause, depth + 1, seen, lines);
}

export function describeError(error: unknown): string {
  const lines: string[] = [];
  walk(error, 0, new Set(), lines);
  return lines.join('\n');
}

/** The error's stack with the same masking, or undefined when it has none. */
export function scrubbedStack(error: unknown): string | undefined {
  const stack = propertyOf(error, 'stack');
  return typeof stack === 'string' ? scrub(stack) : undefined;
}
