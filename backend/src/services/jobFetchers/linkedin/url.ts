import {
  DEFAULT_LINKEDIN_SEARCH_FILTERS,
  type LinkedInSearchFilters,
} from '../../../domain/jobHunt/searchFilters';

const LINKEDIN_BASE_URL = 'https://www.linkedin.com';

/** Distinct values in ascending order, joined with commas; '' when there are none. */
function joinValues(values: readonly string[]): string {
  return [...new Set(values)].sort().join(',');
}

/**
 * LinkedIn job search URL, built from a profile's filters.
 *
 * Example URL: https://www.linkedin.com/jobs/search/?f_E=4&f_TPR=r86400&f_WT=1%2C2%2C3&geoId=105149290&keywords=%22Software+Engineer%22&sortBy=DD&position=1&pageNum=0&refresh=true
 * - f_E: Experience level (1 internship, 2 entry, 3 associate, 4 mid-senior, 5 director,
 *   6 executive). Left out when no level is chosen.
 * - f_JT: Employment type (F full-time, P part-time, C contract, T temporary, I internship,
 *   V volunteer). Sent only when a type is chosen.
 * - f_TPR=r<seconds>: Time posted (r86400 = past 24 hours). Any number of seconds works.
 * - f_WT: Workplace type (1 on-site, 2 remote, 3 hybrid). Left out when no type is chosen.
 * - f_VJ=true: Verified jobs only. Sent only when the profile asks for it.
 * - geoId=105149290: Location (105149290 = Ontario, Canada)
 * - keywords: Job title keywords, each in double quotes, joined with commas
 * - sortBy=DD: Sort by date posted (DD = Date Descending)
 * - position=1&pageNum=0: Pagination (position and pageNum)
 */
export function buildLinkedInJobListUrl(
  keywords: Array<string> = [],
  geoId: string = '105149290', // Location (105149290 = Ontario, Canada)
  filters: LinkedInSearchFilters = DEFAULT_LINKEDIN_SEARCH_FILTERS,
  pageNum: number = 0,
): string {
  const baseUrl = `${LINKEDIN_BASE_URL}/jobs/search/`;
  const params = new URLSearchParams();

  const experience = joinValues(filters.experienceLevels);
  if (experience) params.set('f_E', experience);
  const jobTypes = joinValues(filters.jobTypes);
  if (jobTypes) params.set('f_JT', jobTypes);
  params.set('f_TPR', `r${Math.max(1, Math.round(filters.postedWithinSeconds))}`);
  const workplace = joinValues(filters.workplaceTypes);
  if (workplace) params.set('f_WT', workplace);
  if (filters.verifiedOnly) params.set('f_VJ', 'true');

  params.set('geoId', geoId);
  // Enclose keywords with "" and join them with "," e.g., ["Software Engineer", "Developer"] => "%22Software+Engineer%22,%22Developer%22"
  // A `"` inside a keyword would end its quotes early, so it is dropped.
  params.set('keywords', keywords.map((keyword) => `"${keyword.replace(/"/g, '')}"`).join(','));
  params.set('sortBy', 'DD'); // Sort by date posted (DD = Date Descending)
  params.set('position', '1');
  params.set('pageNum', pageNum.toString());
  params.set('refresh', 'true');

  return `${baseUrl}?${params.toString()}`;
}

export function sanitizeJobLink(link: string): string {
  const parts = /-(\d{10})\?/.exec(link)
  if (parts && parts.length > 0) {
    return `${LINKEDIN_BASE_URL}/jobs/view/${parts ? parts[1] : ''}/`;
  } else {
    // unable to find the job id so just trim the querystring params to keep the size of the link in check
    return link.split('?')[0];
  }
}
