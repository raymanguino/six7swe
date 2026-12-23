import pino from 'pino';
import { loggerOptions } from '../../util/logError';
import * as refreshStatusService from '../../db/api/refreshStatus';
import {
  reapStaleRefreshes,
  startStaleRefreshReaper,
} from '../../services/jobHunt/staleRefreshReaper';

jest.mock('../../db/api/refreshStatus', () => ({ failStaleRefreshes: jest.fn() }));

const SECRET = 'hunter2-s3cret';

describe('reapStaleRefreshes', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it.each([
    [30, 60],
    [45, 90],
  ])('with a %i minute stale window, fails queued rows after %i minutes', async (stale, queued) => {
    jest.useFakeTimers();
    const failStale = jest.mocked(refreshStatusService.failStaleRefreshes);
    failStale.mockReset().mockResolvedValue(0);
    const minutesAgo = (m: number): Date => new Date(Date.now() - m * 60_000);

    await reapStaleRefreshes(stale);

    expect(failStale).toHaveBeenCalledWith(minutesAgo(stale), minutesAgo(queued));
  });
});

describe('startStaleRefreshReaper', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('logs a failed sweep without bound params and with the cause chain', async () => {
    jest.useFakeTimers();
    const failStale = jest.mocked(refreshStatusService.failStaleRefreshes);
    failStale.mockResolvedValueOnce(0).mockRejectedValue(
      Object.assign(new Error(`Failed query: select 1\nparams: ${SECRET}`), {
        cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:54322'), {
          code: 'ECONNREFUSED',
        }),
      }),
    );
    const chunks: string[] = [];
    const logger = pino(loggerOptions, { write: (chunk: string) => void chunks.push(chunk) });

    const stop = await startStaleRefreshReaper(logger);
    await jest.advanceTimersByTimeAsync(60 * 60_000);
    stop();

    const text = chunks.join('');
    expect(text).toContain('Stale refresh reap failed');
    expect(text).not.toContain(SECRET);
    expect(text).toContain('ECONNREFUSED');
  });
});
