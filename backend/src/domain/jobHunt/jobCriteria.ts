/**
 * A posting's seniority level and employment type, and the profile filter on them.
 *
 * Pure domain logic. LinkedIn's logged-out search ignores its experience level
 * and employment type parameters (#340), but each logged-out job page lists
 * both in its criteria list. The scraper reads them there (#350), and a
 * refresh drops a job before scoring when its known value is not one the
 * profile chose. A value the page does not show, or shows as
 * "Not Applicable", is unknown, and an unknown value never drops a job.
 */

import type { ExperienceLevel, JobType } from './searchFilters';

/** One row of a job page's criteria list: its header and its value, as displayed. */
export interface JobCriterion {
  header: string;
  value: string;
}

/** What a job page says about the posting; null when it does not say. */
export interface JobCriteria {
  seniorityLevel: ExperienceLevel | null;
  employmentType: JobType | null;
}

/** Seniority labels, lower-cased, to the `f_E` values the profile stores. */
const SENIORITY_LEVELS: Readonly<Record<string, ExperienceLevel>> = {
  internship: '1',
  'entry level': '2',
  associate: '3',
  'mid-senior level': '4',
  director: '5',
  executive: '6',
};

/** Employment type labels, lower-cased, to the `f_JT` values the profile stores. */
const EMPLOYMENT_TYPES: Readonly<Record<string, JobType>> = {
  'full-time': 'F',
  'part-time': 'P',
  contract: 'C',
  temporary: 'T',
  internship: 'I',
  volunteer: 'V',
  other: 'O',
};

const normalize = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase();

function lookup<T>(table: Readonly<Record<string, T>>, label: string | undefined): T | null {
  if (label === undefined) return null;
  const key = normalize(label);
  return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : null;
}

/** The `f_E` value for a seniority label; null for "Not Applicable" or anything unknown. */
export function parseSeniorityLevel(label: string | undefined): ExperienceLevel | null {
  return lookup(SENIORITY_LEVELS, label);
}

/** The `f_JT` value for an employment type label; null for anything unknown. */
export function parseEmploymentType(label: string | undefined): JobType | null {
  return lookup(EMPLOYMENT_TYPES, label);
}

const valueOf = (criteria: readonly JobCriterion[], header: string) =>
  criteria.find((criterion) => normalize(criterion.header) === header)?.value;

/** Reads the seniority level and employment type from a job page's criteria list. */
export function parseJobCriteria(criteria: readonly JobCriterion[]): JobCriteria {
  return {
    seniorityLevel: parseSeniorityLevel(valueOf(criteria, 'seniority level')),
    employmentType: parseEmploymentType(valueOf(criteria, 'employment type')),
  };
}

/**
 * What the scraper could not read, so a changed page or label shows in the
 * logs: no criteria list at all, or a value that is neither known nor
 * "Not Applicable". Empty when everything shown was read.
 */
export function unreadJobCriteria(criteria: readonly JobCriterion[]): string[] {
  if (criteria.length === 0) return ['no criteria list'];
  const parsers = {
    'seniority level': parseSeniorityLevel,
    'employment type': parseEmploymentType,
  };
  return Object.entries(parsers).flatMap(([header, parse]) => {
    const value = valueOf(criteria, header);
    const unread =
      value !== undefined && parse(value) === null && normalize(value) !== 'not applicable';
    return unread ? [`${header}: ${normalize(value)}`] : [];
  });
}

/** The profile's chosen values; an empty list chooses every value. */
export interface JobCriteriaFilter {
  experienceLevels: readonly ExperienceLevel[];
  jobTypes: readonly JobType[];
}

function allows<T>(chosen: readonly T[], value: T | null): boolean {
  return chosen.length === 0 || value === null || chosen.includes(value);
}

/**
 * True when the profile's filters keep the job: each of its seniority level
 * and employment type is unknown, or among the profile's chosen values, or
 * the profile chose none.
 */
export function matchesJobCriteria(
  job: { seniorityLevel: ExperienceLevel | null; employmentType: JobType | null },
  filter: JobCriteriaFilter,
): boolean {
  return (
    allows(filter.experienceLevels, job.seniorityLevel) &&
    allows(filter.jobTypes, job.employmentType)
  );
}
