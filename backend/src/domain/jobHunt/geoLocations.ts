/** Which of a user's unique geo location values a write repeated (#361). */
export type GeoLocationConflictField = 'geoId' | 'name';

/**
 * The user already has a geo location with this geoId or this name. Each
 * user's geoIds and names are unique; the database enforces it, and this
 * error carries that up to the route layer, which answers 409.
 */
export class GeoLocationConflictError extends Error {
  readonly field: GeoLocationConflictField;

  constructor(field: GeoLocationConflictField) {
    super(
      field === 'geoId'
        ? 'A name for this geo id already exists'
        : 'A geo location with this name already exists',
    );
    this.name = 'GeoLocationConflictError';
    this.field = field;
  }
}
