/** Postgres error code for a unique constraint violation. */
const UNIQUE_VIOLATION = '23505';

/** Bound on the `.cause` walk, so a cyclic chain cannot loop forever. */
const MAX_CAUSE_DEPTH = 10;

/**
 * The error, or the first node in its `.cause` chain, that carries the
 * Postgres unique violation code; null when there is none.
 *
 * drizzle-orm wraps driver errors in `DrizzleQueryError`, so the Postgres
 * code lives on `error.cause` rather than on the error itself.
 */
function uniqueViolationNode(error: unknown): object | null {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (
    typeof current === 'object' &&
    current !== null &&
    !seen.has(current) &&
    seen.size < MAX_CAUSE_DEPTH
  ) {
    if ((current as { code?: unknown }).code === UNIQUE_VIOLATION) {
      return current;
    }
    seen.add(current);
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

/**
 * True when the error, or anything in its `.cause` chain, is a Postgres
 * unique constraint violation.
 */
export function isUniqueViolation(error: unknown): boolean {
  return uniqueViolationNode(error) !== null;
}

/**
 * The constraint a unique violation names, read from the same node that
 * carries the violation code; null when the error is not a unique violation
 * or the driver reported no constraint.
 */
export function uniqueViolationConstraint(error: unknown): string | null {
  const constraint = (uniqueViolationNode(error) as { constraint_name?: unknown } | null)
    ?.constraint_name;
  return typeof constraint === 'string' ? constraint : null;
}
