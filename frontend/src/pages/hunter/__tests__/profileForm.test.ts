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
  experienceLevels: ['4', '5'],
  jobTypes: ['F'],
  workplaceTypes: ['2', '3'],
  verifiedOnly: false,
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
    values.filters = { ...values.filters, verifiedOnly: true };
    expect(changedProfileFields(SAVED, { ...values, name: 'Staff Backend' })).toEqual({
      name: 'Staff Backend',
      verifiedOnly: true,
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
    values.filters = {
      ...values.filters,
      experienceLevels: ['5', '4'],
      workplaceTypes: ['3', '2'],
    };
    expect(changedProfileFields(SAVED, values)).toEqual({});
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
    delete older.verifiedOnly;
    delete older.jobTypes;
    const values = formFromProfile(older as SearchProfile);
    expect(values.filters.verifiedOnly).toBe(false);
    expect(values.filters.jobTypes).toEqual([]);
    expect(changedProfileFields(older as SearchProfile, values)).toEqual({});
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
      workplaceTypes: ['1', '2', '3'],
      verifiedOnly: false,
    });
  });
});
