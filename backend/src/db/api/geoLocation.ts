import { and, asc, eq } from 'drizzle-orm';
import { db } from '../index';
import { geoLocations, type GeoLocation } from '../schema/jobHunt';
import { isUniqueViolation } from '../uniqueViolation';
import { GeoLocationConflictError, type GeoLocationConflictField } from '../../domain/jobHunt';

/**
 * A user's names for LinkedIn geoIds (#361). Every query is scoped to the user
 * who owns the row, so one user can never read, rename or delete another's.
 */

export interface CreateGeoLocationInput {
  userId: number;
  geoId: string;
  name: string;
}

export interface UpdateGeoLocationInput {
  geoId?: string;
  name?: string;
}

/** The constraint each unique field is checked by (`schema/jobHunt.ts`). */
const CONSTRAINT_FIELDS: ReadonlyMap<string, GeoLocationConflictField> = new Map([
  ['geo_locations_user_geo_id_unique', 'geoId'],
  ['geo_locations_user_name_unique', 'name'],
]);

/** Bound on the `.cause` walk, as in `isUniqueViolation`. */
const MAX_CAUSE_DEPTH = 10;

/**
 * The field a unique violation repeated, read from the constraint name the
 * driver reports somewhere in the `.cause` chain; null when it is not one of
 * this table's constraints.
 */
function conflictField(error: unknown): GeoLocationConflictField | null {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (typeof current !== 'object' || current === null) return null;
    const constraint = (current as { constraint_name?: unknown }).constraint_name;
    const field = typeof constraint === 'string' ? CONSTRAINT_FIELDS.get(constraint) : undefined;
    if (field) return field;
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

/** Rethrows a unique violation on this table as {@link GeoLocationConflictError}. */
function rethrowConflict(error: unknown): never {
  if (isUniqueViolation(error)) {
    const field = conflictField(error);
    if (field) throw new GeoLocationConflictError(field);
  }
  throw error;
}

/** The user's mappings, sorted by name. */
export async function getGeoLocationsForUser(userId: number): Promise<GeoLocation[]> {
  return await db
    .select()
    .from(geoLocations)
    .where(eq(geoLocations.userId, userId))
    .orderBy(asc(geoLocations.name), asc(geoLocations.id));
}

/** Throws {@link GeoLocationConflictError} when the user already has the geoId or name. */
export async function createGeoLocation(input: CreateGeoLocationInput): Promise<GeoLocation> {
  let row: GeoLocation | undefined;
  try {
    [row] = await db
      .insert(geoLocations)
      .values({ userId: input.userId, geoId: input.geoId, name: input.name })
      .returning();
  } catch (error) {
    rethrowConflict(error);
  }
  if (!row) {
    throw new Error('Failed to create geo location');
  }
  return row;
}

/**
 * Changes the fields `input` sets on a mapping the user owns; null when the
 * user has no mapping with this id. Throws {@link GeoLocationConflictError}
 * when the change repeats another of the user's geoIds or names.
 */
export async function updateGeoLocation(
  id: number,
  userId: number,
  input: UpdateGeoLocationInput,
): Promise<GeoLocation | null> {
  const updates: Partial<typeof geoLocations.$inferInsert> = { updatedAt: new Date() };
  if (input.geoId !== undefined) updates.geoId = input.geoId;
  if (input.name !== undefined) updates.name = input.name;

  try {
    const [row] = await db
      .update(geoLocations)
      .set(updates)
      .where(and(eq(geoLocations.id, id), eq(geoLocations.userId, userId)))
      .returning();
    return row ?? null;
  } catch (error) {
    rethrowConflict(error);
  }
}

/** Deletes a mapping the user owns; false when the user has none with this id. */
export async function deleteGeoLocation(id: number, userId: number): Promise<boolean> {
  const rows = await db
    .delete(geoLocations)
    .where(and(eq(geoLocations.id, id), eq(geoLocations.userId, userId)))
    .returning({ id: geoLocations.id });
  return rows.length > 0;
}
