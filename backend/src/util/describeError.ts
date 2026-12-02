/**
 * An error's message plus its chain of causes, which is where postgres.js and
 * Drizzle put the underlying database error (ECONNREFUSED, auth failures). For
 * CLI and startup output, not for API responses. Connection strings and
 * credentials are masked, and a cyclic or very long chain is cut short.
 */

const MAX_CAUSE_DEPTH = 8;

// Any scheme://user:pass@host, and whole postgres URLs, so a URL embedded in a
// message never reaches the output.
const URL_CREDENTIALS = /([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi;
const POSTGRES_URL = /postgres(?:ql)?:\/\/[^\s'"]+/gi;

function scrub(text: string): string {
  return text
    .replace(POSTGRES_URL, 'postgres://[redacted]')
    .replace(URL_CREDENTIALS, '$1[redacted]@');
}

function codeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' || typeof code === 'number' ? String(code) : undefined;
}

function line(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const code = codeOf(error);
  return scrub(code && !message.includes(code) ? `${message} (${code})` : message);
}

export function describeError(error: unknown): string {
  const lines = [line(error)];
  const seen = new Set<unknown>([error]);
  let current: unknown = causeOf(error);
  while (current !== undefined && current !== null && lines.length <= MAX_CAUSE_DEPTH) {
    if (seen.has(current)) break;
    seen.add(current);
    lines.push(`  cause: ${line(current)}`);
    current = causeOf(current);
  }
  return lines.join('\n');
}

// The backend's tsconfig lib predates Error.cause (ES2022), so read it untyped.
function causeOf(error: unknown): unknown {
  return error instanceof Error ? (error as { cause?: unknown }).cause : undefined;
}
