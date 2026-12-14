import { PassThrough } from 'node:stream';
import { FastifyRequest, FastifyReply } from 'fastify';
import { markFitcheckRefundable, validateFitcheckBody } from '../fitcheckValidation';
import { fitsRetrieveQuery } from '../../services/ai/roleRequirements';
import { getFitcheckContext } from '../../data/chatContext';
import { fitCheckWithContext } from '../../services/ai';
import { MiniMaxApiError } from '../../services/minimaxService';

/** The step the request is in, sent before the step starts. */
export type FitcheckStage = 'extracting' | 'retrieving' | 'assessing';

/**
 * One line of the `POST /fitcheck` response body (newline-delimited JSON): a `stage` before each
 * step, then exactly one `result` or `error`.
 */
export type FitcheckEvent =
  | { type: 'stage'; stage: FitcheckStage }
  | { type: 'result'; result: Record<string, unknown> }
  | { type: 'error'; error: string };

const UNAVAILABLE = 'The fit check is unavailable right now. Please try again later.';
const AI_DOWN = 'The AI service is temporarily unavailable. Please try again.';
const GENERIC = 'Something went wrong while analyzing this job fit. Please try again.';

/**
 * Errors before any work starts (400 validation, 429 limits) are plain JSON with their status
 * codes. Once the stream starts the status is 200, so a failure is an `error` event instead.
 */
export async function fitcheckHandler(request: FastifyRequest, reply: FastifyReply) {
  const checked = validateFitcheckBody(request.body);
  if ('error' in checked) {
    return reply.code(400).send({ error: checked.error });
  }
  const trimmed = checked.jobDescription;

  // Sent as a stream (not hijacked), so the response hooks, including the daily-cap refund, run
  // when it ends.
  const stream = new PassThrough();
  stream.on('error', () => {
    // The client went away mid-request; nothing is left to write to.
  });
  // Set when the client goes away before the response finished; the rest of the work is skipped.
  let disconnected = false;
  const onGone = (): void => {
    if (!reply.raw.writableFinished) disconnected = true;
  };
  reply.raw.once('close', onGone);
  stream.once('close', onGone);
  const gone = (): boolean => disconnected || stream.destroyed;
  const emit = (event: FitcheckEvent): void => {
    if (!stream.destroyed && stream.writable) stream.write(`${JSON.stringify(event)}\n`);
  };

  // A posting that fits the retrieval query skips the requirements extraction, so a request that
  // ends before the assessment has made no model call and its daily-cap unit is given back. A
  // longer one may already have paid for the extraction.
  const refundIfNoModelCall = (): void => {
    if (fitsRetrieveQuery(trimmed)) markFitcheckRefundable(request);
  };

  void (async () => {
    try {
      // Retrieval with the job description as the query, as job matching does.
      const background = await getFitcheckContext({
        jobDescription: trimmed,
        log: request.log,
        onStage: (stage) => emit({ type: 'stage', stage }),
      });
      if (background.mode === 'no-background' && background.reason === 'unavailable') {
        // This failure came before any model call (see `refundIfNoModelCall`).
        refundIfNoModelCall();
        // A verdict with no background would only be a guess.
        emit({ type: 'error', error: UNAVAILABLE });
        return;
      }

      if (gone()) {
        // Gone after retrieval, before the assessment: the same rule applies.
        refundIfNoModelCall();
        return;
      }
      emit({ type: 'stage', stage: 'assessing' });
      const output = await fitCheckWithContext(trimmed, background.context);
      if (gone()) return;
      emit({
        type: 'result',
        result: {
          snarkyPreamble: output.snarky_preamble,
          verdict: output.verdict,
          whereIMatch: output.where_i_match ?? [],
          gapsToNote: output.gaps_to_note ?? [],
          whereIDontFit: output.where_i_dont_fit ?? [],
          whatDoesTransfer: output.what_does_transfer ?? '',
          recommendation: output.recommendation,
        },
      });
    } catch (error) {
      request.log.error({ err: error }, 'Error in FitCheck handler');
      emit({ type: 'error', error: error instanceof MiniMaxApiError ? AI_DOWN : GENERIC });
    } finally {
      stream.end();
    }
  })();

  return reply
    .code(200)
    .header('content-type', 'application/x-ndjson; charset=utf-8')
    .header('cache-control', 'no-cache')
    .header('x-accel-buffering', 'no')
    .send(stream);
}
