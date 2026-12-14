import { FastifyRequest, FastifyReply } from 'fastify';
import { requestContext } from '@fastify/request-context';
import { z } from 'zod';
import { UnauthenticatedUser } from '../../constants';
import {
  EXPERIENCE_LEVEL_VALUES,
  JOB_TYPE_VALUES,
  LINKEDIN_GEO_ID_PATTERN,
  PROFILE_DATE_POSTED_VALUES,
  WORKPLACE_TYPE_VALUES,
} from '../../domain/jobHunt';
import { resolveSearchWindow } from '../../services/jobHunt/searchWindow';

/**
 * The LinkedIn region id used to search for postings.
 *
 * It has to be a numeric region id, not a city name: a city name produces a
 * search that silently returns nothing. Validating it here means the profile
 * is rejected at save time rather than failing later during a refresh.
 */
const locationSchema = z
  .string()
  .trim()
  .max(255)
  .regex(LINKEDIN_GEO_ID_PATTERN, 'LinkedIn geo id must be a numeric region id')
  .nullable();

/**
 * A set of LinkedIn filter values: only the values LinkedIn accepts for that
 * filter, each once. An empty set leaves the filter out of the search.
 */
function filterValuesSchema<const T extends readonly [string, ...string[]]>(values: T) {
  return z
    .array(z.enum(values))
    .max(values.length)
    .transform((chosen) => [...new Set(chosen)]);
}

/**
 * The LinkedIn search filters (`domain/jobHunt/searchFilters.ts`). Each is
 * optional: one left out on create keeps its column default (today's search),
 * and one left out on update is unchanged.
 *
 * None of them reaches LinkedIn: its logged-out search ignores them (#340).
 * `experienceLevels` and `jobTypes` filter the scraped jobs before scoring
 * (#350); `workplaceTypes` and `verifiedOnly` are accepted and stored but not
 * applied, and the UI no longer sends them. The date range is not a profile
 * field: each refresh request chooses it (#368). `datePosted` is still
 * accepted and stored until the column is dropped (#369), but nothing reads it.
 */
const searchFiltersSchema = z.object({
  datePosted: z.enum(PROFILE_DATE_POSTED_VALUES).optional(),
  experienceLevels: filterValuesSchema(EXPERIENCE_LEVEL_VALUES).optional(),
  jobTypes: filterValuesSchema(JOB_TYPE_VALUES).optional(),
  workplaceTypes: filterValuesSchema(WORKPLACE_TYPE_VALUES).optional(),
  verifiedOnly: z.boolean().optional(),
});

/**
 * Every profile field, with no defaults: Zod 4 applies a default even inside
 * `.partial()`, so an update built from a schema with defaults would reset
 * every field the PATCH left out.
 */
const profileFieldsSchema = z
  .object({
    name: z.string().min(1).max(255),
    keywords: z.array(z.string().trim().min(1).max(100)).max(50),
    location: locationSchema,
    additionalContext: z.string().max(10_000).nullable(),
  })
  .extend(searchFiltersSchema.shape);

const createProfileSchema = profileFieldsSchema.extend({
  keywords: profileFieldsSchema.shape.keywords.default([]),
  location: locationSchema.default(null),
  additionalContext: profileFieldsSchema.shape.additionalContext.default(null),
});

/** A field left out of an update is unchanged. */
const updateProfileSchema = profileFieldsSchema.partial();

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

export async function getAllProfiles(request: FastifyRequest, reply: FastifyReply) {
  try {
    const profiles = await request.server.profileService.getProfilesForUser(currentUserId(request));
    return reply.code(200).send({ profiles });
  } catch (error) {
    request.log.error({ err: error }, 'Error fetching profiles');
    return reply.code(500).send({ error: 'Failed to fetch profiles' });
  }
}

export async function getProfileById(request: FastifyRequest, reply: FastifyReply) {
  try {
    const { profileId } = request.params as { profileId: string };
    const profileIdNum = parseInt(profileId, 10);

    if (Number.isNaN(profileIdNum)) {
      return reply.code(400).send({ error: 'Invalid profile ID' });
    }

    const profile = await request.server.profileService.getProfileForUser(
      profileIdNum,
      currentUserId(request),
    );
    if (!profile) {
      return reply.code(404).send({ error: 'Profile not found' });
    }

    // What an `auto` refresh started now would search, for the page's date
    // picker. It is a hint; a failed lookup must not hide the profile.
    const searchWindow = await resolveSearchWindow(
      'auto',
      profile.id,
      request.server.refreshStatusService,
    ).catch((error: unknown) => {
      request.log.error({ err: error, profileId: profile.id }, 'Error reading the search window');
      return null;
    });
    return reply.code(200).send({ profile, searchWindow });
  } catch (error) {
    request.log.error({ err: error }, 'Error fetching profile');
    return reply.code(500).send({ error: 'Failed to fetch profile' });
  }
}

export async function createProfileHandler(request: FastifyRequest, reply: FastifyReply) {
  try {
    const parsed = createProfileSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Invalid profile payload',
        details: parsed.error.flatten().fieldErrors,
      });
    }

    const profile = await request.server.profileService.createProfile({
      userId: currentUserId(request),
      ...parsed.data,
    });

    return reply.code(201).send({ profile });
  } catch (error) {
    request.log.error({ err: error }, 'Error creating profile');
    return reply.code(500).send({ error: 'Failed to create profile' });
  }
}

export async function updateProfileHandler(request: FastifyRequest, reply: FastifyReply) {
  try {
    const { profileId } = request.params as { profileId: string };
    const profileIdNum = parseInt(profileId, 10);

    if (Number.isNaN(profileIdNum)) {
      return reply.code(400).send({ error: 'Invalid profile ID' });
    }

    const parsed = updateProfileSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Invalid profile payload',
        details: parsed.error.flatten().fieldErrors,
      });
    }

    const profile = await request.server.profileService.updateProfile(
      profileIdNum,
      currentUserId(request),
      parsed.data,
    );
    if (!profile) {
      return reply.code(404).send({ error: 'Profile not found' });
    }

    return reply.code(200).send({ profile });
  } catch (error) {
    request.log.error({ err: error }, 'Error updating profile');
    return reply.code(500).send({ error: 'Failed to update profile' });
  }
}

export async function deleteProfileHandler(request: FastifyRequest, reply: FastifyReply) {
  try {
    const { profileId } = request.params as { profileId: string };
    const profileIdNum = parseInt(profileId, 10);

    if (Number.isNaN(profileIdNum)) {
      return reply.code(400).send({ error: 'Invalid profile ID' });
    }

    const deleted = await request.server.profileService.deleteProfile(
      profileIdNum,
      currentUserId(request),
    );
    if (!deleted) {
      return reply.code(404).send({ error: 'Profile not found' });
    }

    return reply.code(204).send();
  } catch (error) {
    request.log.error({ err: error }, 'Error deleting profile');
    return reply.code(500).send({ error: 'Failed to delete profile' });
  }
}
