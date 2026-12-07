import fastifyRateLimit from '@fastify/rate-limit';
import { FastifyInstance, FastifyRequest, RouteHandlerMethod } from 'fastify';
import { PUBLIC_ROUTE } from './access';
import { chatClientKey } from './chatRateLimit';
import { validateFitcheckBody } from './fitcheckValidation';

/**
 * Limits of the public `/fitcheck` endpoint (#298). Every request is a model
 * call, and one on a long posting is two (requirements extraction, then the
 * fit check), so it is limited more tightly than `/chat`.
 *
 * - `perMinute` requests per client per minute (`@fastify/rate-limit`).
 * - `clientDaily` requests per client and `globalDaily` across all clients per
 *   UTC day, counted in this process's memory: the backend runs one replica,
 *   so they are global; with more replicas they apply per replica, and a
 *   restart resets them. They count only requests that can reach the model:
 *   an invalid body (400) is not counted, and a 5xx answer is given back.
 */
export const FITCHECK_LIMITS = { perMinute: 5, clientDaily: 20, globalDaily: 300 } as const;

export type FitcheckLimits = { [K in keyof typeof FITCHECK_LIMITS]: number };

const DAY_MS = 86_400_000;
const utcDay = (now: number): string => new Date(now).toISOString().slice(0, 10);

/** Seconds until the next 00:00 UTC. */
const secondsUntilUtcMidnight = (now: number): number =>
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

  /** Spends one request for the client; false (nothing spent) when either cap is reached. */
  tryConsume(client: string): boolean {
    this.rollDay();
    const used = this.perClient.get(client) ?? 0;
    if (this.total >= this.globalCap || used >= this.clientCap) return false;
    this.total += 1;
    this.perClient.set(client, used + 1);
    return true;
  }

  /** Gives one request back (a failed attempt), if the client has spent any today. */
  refund(client: string): void {
    this.rollDay();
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
  const limits = { ...FITCHECK_LIMITS, ...options };
  const now = options.now ?? Date.now;
  const budget = new FitcheckDailyBudget(limits.clientDaily, limits.globalDaily, now);
  const spent = new WeakMap<FastifyRequest, string>();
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
          if (!budget.tryConsume(client)) {
            return reply
              .code(429)
              .header('retry-after', String(secondsUntilUtcMidnight(now())))
              .send({
                statusCode: 429,
                error: 'The fit check has reached its daily limit. Please try again tomorrow.',
              });
          }
          spent.set(req, client);
        },
      },
      handler,
    );
    // A server-side failure (retrieval down, model error) gives the unit back.
    scope.addHook('onResponse', async (req, reply) => {
      const client = spent.get(req);
      if (client !== undefined && reply.statusCode >= 500) budget.refund(client);
    });
  });
}
