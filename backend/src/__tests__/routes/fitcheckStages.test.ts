import Fastify, { FastifyInstance } from 'fastify';
import { fitcheckHandler, type FitcheckEvent } from '../../routes/handlers/fitcheckHandlers';
import { registerFitcheckRoute } from '../../routes/fitcheckRateLimit';
import { getFitcheckContext } from '../../data/chatContext';
import { fitCheckWithContext } from '../../services/ai';
import { MiniMaxApiError } from '../../services/minimaxService';

jest.mock('../../data/chatContext', () => ({
  ...jest.requireActual('../../data/chatContext'),
  getFitcheckContext: jest.fn(),
}));
jest.mock('../../services/ai', () => ({
  ...jest.requireActual('../../services/ai'),
  fitCheckWithContext: jest.fn(),
}));

const mockedContext = jest.mocked(getFitcheckContext);
const mockedFit = jest.mocked(fitCheckWithContext);

const events = (body: string): FitcheckEvent[] =>
  body
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as FitcheckEvent);

const last = <T>(items: T[]): T | undefined => items[items.length - 1];

const output = {
  snarky_preamble: null,
  verdict: 'strong' as const,
  where_i_match: [{ heading: 'TypeScript', details: 'Daily' }],
  gaps_to_note: [],
  where_i_dont_fit: [],
  what_does_transfer: '',
  recommendation: 'Apply.',
};

const retrieved = { mode: 'retrieved' as const, context: 'ctx', chunkCount: 1 };
const unavailable = {
  mode: 'no-background' as const,
  reason: 'unavailable' as const,
  context: 'note',
  chunkCount: 0 as const,
};

describe('POST /fitcheck stages', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = Fastify({ logger: false });
    // A daily cap of 1 per client shows whether a unit was given back.
    await registerFitcheckRoute(app, fitcheckHandler, { clientDaily: 1, perMinute: 100 });
    await app.ready();
    mockedFit.mockResolvedValue(output);
  });

  afterEach(async () => {
    await app.close();
    mockedContext.mockReset();
    mockedFit.mockReset();
  });

  const post = (jobDescription: unknown) =>
    app.inject({ method: 'POST', url: '/fitcheck', payload: { jobDescription } });

  it('streams retrieving, assessing, then the result for a short posting', async () => {
    mockedContext.mockImplementation(async (options) => {
      options.onStage?.('retrieving');
      return retrieved;
    });
    const res = await post('Senior engineer');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/x-ndjson');
    expect(events(res.body)).toEqual([
      { type: 'stage', stage: 'retrieving' },
      { type: 'stage', stage: 'assessing' },
      {
        type: 'result',
        result: {
          snarkyPreamble: null,
          verdict: 'strong',
          whereIMatch: [{ heading: 'TypeScript', details: 'Daily' }],
          gapsToNote: [],
          whereIDontFit: [],
          whatDoesTransfer: '',
          recommendation: 'Apply.',
        },
      },
    ]);
  });

  it('streams extracting first when the posting needs the requirements extraction', async () => {
    mockedContext.mockImplementation(async (options) => {
      options.onStage?.('extracting');
      options.onStage?.('retrieving');
      return retrieved;
    });
    const res = await post('x'.repeat(5000));
    expect(events(res.body).map((e) => (e.type === 'stage' ? e.stage : e.type))).toEqual([
      'extracting',
      'retrieving',
      'assessing',
      'result',
    ]);
  });

  it('reports a model failure after the stream started as an error event', async () => {
    mockedContext.mockResolvedValue(retrieved);
    mockedFit.mockRejectedValue(new MiniMaxApiError('down', 503));
    const res = await post('Engineer');
    expect(res.statusCode).toBe(200);
    expect(last(events(res.body))).toEqual({
      type: 'error',
      error: 'The AI service is temporarily unavailable. Please try again.',
    });
  });

  it('reports an unexpected failure with the generic message', async () => {
    mockedContext.mockRejectedValue(new Error('boom'));
    const res = await post('Engineer');
    expect(events(res.body)).toEqual([
      {
        type: 'error',
        error: 'Something went wrong while analyzing this job fit. Please try again.',
      },
    ]);
  });

  it('keeps 400 for an invalid body, before any stream', async () => {
    const res = await post('   ');
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'Job description is required' });
    expect(mockedContext).not.toHaveBeenCalled();
  });

  it('keeps 429 once the daily cap is reached', async () => {
    mockedContext.mockResolvedValue(retrieved);
    expect((await post('Engineer')).statusCode).toBe(200);
    const res = await post('Engineer');
    expect(res.statusCode).toBe(429);
    expect(res.headers['retry-after']).toBeDefined();
  });

  it('gives the daily-cap unit back when retrieval is unavailable on a short posting', async () => {
    mockedContext.mockResolvedValue(unavailable);
    const first = await post('Engineer');
    expect(last(events(first.body))).toMatchObject({ type: 'error' });
    expect(mockedFit).not.toHaveBeenCalled();
    // The cap is 1 per client: a second request passes only if the unit came back.
    expect((await post('Engineer')).statusCode).toBe(200);
  });

  it('keeps the unit spent when retrieval is unavailable on a long posting', async () => {
    mockedContext.mockResolvedValue(unavailable);
    await post('x'.repeat(5000));
    expect((await post('Engineer')).statusCode).toBe(429);
  });
});
