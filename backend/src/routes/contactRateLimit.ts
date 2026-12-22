import fastifyRateLimit from '@fastify/rate-limit';
import { FastifyInstance, RouteHandlerMethod } from 'fastify';
import { PUBLIC_ROUTE } from './access';
import { chatClientKey } from './chatRateLimit';
import { FitcheckDailyBudget } from './fitcheckRateLimit';

/**
 * Limits of the public `POST /contact` route (#447). Every accepted request
 * sends an email, so an unlimited route lets a script flood the inbox and burn
 * the Resend quota.
 *
 * - `perMinute` requests per client per minute (`@fastify/rate-limit`).
 * - `clientDaily` per client and `globalDaily` across all clients per UTC day,
 *   counted in this process's memory (one replica; a restart resets them).
 *
 * Clients are keyed like `/chat` (`chatClientKey`: the last `X-Forwarded-For`
 * entry). Both limits answer 429 with `statusCode`, `error` (what the form
 * shows) and `retry-after`.
 */
export const CONTACT_LIMITS = { perMinute: 3, clientDaily: 10, globalDaily: 100 } as const;

export interface ContactLimits {
  perMinute: number;
  clientDaily: number;
  globalDaily: number;
}

const DAY_MS = 86_400_000;

export async function registerContactRoute(
  app: FastifyInstance,
  handler: RouteHandlerMethod,
  options: Partial<ContactLimits> & { now?: () => number } = {},
): Promise<void> {
  const limits: ContactLimits = { ...CONTACT_LIMITS, ...options };
  const now = options.now ?? Date.now;
  const budget = new FitcheckDailyBudget(limits.clientDaily, limits.globalDaily, now);
  await app.register(async (scope) => {
    await scope.register(fastifyRateLimit, {
      global: false,
      keyGenerator: chatClientKey,
      errorResponseBuilder: (_req, context) => ({
        statusCode: context.statusCode,
        error: `You're sending messages too quickly. Try again in ${context.after}.`,
      }),
    });
    scope.post(
      '/contact',
      {
        config: {
          ...PUBLIC_ROUTE.config,
          rateLimit: { max: limits.perMinute, timeWindow: '1 minute' },
        },
        preHandler: async (req, reply) => {
          if (budget.tryConsume(chatClientKey(req)) !== null) return;
          const t = now();
          const untilMidnight = Math.max(1, Math.ceil((DAY_MS - (t % DAY_MS)) / 1000));
          return reply.code(429).header('retry-after', String(untilMidnight)).send({
            statusCode: 429,
            error: 'The contact form has reached its daily limit. Please try again tomorrow.',
          });
        },
      },
      handler,
    );
  });
}
