import { INPUT_LIMITS } from '../constants';

/**
 * The trimmed job description, or the 400 message when the body would be
 * rejected. Shared by the handler and the daily-cap hook, so junk requests do
 * not spend the budget.
 */
export function validateFitcheckBody(
  body: unknown,
): { jobDescription: string } | { error: string } {
  const raw =
    typeof body === 'object' && body !== null
      ? (body as { jobDescription?: unknown }).jobDescription
      : undefined;
  if (!raw || typeof raw !== 'string' || !raw.trim()) {
    return { error: 'Job description is required' };
  }
  const trimmed = raw.trim();
  if (trimmed.length > INPUT_LIMITS.jobDescription) {
    return { error: `Job description must be at most ${INPUT_LIMITS.jobDescription} characters` };
  }
  return { jobDescription: trimmed };
}

const refundable = new WeakSet<object>();
const refundListeners = new WeakMap<object, () => void>();

/** Runs `listener` when the request is marked refundable after this call (see the daily cap). */
export function onFitcheckRefundable(request: object, listener: () => void): void {
  refundListeners.set(request, listener);
}

/**
 * Marks a request that failed before any model call, so its daily-cap unit is
 * given back. Only the handler sets it, on a path it knows made no model call.
 */
export function markFitcheckRefundable(request: object): void {
  refundable.add(request);
  refundListeners.get(request)?.();
}

export function isFitcheckRefundable(request: object): boolean {
  return refundable.has(request);
}
