import fastifyRateLimit from '@fastify/rate-limit';
import { FastifyInstance, RouteHandlerMethod } from 'fastify';
import { PUBLIC_ROUTE } from './access';
import { chatClientKey } from './chatRateLimit';

/**
 * Limits of the public `/fitcheck` endpoint (#298). Every request is a model
 * call, and one on a long posting is two (requirements extraction, then the
 * fit check), so it is limited more tightly than `/chat`.
 *
 * - `perMinute` requests per client per minute (`@fastify/rate-limit`).
 * - `clientDaily` requests per client and `globalDaily` across all clients per
 *   UTC day, counted in this process's memory: the backend runs one replica,
 *   so they are global; with more replicas they apply per replica, and a
 *   restart resets them.
 */
export const FITCHECK_LIMITS = { perMinute: 5, clientDaily: 20, globalDaily: 300 } as const;

export type FitcheckLimits = { [K in keyof typeof FITCHECK_LIMITS]: number };

const utcDay = (now: number): string => new Date(now).toISOString().slice(0, 10);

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

  /** Spends one request for the client; false (nothing spent) when either cap is reached. */
  tryConsume(client: string): boolean {
    const today = utcDay(this.now());
    if (today !== this.day) {
      this.day = today;
      this.total = 0;
      this.perClient.clear();
    }
    const used = this.perClient.get(client) ?? 0;
    if (this.total >= this.globalCap || used >= this.clientCap) return false;
    this.total += 1;
    this.perClient.set(client, used + 1);
    return true;
  }
}

/**
 * Registers `POST /fitcheck` in its own scope with the per-minute limiter and
 * the daily caps, so they apply to it and nothing else. Both answer 429 with
 * an `error` the fitcheck form shows.
 */
export async function registerFitcheckRoute(
  app: FastifyInstance,
  handler: RouteHandlerMethod,
  options: Partial<FitcheckLimits> & { now?: () => number } = {},
): Promise<void> {
  const limits = { ...FITCHECK_LIMITS, ...options };
  const budget = new FitcheckDailyBudget(limits.clientDaily, limits.globalDaily, options.now);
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
        // After the per-minute limiter (onRequest), before the handler spends model calls.
        preHandler: async (req, reply) => {
          if (!budget.tryConsume(chatClientKey(req))) {
            return reply.code(429).send({
              error: 'The fit check has reached its daily limit. Please try again tomorrow.',
            });
          }
        },
      },
      handler,
    );
  });
}
