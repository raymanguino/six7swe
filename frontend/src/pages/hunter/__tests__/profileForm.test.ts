import { describe, expect, it } from 'vitest';
import { ApiError } from '../../../utils/api';
import {
  geoLocationErrorMessage,
  geoNameLookup,
  locationLabel,
  matchingLocations,
} from '../geoLocations';
import {
  changedProfileFields,
  emptyProfileForm,
  formFromProfile,
  toProfilePayload,
} from '../profileForm';
import type { SearchProfile } from '../types';

const SAVED: SearchProfile = {
  id: 7,
  userId: 1,
  name: 'Senior Backend',
  keywords: ['Go', 'Kubernetes'],
  location: '105149290',
  additionalContext: null,
  datePosted: 'week',
  experienceLevels: ['4', '5'],
  jobTypes: ['F'],
};

describe('changedProfileFields', () => {
  it('finds no change in the saved values', () => {
    expect(changedProfileFields(SAVED, formFromProfile(SAVED))).toEqual({});
  });

  it('ignores whitespace the save would trim', () => {
    const values = {
      ...formFromProfile(SAVED),
      name: ' Senior Backend ',
      keywords: 'Go ,Kubernetes',
    };
    expect(changedProfileFields(SAVED, values)).toEqual({});
  });

  it('returns only the changed field', () => {
    const values = formFromProfile(SAVED);
    values.filters = { ...values.filters, datePosted: 'month' };
    expect(changedProfileFields(SAVED, { ...values, name: 'Staff Backend' })).toEqual({
      name: 'Staff Backend',
      datePosted: 'month',
    });
  });

  it('finds no change once an edited field is changed back', () => {
    const values = formFromProfile(SAVED);
    const edited = { ...values, geoId: '', filters: { ...values.filters, jobTypes: [] } };
    expect(changedProfileFields(SAVED, edited)).toEqual({ location: null, jobTypes: [] });
    const reverted = {
      ...edited,
      geoId: '105149290',
      filters: { ...edited.filters, jobTypes: ['F' as const] },
    };
    expect(changedProfileFields(SAVED, reverted)).toEqual({});
  });

  it('does not treat filter values in another order as a change', () => {
    const values = formFromProfile(SAVED);
    values.filters = { ...values.filters, experienceLevels: ['5', '4'] };
    expect(changedProfileFields(SAVED, values)).toEqual({});
  });

  it('sends a changed experience level or employment type (#350)', () => {
    const values = formFromProfile(SAVED);
    values.filters = { ...values.filters, experienceLevels: ['3', '4'], jobTypes: ['F', 'O'] };
    expect(changedProfileFields(SAVED, values)).toEqual({
      experienceLevels: ['3', '4'],
      jobTypes: ['F', 'O'],
    });
  });

  it('treats keywords in another order as a change', () => {
    const values = { ...formFromProfile(SAVED), keywords: 'Kubernetes, Go' };
    expect(changedProfileFields(SAVED, values)).toEqual({ keywords: ['Kubernetes', 'Go'] });
  });

  it('sends a cleared additional context as null', () => {
    const withContext: SearchProfile = { ...SAVED, additionalContext: 'Prefers startups' };
    const values = { ...formFromProfile(withContext), additionalContext: '  ' };
    expect(changedProfileFields(withContext, values)).toEqual({ additionalContext: null });
  });

  it('compares a filter an older response lacks as its default', () => {
    const older = { ...SAVED } as Partial<SearchProfile>;
    delete older.datePosted;
    delete older.jobTypes;
    const values = formFromProfile(older as SearchProfile);
    expect(values.filters.datePosted).toBe('24h');
    expect(values.filters.jobTypes).toEqual([]);
    expect(changedProfileFields(older as SearchProfile, values)).toEqual({});
  });

  it('patches only datePosted when it alone changes on a profile with stored filters', () => {
    const saved = { ...SAVED, workplaceTypes: ['2'], verifiedOnly: true } as SearchProfile;
    const values = formFromProfile(saved);
    values.filters = { ...values.filters, datePosted: 'month' };
    expect(changedProfileFields(saved, values)).toEqual({ datePosted: 'month' });
  });

  it('never sends workplace type or verified, which nothing applies (#340)', () => {
    const saved = { ...SAVED, workplaceTypes: ['2'], verifiedOnly: true } as SearchProfile;
    const values = { ...formFromProfile(saved), name: 'Renamed' };
    expect(changedProfileFields(saved, values)).toEqual({ name: 'Renamed' });
    expect(Object.keys(toProfilePayload(values)).sort()).toEqual([
      'additionalContext',
      'datePosted',
      'experienceLevels',
      'jobTypes',
      'keywords',
      'location',
      'name',
    ]);
  });
});

describe('toProfilePayload', () => {
  it('starts a new profile with the default filters', () => {
    expect(toProfilePayload({ ...emptyProfileForm(), name: 'New' })).toEqual({
      name: 'New',
      keywords: [],
      location: null,
      additionalContext: null,
      datePosted: '24h',
      experienceLevels: ['4'],
      jobTypes: [],
    });
  });
});

describe('named geo locations', () => {
  const locations = [
    { id: 1, geoId: '105149290', name: 'Lisbon' },
    { id: 2, geoId: '101174742', name: 'Canada' },
  ];
  const names = geoNameLookup(locations);

  it('shows the name when the geoId has one and geo <id> otherwise', () => {
    expect(locationLabel('105149290', names)).toBe('Lisbon');
    expect(locationLabel('999', names)).toBe('geo 999');
  });

  it('still submits the numeric geoId as the location after picking a name', () => {
    const picked = locations.find((l) => l.name === 'Lisbon');
    const values = { ...emptyProfileForm(), name: 'x', geoId: picked?.geoId ?? '' };
    expect(toProfilePayload(values).location).toBe('105149290');
  });

  it('suggests by name or id prefix, and everything when blank', () => {
    expect(matchingLocations(locations, 'can').map((l) => l.name)).toEqual(['Canada']);
    expect(matchingLocations(locations, '1051').map((l) => l.name)).toEqual(['Lisbon']);
    expect(matchingLocations(locations, ' ')).toHaveLength(2);
  });

  it('explains a 409 by the field that conflicted', () => {
    const conflict = (field: string) => new ApiError('dup', 409, { error: 'dup', field });
    expect(geoLocationErrorMessage(conflict('geoId'))).toMatch(/geo id/);
    expect(geoLocationErrorMessage(conflict('name'))).toMatch(/name/);
    expect(geoLocationErrorMessage(new Error('boom'))).toBe('boom');
  });
});
