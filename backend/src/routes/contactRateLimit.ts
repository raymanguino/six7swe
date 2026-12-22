import fastifyRateLimit from '@fastify/rate-limit';
import { FastifyInstance, FastifyRequest, RouteHandlerMethod } from 'fastify';
import { PUBLIC_ROUTE } from './access';
import { chatClientKey } from './chatRateLimit';
import { FitcheckDailyBudget, secondsUntilUtcMidnight } from './fitcheckRateLimit';
import { validateContactBody } from './handlers/contactHandlers';

/**
 * Limits of the public `POST /contact` route (#447). Every accepted request
 * sends an email, so an unlimited route lets a script flood the inbox and burn
 * the Resend quota.
 *
 * - `perMinute` requests per client per minute (`@fastify/rate-limit`).
 * - `clientDaily` per client and `globalDaily` across all clients per UTC day,
 *   counted in this process's memory (one replica; a restart resets them).
 *   Only valid requests count: an invalid body (400) is not counted, and a
 *   request that ends in a 5xx (recipient unset, delivery failed) is given
 *   back, on the day it was spent.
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

export async function registerContactRoute(
  app: FastifyInstance,
  handler: RouteHandlerMethod,
  options: Partial<ContactLimits> & { now?: () => number } = {},
): Promise<void> {
  const limits: ContactLimits = {
    perMinute: options.perMinute ?? CONTACT_LIMITS.perMinute,
    clientDaily: options.clientDaily ?? CONTACT_LIMITS.clientDaily,
    globalDaily: options.globalDaily ?? CONTACT_LIMITS.globalDaily,
  };
  const now = options.now ?? Date.now;
  const budget = new FitcheckDailyBudget(limits.clientDaily, limits.globalDaily, now);
  const spent = new WeakMap<FastifyRequest, { client: string; day: string }>();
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
        // Runs after the per-minute limiter and body parsing. A body the handler
        // would reject with 400 spends nothing.
        preHandler: async (req, reply) => {
          if ('error' in validateContactBody(req.body)) return;
          const client = chatClientKey(req);
          const day = budget.tryConsume(client);
          if (day === null) {
            return reply
              .code(429)
              .header('retry-after', String(secondsUntilUtcMidnight(now())))
              .send({
                statusCode: 429,
                error: 'The contact form has reached its daily limit. Please try again tomorrow.',
              });
          }
          spent.set(req, { client, day });
        },
      },
      handler,
    );
    // A request that failed on our side (5xx) gives its unit back.
    scope.addHook('onResponse', async (req, reply) => {
      const unit = spent.get(req);
      if (!unit) return;
      spent.delete(req);
      if (reply.statusCode >= 500) budget.refund(unit.client, unit.day);
    });
  });
}
