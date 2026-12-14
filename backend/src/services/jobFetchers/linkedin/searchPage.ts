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
// Element markers only: bare words like "authwall" also appear in the scripts of ordinary pages.
const BLOCKED_HTML =
  /class="[^"]*(?:authwall|join-form|checkpoint-challenge|challenge-dialog)|id="captcha-internal"/i;
const CARDS_HTML = /class="[^"]*\bbase-card\b/;
const NO_RESULTS_HTML = /jobs-search-no-results|no-results__|No matching jobs found/i;

/**
 * Longest failure message: the refresh row stores at most 300 characters
 * (`errorMessage` in jobRefreshService), so every attempt's cause fits.
 */
export const MAX_FAILURE_LENGTH = 300;
const MAX_TITLE_LENGTH = 80;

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

/** origin + pathname: redirect URLs carry session_redirect and tracking params. */
export function safeUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url.split(/[?#]/)[0] ?? '';
  }
}

function clip(text: string, length: number): string {
  return text.length > length ? `${text.slice(0, length - 3)}...` : text;
}

export function classifySearchPage(page: SearchPageSnapshot): SearchPageKind {
  if (CARDS_HTML.test(page.html)) return { kind: 'cards' };

  if (BLOCKED_URL.test(page.url)) {
    return { kind: 'blocked', reason: `redirected to ${pathOf(page.url)}` };
  }
  if (BLOCKED_TITLE.test(page.title)) {
    return {
      kind: 'blocked',
      reason: `page title "${clip(collapse(page.title), MAX_TITLE_LENGTH)}"`,
    };
  }
  if (NO_RESULTS_HTML.test(page.html)) return { kind: 'no-results' };
  if (BLOCKED_HTML.test(page.html)) return { kind: 'blocked', reason: 'login or challenge page' };

  return { kind: 'unknown', excerpt: textExcerpt(page.html) };
}

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * What a failed first search page reports: the page it ended on, its title when it has one,
 * and why it was not read (a rate limit, a sign-in wall, an unrecognised page's text).
 */
export function searchStoppedMessage(reason: string, snapshot: SearchPageSnapshot): string {
  const title = collapse(snapshot.title);
  const titled = title ? `, title "${clip(title, MAX_TITLE_LENGTH)}"` : '';
  return clip(
    `LinkedIn search failed at ${safeUrl(snapshot.url)}${titled}: ${collapse(reason)}`,
    MAX_FAILURE_LENGTH,
  );
}

/** The page showed result cards but none could be read from them. */
export function unreadableCardsMessage(snapshot: SearchPageSnapshot): string {
  return clip(
    `LinkedIn search showed result cards but none could be read; final URL ${safeUrl(snapshot.url)}`,
    MAX_FAILURE_LENGTH,
  );
}

/** A navigation or page-read error, named for what it is. */
export function navigationFailureMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return clip(`LinkedIn search navigation failed: ${collapse(text)}`, MAX_FAILURE_LENGTH);
}

/** The final error: the cause of every attempt, within the stored length. */
export function combineAttemptFailures(causes: Array<string>): string {
  const joined = causes
    .map(
      (cause, i) =>
        `attempt ${i + 1}: ${clip(cause, Math.floor(MAX_FAILURE_LENGTH / causes.length) - 12)}`,
    )
    .join('; ');
  return clip(joined, MAX_FAILURE_LENGTH);
}
