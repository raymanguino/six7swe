import { describe, expect, it } from 'vitest';
import { ApiError } from '../../../utils/api';
import {
  enterSelection,
  geoLocationErrorMessage,
  geoNameLookup,
  locationLabel,
  matchingLocations,
  mergeById,
  nextActiveIndex,
} from '../geoLocations';
import { emptyProfileForm, toProfilePayload } from '../profileForm';

const locations = [
  { id: 2, geoId: '101174742', name: 'Canada' },
  { id: 1, geoId: '105149290', name: 'Lisbon' },
];
const names = geoNameLookup(locations);

describe('named geo locations', () => {
  it('shows the name when the geoId has one and geo <id> otherwise', () => {
    expect(locationLabel('105149290', names)).toBe('Lisbon');
    expect(locationLabel('999', names)).toBe('geo 999');
  });

  it('still submits the numeric geoId as the location after picking a name', () => {
    const values = { ...emptyProfileForm(), name: 'x', geoId: locations[1].geoId };
    expect(toProfilePayload(values).location).toBe('105149290');
  });

  it('suggests by name or id prefix, and everything when blank', () => {
    expect(matchingLocations(locations, 'can').map((l) => l.name)).toEqual(['Canada']);
    expect(matchingLocations(locations, '1051').map((l) => l.name)).toEqual(['Lisbon']);
    expect(matchingLocations(locations, ' ')).toHaveLength(2);
  });

  it('offers every name once the typed text is a saved id', () => {
    expect(matchingLocations(locations, '105149290')).toHaveLength(2);
  });

  it('merges a loaded list by id without dropping a name added meanwhile', () => {
    const added = { id: 3, geoId: '5', name: 'Added' };
    expect(mergeById([added], locations).map((l) => l.id)).toEqual([3, 2, 1]);
  });

  it('does not bring back a name deleted while the load was in flight', () => {
    const current = [locations[1]];
    expect(mergeById(current, locations, new Set([2])).map((l) => l.id)).toEqual([1]);
  });
});

describe('geoLocationErrorMessage', () => {
  const conflict = (body: unknown) => new ApiError('dup', 409, body);

  it('explains a 409 by the field that conflicted', () => {
    expect(geoLocationErrorMessage(conflict({ error: 'dup', field: 'geoId' }))).toMatch(/geo id/);
    expect(geoLocationErrorMessage(conflict({ error: 'dup', field: 'name' }))).toMatch(/name/);
  });

  it('falls back to the server message for a missing or unknown field', () => {
    expect(geoLocationErrorMessage(conflict({ error: 'dup' }))).toBe('dup');
    expect(geoLocationErrorMessage(conflict({ error: 'dup', field: 'other' }))).toBe('dup');
    expect(geoLocationErrorMessage(conflict(undefined))).toBe('dup');
    expect(geoLocationErrorMessage(new Error('boom'))).toBe('boom');
  });
});

describe('combobox keyboard logic', () => {
  it('moves the active option and wraps, starting at the ends from none', () => {
    expect(nextActiveIndex(-1, 'ArrowDown', 3)).toBe(0);
    expect(nextActiveIndex(-1, 'ArrowUp', 3)).toBe(2);
    expect(nextActiveIndex(2, 'ArrowDown', 3)).toBe(0);
    expect(nextActiveIndex(0, 'ArrowUp', 3)).toBe(2);
    expect(nextActiveIndex(0, 'ArrowDown', 0)).toBe(-1);
  });

  it('picks the active option, else the single match for non-numeric text', () => {
    expect(enterSelection(locations, 1, 'x')).toBe(locations[1]);
    expect(enterSelection([locations[1]], -1, 'Lis')).toBe(locations[1]);
    expect(enterSelection([locations[1]], -1, '1051')).toBeNull();
    expect(enterSelection(locations, -1, 'a')).toBeNull();
  });
});
