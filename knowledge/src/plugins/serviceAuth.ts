import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { SERVICE_KEY_HEADER } from '../contract.js';
import { isSafeKeySegment } from '../lib/storageKeys.js';

/**
 * Who may call a route:
 * - `public`: anyone, no credentials.
 * - `service`: the portfolio and hunter backends, with the shared service key.
 * - `owner`: the knowledge base's owner, through the backend's owner proxy,
 *   with the owner key.
 *
 * - `mcp`: personal Claude clients through the MCP adapter (#89), with the
 *   MCP key (`KNOWLEDGE_MCP_KEY`) as `Authorization: Bearer` (what MCP clients
 *   send), never alongside a query string. Without an MCP key, no request
 *   passes.
 *
 * `service` and `owner` each accept only their own key: the service key gets
 * a 401 on owner routes and the owner key gets a 401 on service routes. Both
 * keys travel in the same `x-knowledge-key` header. The route, not the
 * header, decides which key is valid, so a second header would add no
 * protection. `mcp` has a key of its own, in a different header.
 *
 * The owner gate itself lives in the backend (#83). The service is reachable
 * only on Railway's private network, so the browser never calls it: the
 * backend verifies the Supabase JWT, requires `sub === OWNER_AUTH_ID` (403
 * otherwise), and only then forwards the request with the owner key. The
 * service does not verify the JWT again: the backend is the only holder of
 * the owner key, and a second check would need the user's token forwarded
 * and the JWKS configured here for no extra protection against a caller that
 * already holds the key. A caller with its own credential gets its own mode
 * (as `mcp` does) rather than replacing the `owner` entry, which the
 * backend's proxy relies on. `authenticators` can still override any mode.
 */
export type RouteAccess = 'public' | 'service' | 'owner' | 'mcp';

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Defaults to `service`: a route that forgets to declare access fails closed. */
    access?: RouteAccess;
  }
  interface FastifyRequest {
    /** The owner the request acts for; set by the auth hook, null on public routes. */
    ownerId: string | null;
  }
}

export const PUBLIC_ROUTE = { config: { access: 'public' } } as const;
export const SERVICE_ROUTE = { config: { access: 'service' } } as const;
export const OWNER_ROUTE = { config: { access: 'owner' } } as const;
export const MCP_ROUTE = { config: { access: 'mcp' } } as const;

/** Compares in constant time; hashing first makes the lengths equal. */
export function keysMatch(provided: string, expected: string): boolean {
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

class UnauthorizedError extends Error {
  readonly statusCode = 401;
  constructor() {
    super('Unauthorized');
    this.name = 'UnauthorizedError';
  }
}

/** The owner the request acts for. Throws a 401 on a route that set none. */
export function requireOwner(req: FastifyRequest): string {
  if (!req.ownerId) throw new UnauthorizedError();
  return req.ownerId;
}

/**
 * Decides whether a request may use a route, and for which owner. Returns
 * the owner id, or null to reject with 401.
 */
export type Authenticator = (req: FastifyRequest) => string | null | Promise<string | null>;

/** One authenticator per non-public access mode. */
export type Authenticators = Record<Exclude<RouteAccess, 'public'>, Authenticator>;

/**
 * Accepts exactly one key from the `x-knowledge-key` header (never a query
 * string, so it does not end up in access logs or browser history) and acts
 * for the single configured owner. Compared in constant time.
 */
export function keyAuthenticator(key: string, ownerId: string): Authenticator {
  return (req) => {
    const provided = req.headers[SERVICE_KEY_HEADER];
    return typeof provided === 'string' && keysMatch(provided, key) ? ownerId : null;
  };
}

/**
 * For MCP clients: the MCP key as `Authorization: Bearer <key>`. With no key
 * configured it rejects everything. A request
 * with any query string is rejected outright, so a key passed as `?key=...`
 * (URLs end up in histories and in other systems' access logs) never works,
 * even beside a valid header.
 */
export function bearerAuthenticator(key: string | undefined, ownerId: string): Authenticator {
  return (req) => {
    if (key === undefined || req.raw.url?.includes('?')) return null;
    const header = req.headers.authorization;
    if (typeof header !== 'string') return null;
    const token = /^Bearer (\S+)$/i.exec(header)?.[1];
    return token !== undefined && keysMatch(token, key) ? ownerId : null;
  };
}

export interface ServiceAuthOptions {
  /** Opens `service` routes only. */
  serviceKey: string;
  /** Opens `owner` routes only. Held by the backend's owner proxy. */
  ownerKey: string;
  /** Opens `mcp` routes only. Unset closes them. */
  mcpKey?: string;
  /** The single owner (`OWNER_AUTH_ID`) every authenticated request acts for. */
  ownerId: string;
  /** Overrides per access mode, e.g. a different `owner` check for another caller. */
  authenticators?: Partial<Authenticators>;
}

/**
 * Every route requires credentials unless it opts out with `PUBLIC_ROUTE`,
 * mirroring the backend's private-by-default rule. Which credentials depends
 * on the route's access mode.
 */
const serviceAuth: FastifyPluginAsync<ServiceAuthOptions> = async (app, options) => {
  const authenticators: Authenticators = {
    service: keyAuthenticator(options.serviceKey, options.ownerId),
    // The backend checks the owner's JWT, then forwards with this key.
    owner: keyAuthenticator(options.ownerKey, options.ownerId),
    mcp: bearerAuthenticator(options.mcpKey, options.ownerId),
  };
  // An `undefined` entry must not erase a default and so disable a mode.
  for (const [mode, override] of Object.entries(options.authenticators ?? {})) {
    if (override !== undefined) authenticators[mode as keyof Authenticators] = override;
  }

  app.decorateRequest('ownerId', null);

  app.addHook('onRequest', async (req, reply) => {
    // `config` is absent for requests that matched no route (the 404
    // handler); those fail closed like any other non-public route.
    const access: RouteAccess = req.routeOptions.config?.access ?? 'service';
    if (access === 'public') return;

    if (access === 'mcp' && req.raw.url?.includes('?')) {
      return reply.code(401).send({
        error: 'Query strings are not allowed on /mcp. Send the key in the Authorization header.',
      });
    }

    const ownerId = await authenticators[access](req);
    // The owner id becomes a storage-key segment, whatever produced it.
    if (!ownerId || !isSafeKeySegment(ownerId)) {
      return reply.code(401).send({ error: 'Unauthorized' });
    }
    req.ownerId = ownerId;
  });
};

export default fp(serviceAuth, { name: 'service-auth' });
