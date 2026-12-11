import { describe, expect, it } from 'vitest';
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
    const edited = { ...values, geoId: '', filters: { datePosted: 'month' as const } };
    expect(changedProfileFields(SAVED, edited)).toEqual({ location: null, datePosted: 'month' });
    const reverted = { ...edited, geoId: '105149290', filters: { datePosted: 'week' as const } };
    expect(changedProfileFields(SAVED, reverted)).toEqual({});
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
    const values = formFromProfile(older as SearchProfile);
    expect(values.filters.datePosted).toBe('24h');
    expect(changedProfileFields(older as SearchProfile, values)).toEqual({});
  });

  it('patches only datePosted when it alone changes on a profile with stored filters', () => {
    const saved = {
      ...SAVED,
      experienceLevels: ['4'],
      jobTypes: ['F'],
      workplaceTypes: ['2'],
      verifiedOnly: true,
    } as SearchProfile;
    const values = formFromProfile(saved);
    values.filters = { ...values.filters, datePosted: 'month' };
    expect(changedProfileFields(saved, values)).toEqual({ datePosted: 'month' });
  });

  it('never sends the filters LinkedIn ignores (#340)', () => {
    const saved = {
      ...SAVED,
      experienceLevels: ['4'],
      jobTypes: ['F'],
      workplaceTypes: ['2'],
      verifiedOnly: true,
    } as SearchProfile;
    const values = { ...formFromProfile(saved), name: 'Renamed' };
    expect(changedProfileFields(saved, values)).toEqual({ name: 'Renamed' });
    expect(Object.keys(toProfilePayload(values)).sort()).toEqual([
      'additionalContext',
      'datePosted',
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
    });
  });
});
