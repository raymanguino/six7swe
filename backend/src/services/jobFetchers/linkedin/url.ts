import {
  DEFAULT_LINKEDIN_SEARCH_FILTERS,
  type LinkedInSearchFilters,
} from '../../../domain/jobHunt/searchFilters';

const LINKEDIN_BASE_URL = 'https://www.linkedin.com';

/**
 * LinkedIn job search URL, built from a profile's filters.
 *
 * Example URL: https://www.linkedin.com/jobs/search/?f_TPR=r86400&geoId=105149290&keywords=%22Software+Engineer%22&sortBy=DD&position=1&refresh=true
 * - f_TPR=r<seconds>: Time posted (r86400 = past 24 hours). Any number of seconds works.
 *   The only profile filter sent: LinkedIn's logged-out search ignores f_E (experience
 *   level), f_JT (employment type), f_WT (workplace type) and f_VJ (verified), so they are
 *   not sent (#340). See docs/linkedin-logged-out-filters.md for how that was checked.
 * - geoId=105149290: Location (105149290 = Ontario, Canada)
 * - keywords: Job title keywords, each in double quotes, joined with commas
 * - sortBy=DD: Sort by date posted (DD = Date Descending)
 * - position=1: Position of the first result
 *
 * Logged-out search has no page numbers, so `pageNum` is not sent. Further results come
 * from `buildLinkedInSeeMoreUrl` (#351).
 */
export function buildLinkedInJobListUrl(
  keywords: Array<string> = [],
  geoId: string = '105149290', // Location (105149290 = Ontario, Canada)
  filters: LinkedInSearchFilters = DEFAULT_LINKEDIN_SEARCH_FILTERS,
): string {
  const baseUrl = `${LINKEDIN_BASE_URL}/jobs/search/`;
  const params = new URLSearchParams();

  params.set('f_TPR', `r${Math.max(1, Math.round(filters.postedWithinSeconds))}`);

  params.set('geoId', geoId);
  // Enclose keywords with "" and join them with "," e.g., ["Software Engineer", "Developer"] => "%22Software+Engineer%22,%22Developer%22"
  // A `"` inside a keyword would end its quotes early, so it is dropped.
  params.set('keywords', keywords.map((keyword) => `"${keyword.replace(/"/g, '')}"`).join(','));
  params.set('sortBy', 'DD'); // Sort by date posted (DD = Date Descending)
  params.set('position', '1');
  params.set('refresh', 'true');

  return `${baseUrl}?${params.toString()}`;
}

/**
 * The request behind "See more jobs": the same search as `buildLinkedInJobListUrl`
 * against the guest endpoint that returns the next batch of cards, `start` results in.
 */
export function buildLinkedInSeeMoreUrl(
  keywords: Array<string> = [],
  geoId: string = '105149290',
  filters: LinkedInSearchFilters = DEFAULT_LINKEDIN_SEARCH_FILTERS,
  start: number = 0,
): string {
  const search = new URL(buildLinkedInJobListUrl(keywords, geoId, filters));
  search.pathname = '/jobs-guest/jobs/api/seeMoreJobPostings/search';
  search.searchParams.set('start', Math.max(0, Math.floor(start)).toString());
  return search.toString();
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
