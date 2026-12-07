import * as refreshStatusService from '../../db/api/refreshStatus';
import { startStaleRefreshReaper } from '../../services/jobHunt/staleRefreshReaper';

jest.mock('../../db/api/refreshStatus', () => ({ failStaleRefreshes: jest.fn() }));

const SECRET = 'hunter2-s3cret';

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
    const logger = { warn: jest.fn(), error: jest.fn() };

    const stop = await startStaleRefreshReaper(logger);
    await jest.advanceTimersByTimeAsync(60 * 60_000);
    stop();

    expect(logger.error).toHaveBeenCalled();
    const text = JSON.stringify(logger.error.mock.calls);
    expect(text).not.toContain(SECRET);
    expect(text).toContain('ECONNREFUSED');
  });
});
