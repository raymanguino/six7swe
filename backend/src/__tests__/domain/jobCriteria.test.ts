import {
  matchesJobCriteria,
  parseEmploymentType,
  parseJobCriteria,
  parseSeniorityLevel,
  unreadJobCriteria,
} from '../../domain/jobHunt/jobCriteria';

describe('parseSeniorityLevel', () => {
  it.each([
    ['Internship', '1'],
    ['Entry level', '2'],
    ['Associate', '3'],
    ['Mid-Senior level', '4'],
    ['Director', '5'],
    ['Executive', '6'],
  ])('maps %s to f_E %s', (label, value) => {
    expect(parseSeniorityLevel(label)).toBe(value);
  });

  it('ignores case and the whitespace the page wraps labels in', () => {
    expect(parseSeniorityLevel('\n          mid-senior   LEVEL\n        ')).toBe('4');
  });

  it.each([['Not Applicable'], [''], ['Senior'], ['constructor'], [undefined]])(
    'treats %p as unknown',
    (label) => {
      expect(parseSeniorityLevel(label)).toBeNull();
    },
  );
});

describe('parseEmploymentType', () => {
  it.each([
    ['Full-time', 'F'],
    ['Part-time', 'P'],
    ['Contract', 'C'],
    ['Temporary', 'T'],
    ['Internship', 'I'],
    ['Volunteer', 'V'],
    ['Other', 'O'],
  ])('maps %s to f_JT %s', (label, value) => {
    expect(parseEmploymentType(label)).toBe(value);
  });

  it('treats an unknown label as unknown', () => {
    expect(parseEmploymentType('Freelance')).toBeNull();
    expect(parseEmploymentType(undefined)).toBeNull();
  });
});

describe('parseJobCriteria', () => {
  it('reads both values from a job page criteria list', () => {
    expect(
      parseJobCriteria([
        { header: '\n Seniority level \n', value: '\n Entry level \n' },
        { header: 'Employment type', value: 'Contract' },
        { header: 'Job function', value: 'Engineering' },
        { header: 'Industries', value: 'Software Development' },
      ]),
    ).toEqual({ seniorityLevel: '2', employmentType: 'C' });
  });

  it('leaves a missing or "Not Applicable" value unknown', () => {
    expect(parseJobCriteria([{ header: 'Seniority level', value: 'Not Applicable' }])).toEqual({
      seniorityLevel: null,
      employmentType: null,
    });
    expect(parseJobCriteria([])).toEqual({ seniorityLevel: null, employmentType: null });
  });

  it('does not read the internship level from the employment type row', () => {
    expect(parseJobCriteria([{ header: 'Employment type', value: 'Internship' }])).toEqual({
      seniorityLevel: null,
      employmentType: 'I',
    });
  });
});

describe('matchesJobCriteria', () => {
  const filter = { experienceLevels: ['3', '4'] as const, jobTypes: ['F'] as const };

  it('keeps a job whose values are both chosen', () => {
    expect(matchesJobCriteria({ seniorityLevel: '4', employmentType: 'F' }, filter)).toBe(true);
  });

  it('drops a job whose known level is not chosen', () => {
    expect(matchesJobCriteria({ seniorityLevel: '2', employmentType: 'F' }, filter)).toBe(false);
  });

  it('drops a job whose known employment type is not chosen', () => {
    expect(matchesJobCriteria({ seniorityLevel: '4', employmentType: 'C' }, filter)).toBe(false);
  });

  it('keeps a job whose values are unknown', () => {
    expect(matchesJobCriteria({ seniorityLevel: null, employmentType: null }, filter)).toBe(true);
    expect(matchesJobCriteria({ seniorityLevel: null, employmentType: 'F' }, filter)).toBe(true);
    expect(matchesJobCriteria({ seniorityLevel: '3', employmentType: null }, filter)).toBe(true);
  });

  it('keeps every job when nothing is chosen', () => {
    const any = { experienceLevels: [], jobTypes: [] };
    expect(matchesJobCriteria({ seniorityLevel: '6', employmentType: 'V' }, any)).toBe(true);
  });
});

describe('unreadJobCriteria', () => {
  it('reports a page with no criteria list', () => {
    expect(unreadJobCriteria([])).toEqual(['no criteria list']);
  });

  it('reports a value it does not know, but not "Not Applicable"', () => {
    expect(
      unreadJobCriteria([
        { header: 'Seniority level', value: 'Not Applicable' },
        { header: 'Employment type', value: ' Seasonal ' },
      ]),
    ).toEqual(['employment type: seasonal']);
  });

  it('reports nothing when every value was read', () => {
    expect(unreadJobCriteria([{ header: 'Seniority level', value: 'Director' }])).toEqual([]);
  });
});
