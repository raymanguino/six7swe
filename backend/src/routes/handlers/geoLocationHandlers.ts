import { FastifyRequest, FastifyReply } from 'fastify';
import { requestContext } from '@fastify/request-context';
import { z } from 'zod';
import { UnauthenticatedUser } from '../../constants';
import { GeoLocationConflictError, LINKEDIN_GEO_ID_PATTERN } from '../../domain/jobHunt';

/**
 * A user's names for LinkedIn geoIds (#361). Display only: a profile's
 * `location` stays the numeric geoId, so nothing here changes a search.
 */

/** The same rule a profile's `location` is held to (`profileHandlers.ts`). */
const geoIdSchema = z
  .string()
  .trim()
  .max(255)
  .regex(LINKEDIN_GEO_ID_PATTERN, 'LinkedIn geo id must be a numeric region id');

const nameSchema = z.string().trim().min(1).max(255);

const createGeoLocationSchema = z.object({ geoId: geoIdSchema, name: nameSchema });

/** A field left out of an update is unchanged; an empty update changes nothing. */
const updateGeoLocationSchema = createGeoLocationSchema
  .partial()
  .refine((input) => input.geoId !== undefined || input.name !== undefined, {
    message: 'Send geoId, name or both',
  });

/** The authenticated user's local id. Routes here are private, so it is set. */
function currentUserId(_request: FastifyRequest): number {
  const user = requestContext.get('user');
  if (!user || user === UnauthenticatedUser) {
    throw new Error('Unauthenticated');
  }
  const id = Number(user.id);
  if (Number.isNaN(id)) {
    throw new Error('Unauthenticated');
  }
  return id;
}

/** The `:id` route parameter as a positive integer; null when it is not one. */
function geoLocationId(request: FastifyRequest): number | null {
  const { id } = request.params as { id: string };
  if (!/^\d+$/.test(id)) return null;
  const parsed = Number(id);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function invalidPayload(reply: FastifyReply, error: z.ZodError) {
  const { fieldErrors, formErrors } = error.flatten();
  return reply.code(400).send({
    error: 'Invalid geo location payload',
    details: formErrors.length > 0 ? { ...fieldErrors, _: formErrors } : fieldErrors,
  });
}

function conflict(reply: FastifyReply, error: GeoLocationConflictError) {
  return reply.code(409).send({ error: error.message, field: error.field });
}

export async function getGeoLocations(request: FastifyRequest, reply: FastifyReply) {
  try {
    const geoLocations = await request.server.geoLocationService.getGeoLocationsForUser(
      currentUserId(request),
    );
    return reply.code(200).send({ geoLocations });
  } catch (error) {
    request.log.error({ err: error }, 'Error fetching geo locations');
    return reply.code(500).send({ error: 'Failed to fetch geo locations' });
  }
}

export async function createGeoLocationHandler(request: FastifyRequest, reply: FastifyReply) {
  try {
    const parsed = createGeoLocationSchema.safeParse(request.body);
    if (!parsed.success) {
      return invalidPayload(reply, parsed.error);
    }

    const geoLocation = await request.server.geoLocationService.createGeoLocation({
      userId: currentUserId(request),
      ...parsed.data,
    });
    return reply.code(201).send({ geoLocation });
  } catch (error) {
    if (error instanceof GeoLocationConflictError) {
      return conflict(reply, error);
    }
    request.log.error({ err: error }, 'Error creating geo location');
    return reply.code(500).send({ error: 'Failed to create geo location' });
  }
}

export async function updateGeoLocationHandler(request: FastifyRequest, reply: FastifyReply) {
  try {
    const id = geoLocationId(request);
    if (id === null) {
      return reply.code(400).send({ error: 'Invalid geo location ID' });
    }

    const parsed = updateGeoLocationSchema.safeParse(request.body);
    if (!parsed.success) {
      return invalidPayload(reply, parsed.error);
    }

    const geoLocation = await request.server.geoLocationService.updateGeoLocation(
      id,
      currentUserId(request),
      parsed.data,
    );
    if (!geoLocation) {
      return reply.code(404).send({ error: 'Geo location not found' });
    }
    return reply.code(200).send({ geoLocation });
  } catch (error) {
    if (error instanceof GeoLocationConflictError) {
      return conflict(reply, error);
    }
    request.log.error({ err: error }, 'Error updating geo location');
    return reply.code(500).send({ error: 'Failed to update geo location' });
  }
}

export async function deleteGeoLocationHandler(request: FastifyRequest, reply: FastifyReply) {
  try {
    const id = geoLocationId(request);
    if (id === null) {
      return reply.code(400).send({ error: 'Invalid geo location ID' });
    }

    const deleted = await request.server.geoLocationService.deleteGeoLocation(
      id,
      currentUserId(request),
    );
    if (!deleted) {
      return reply.code(404).send({ error: 'Geo location not found' });
    }
    return reply.code(204).send();
  } catch (error) {
    request.log.error({ err: error }, 'Error deleting geo location');
    return reply.code(500).send({ error: 'Failed to delete geo location' });
  }
}
