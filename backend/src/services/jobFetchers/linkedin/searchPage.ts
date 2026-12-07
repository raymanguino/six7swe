/**
 * Classifies the page LinkedIn served for a job search. Pure (no browser), so the
 * scraper's decision about "cards did not appear" can be tested against saved HTML.
 */

export type SearchPageSnapshot = {
  /** The URL the page ended on, after redirects. */
  url: string;
  title: string;
  html: string;
};

export type SearchPageKind =
  | { kind: 'cards' }
  | { kind: 'no-results' }
  | { kind: 'blocked'; reason: string }
  | { kind: 'unknown'; excerpt: string };

const EXCERPT_LENGTH = 200;

const BLOCKED_URL = /\/(?:authwall|checkpoint|uas\/login|login|signup)(?:[/?#]|$)/i;
const BLOCKED_TITLE = /^\s*(?:sign\s?up|sign\s?in|log\s?in|security verification)\b/i;
const BLOCKED_HTML = /authwall|join-form|checkpoint-challenge|captcha-internal|challenge-dialog/i;
const CARDS_HTML = /class="[^"]*\bbase-card\b/;
const NO_RESULTS_HTML = /jobs-search-no-results|no-results__|No matching jobs found/i;

/** Visible text of an HTML document, collapsed and cut short. */
export function textExcerpt(html: string, length = EXCERPT_LENGTH): string {
  const text = html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > length ? `${text.slice(0, length)}...` : text;
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

export function classifySearchPage(page: SearchPageSnapshot): SearchPageKind {
  if (CARDS_HTML.test(page.html)) return { kind: 'cards' };

  if (BLOCKED_URL.test(page.url)) {
    return { kind: 'blocked', reason: `redirected to ${pathOf(page.url)}` };
  }
  if (BLOCKED_TITLE.test(page.title)) {
    return { kind: 'blocked', reason: `page title "${page.title.trim()}"` };
  }
  if (BLOCKED_HTML.test(page.html)) return { kind: 'blocked', reason: 'login or challenge page' };

  if (NO_RESULTS_HTML.test(page.html)) return { kind: 'no-results' };

  return { kind: 'unknown', excerpt: textExcerpt(page.html) };
}

/** What a failed search reports: names the cause, not the selector that timed out. */
export function searchFailureMessage(
  outcome: Exclude<SearchPageKind, { kind: 'cards' | 'no-results' }>,
  snapshot: SearchPageSnapshot,
): string {
  if (outcome.kind === 'blocked') {
    return `LinkedIn blocked the search (${outcome.reason}); final URL ${snapshot.url}`;
  }
  return (
    `LinkedIn search returned an unrecognised page: url ${snapshot.url}, ` +
    `title "${snapshot.title.trim()}", text "${outcome.excerpt}"`
  );
}
