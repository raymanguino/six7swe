import { describeError, scrubbedStack } from './describeError';

export type LoggedError = {
  type: string;
  /** The message and the cause chain, with credentials and bound params masked. */
  message: string;
  /** Empty when the error has no stack. */
  stack: string;
};

/**
 * The shape logged for an error: `describeError`'s masked message and cause
 * chain plus a masked stack. Pino's default `err` serializer prints the raw
 * message (a failed Drizzle query carries its bound params) and skips the
 * masking, so pass errors through this, or install it as the logger's `err`
 * serializer.
 */
export function serializeError(error: unknown): LoggedError {
  return {
    type: error instanceof Error ? error.name : typeof error,
    message: describeError(error),
    stack: scrubbedStack(error) ?? '',
  };
}
