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
