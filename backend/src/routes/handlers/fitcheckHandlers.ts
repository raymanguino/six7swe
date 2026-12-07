import { FastifyRequest, FastifyReply } from 'fastify';
import { markFitcheckRefundable, validateFitcheckBody } from '../fitcheckValidation';
import { fitsRetrieveQuery } from '../../services/ai/roleRequirements';
import { getFitcheckContext } from '../../data/chatContext';
import { fitCheckWithContext } from '../../services/ai';
import { MiniMaxApiError } from '../../services/minimaxService';

export async function fitcheckHandler(request: FastifyRequest, reply: FastifyReply) {
  try {
    const checked = validateFitcheckBody(request.body);
    if ('error' in checked) {
      return reply.code(400).send({ error: checked.error });
    }
    const trimmed = checked.jobDescription;

    // Retrieval with the job description as the query, as job matching does.
    const background = await getFitcheckContext({ jobDescription: trimmed, log: request.log });
    if (background.mode === 'no-background' && background.reason === 'unavailable') {
      // A posting that fits the retrieval query skips the requirements extraction, so this
      // failure came before any model call and its daily-cap unit is given back. A longer
      // one may already have paid for the extraction.
      if (fitsRetrieveQuery(trimmed)) markFitcheckRefundable(request);
      // A verdict with no background would only be a guess.
      return reply
        .code(503)
        .send({ error: 'The fit check is unavailable right now. Please try again later.' });
    }

    const output = await fitCheckWithContext(trimmed, background.context);

    return reply.code(200).send({
      snarkyPreamble: output.snarky_preamble,
      verdict: output.verdict,
      whereIMatch: output.where_i_match ?? [],
      gapsToNote: output.gaps_to_note ?? [],
      whereIDontFit: output.where_i_dont_fit ?? [],
      whatDoesTransfer: output.what_does_transfer ?? '',
      recommendation: output.recommendation,
    });
  } catch (error) {
    request.log.error({ err: error }, 'Error in FitCheck handler');
    if (error instanceof MiniMaxApiError) {
      return reply
        .code(502)
        .send({ error: 'The AI service is temporarily unavailable. Please try again.' });
    }
    return reply
      .code(500)
      .send({ error: 'Something went wrong while analyzing this job fit. Please try again.' });
  }
}
