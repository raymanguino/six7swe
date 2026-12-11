import { experienceLevelLabel, jobTypeLabel } from './filterSummary';
import type { Job } from './types';

/**
 * The seniority level and employment type a posting lists, so a match that a
 * profile filter should have dropped can be told apart from a posting that
 * listed no value (kept on purpose). A null value shows nothing.
 */
export default function MatchCriteria({
  seniorityLevel,
  employmentType,
}: Pick<Job, 'seniorityLevel' | 'employmentType'>) {
  const labels = [experienceLevelLabel(seniorityLevel), jobTypeLabel(employmentType)].filter(
    (label): label is string => label !== null,
  );
  if (labels.length === 0) return null;
  return <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">{labels.join(' · ')}</p>;
}
