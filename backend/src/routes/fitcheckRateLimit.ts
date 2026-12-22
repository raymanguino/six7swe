import fastifyRateLimit from '@fastify/rate-limit';
import { FastifyInstance, FastifyRequest, RouteHandlerMethod } from 'fastify';
import { getFitcheckConfig } from '../config/fitcheck';
import { PUBLIC_ROUTE } from './access';
import { chatClientKey } from './chatRateLimit';
import { isFitcheckRefundable, onFitcheckRefundable, validateFitcheckBody } from './fitcheckValidation';

/**
 * Limits of the public `/fitcheck` endpoint (#298). Every request is a model
 * call, and one on a long posting is two (requirements extraction, then the
 * fit check), so it is limited more tightly than `/chat`.
 *
 * - `perMinute` requests per client per minute (`@fastify/rate-limit`).
 * - `clientDaily` requests per client and `globalDaily` across all clients per
 *   UTC day (`FITCHECK_CLIENT_DAILY_CAP` and `FITCHECK_DAILY_CAP`, see
 *   `config/fitcheck.ts`; defaults 20 and 300), counted in this process's
 *   memory: the backend runs one replica,
 *   so they are global; with more replicas they apply per replica, and a
 *   restart resets them. They count only requests that can reach the model:
 *   an invalid body (400) is not counted, and a request the handler marks as
 *   ending before any model call (retrieval unavailable, or the client
 *   leaving before the assessment, on a posting short enough to skip the
 *   extraction) is given back, on the day it was spent.
 *   Other failures may follow a paid model call and stay counted.
 */
export const FITCHECK_RATE_LIMIT = { perMinute: 5 } as const;

export interface FitcheckLimits {
  perMinute: number;
  clientDaily: number;
  globalDaily: number;
}

const DAY_MS = 86_400_000;
const utcDay = (now: number): string => new Date(now).toISOString().slice(0, 10);

/** Seconds until the next 00:00 UTC. */
export const secondsUntilUtcMidnight = (now: number): number =>
  Math.max(1, Math.ceil((Date.parse(`${utcDay(now)}T00:00:00Z`) + DAY_MS - now) / 1000));

/** Daily request counts, per client and overall, reset at 00:00 UTC. */
export class FitcheckDailyBudget {
  private day = '';
  private total = 0;
  private readonly perClient = new Map<string, number>();

  constructor(
    private readonly clientCap: number,
    private readonly globalCap: number,
    private readonly now: () => number = Date.now,
  ) {}

  private rollDay(): void {
    const today = utcDay(this.now());
    if (today !== this.day) {
      this.day = today;
      this.total = 0;
      this.perClient.clear();
    }
  }

  /**
   * Spends one request for the client and returns the UTC day it was spent on
   * (the token for `refund`); null, with nothing spent, when either cap is reached.
   */
  tryConsume(client: string): string | null {
    this.rollDay();
    const used = this.perClient.get(client) ?? 0;
    if (this.total >= this.globalCap || used >= this.clientCap) return null;
    this.total += 1;
    this.perClient.set(client, used + 1);
    return this.day;
  }

  /** Gives back a unit spent on `day`; a no-op once the day has rolled over. */
  refund(client: string, day: string): void {
    this.rollDay();
    if (day !== this.day) return;
    const used = this.perClient.get(client) ?? 0;
    if (used === 0) return;
    this.total = Math.max(0, this.total - 1);
    this.perClient.set(client, used - 1);
  }
}

/**
 * Registers `POST /fitcheck` in its own scope with the per-minute limiter and
 * the daily caps, so they apply to it and nothing else. Both answer 429 with
 * `statusCode`, `error` (what the fitcheck form shows) and `retry-after`.
 */
export async function registerFitcheckRoute(
  app: FastifyInstance,
  handler: RouteHandlerMethod,
  options: Partial<FitcheckLimits> & { now?: () => number } = {},
): Promise<void> {
  const config = getFitcheckConfig();
  const limits: FitcheckLimits = {
    perMinute: FITCHECK_RATE_LIMIT.perMinute,
    clientDaily: config.clientDailyCap,
    globalDaily: config.dailyCap,
    ...options,
  };
  const now = options.now ?? Date.now;
  const budget = new FitcheckDailyBudget(limits.clientDaily, limits.globalDaily, now);
  const spent = new WeakMap<
    FastifyRequest,
    { client: string; day: string; refunded: boolean; closed: boolean }
  >();
  /**
   * Gives the unit back once, if the request is marked refundable. Called when the response
   * ends (`onResponse`), when the connection closes (a client that aborts a stream may skip
   * `onResponse`), and when the handler marks the request after the connection closed.
   */
  const settle = (req: FastifyRequest, closing = false): void => {
    const unit = spent.get(req);
    if (!unit) return;
    if (closing) unit.closed = true;
    if (!unit.refunded && isFitcheckRefundable(req)) {
      unit.refunded = true;
      budget.refund(unit.client, unit.day);
    }
  };
  await app.register(async (scope) => {
    await scope.register(fastifyRateLimit, {
      global: false,
      keyGenerator: chatClientKey,
      errorResponseBuilder: (_req, context) => ({
        statusCode: context.statusCode,
        error: `You're running fit checks too quickly. Try again in ${context.after}.`,
      }),
    });
    scope.post(
      '/fitcheck',
      {
        config: {
          ...PUBLIC_ROUTE.config,
          rateLimit: { max: limits.perMinute, timeWindow: '1 minute' },
        },
        // Runs after the per-minute limiter (onRequest) and body parsing, before the handler
        // spends model calls. A body the handler would reject with 400 spends nothing.
        preHandler: async (req, reply) => {
          if ('error' in validateFitcheckBody(req.body)) return;
          const client = chatClientKey(req);
          const day = budget.tryConsume(client);
          if (day === null) {
            return reply
              .code(429)
              .header('retry-after', String(secondsUntilUtcMidnight(now())))
              .send({
                statusCode: 429,
                error: 'The fit check has reached its daily limit. Please try again tomorrow.',
              });
          }
          spent.set(req, { client, day, refunded: false, closed: false });
          reply.raw.once('close', () => settle(req, true));
          onFitcheckRefundable(req, () => {
            if (spent.get(req)?.closed) settle(req);
          });
        },
      },
      handler,
    );
    // Only a request the handler marked as failing before any model call gives its unit back.
    scope.addHook('onResponse', async (req) => {
      settle(req);
    });
  });
}
