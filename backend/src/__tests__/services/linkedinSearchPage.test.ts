import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  MAX_FAILURE_LENGTH,
  classifySearchPage,
  combineAttemptFailures,
  navigationFailureMessage,
  safeUrl,
  searchStoppedMessage,
  unreadableCardsMessage,
} from '../../services/jobFetchers/linkedin/searchPage';

const SEARCH_URL =
  'https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=x';

function fixture(name: string): string {
  return readFileSync(path.join(__dirname, 'fixtures', 'linkedinSearch', name), 'utf8');
}

describe('classifySearchPage', () => {
  it('recognises job cards', () => {
    const result = classifySearchPage({
      url: SEARCH_URL,
      title: 'Software Engineer Jobs',
      html: fixture('cards.html'),
    });
    expect(result).toEqual({ kind: 'cards' });
  });

  it('treats the no-results page as zero jobs, not a failure', () => {
    const result = classifySearchPage({
      url: SEARCH_URL,
      title: 'Jobs | LinkedIn',
      html: fixture('no-results.html'),
    });
    expect(result).toEqual({ kind: 'no-results' });
  });

  it('detects a login wall from the redirect URL', () => {
    const snapshot = {
      url: 'https://www.linkedin.com/authwall?trk=bf&original_referer=',
      title: 'LinkedIn',
      html: '<html><body>hello</body></html>',
    };
    const result = classifySearchPage(snapshot);
    expect(result).toEqual({ kind: 'blocked', reason: 'redirected to /authwall' });
  });

  it('detects a login wall from the page content', () => {
    const result = classifySearchPage({
      url: SEARCH_URL,
      title: 'Sign Up | LinkedIn',
      html: fixture('authwall.html'),
    });
    expect(result.kind).toBe('blocked');
  });

  it('detects a checkpoint challenge', () => {
    const result = classifySearchPage({
      url: 'https://www.linkedin.com/checkpoint/challenge/abc',
      title: 'Security Verification | LinkedIn',
      html: '<html></html>',
    });
    expect(result.kind).toBe('blocked');
  });

  it('reports a text excerpt for an unknown page', () => {
    const snapshot = { url: SEARCH_URL, title: 'LinkedIn', html: fixture('unknown.html') };
    const result = classifySearchPage(snapshot);
    expect(result.kind).toBe('unknown');
    if (result.kind === 'unknown') {
      expect(result.excerpt).toContain('Something went wrong');
      expect(result.excerpt).not.toContain('window.x');
      expect(result.excerpt).not.toContain('.base-card');
    }
  });

  it('keeps a no-results page that mentions an authwall in its scripts', () => {
    const html = fixture('no-results.html').replace(
      '</body>',
      '<script>var cfg = {authwall: "join-form"};</script></body>',
    );
    expect(classifySearchPage({ url: SEARCH_URL, title: 'Jobs | LinkedIn', html })).toEqual({
      kind: 'no-results',
    });
  });
});

describe('failure messages', () => {
  const long = 'x'.repeat(2000);

  it('strips the query and fragment from the URL', () => {
    expect(safeUrl('https://www.linkedin.com/authwall?session_redirect=abc&trk=1#frag')).toBe(
      'https://www.linkedin.com/authwall',
    );
    const message = searchStoppedMessage('r', {
      url: 'https://www.linkedin.com/authwall?session_redirect=secret',
      title: 't',
      html: '',
    });
    expect(message).not.toContain('secret');
  });

  it('names the page, its title and the reason a first page was not read', () => {
    const message = searchStoppedMessage('rate limited (HTTP 429)', {
      url: SEARCH_URL,
      title: 'LinkedIn: Log In or Sign Up',
      html: '',
    });
    expect(message).toBe(
      `LinkedIn search failed at ${safeUrl(SEARCH_URL)}, title "LinkedIn: Log In or Sign Up": ` +
        'rate limited (HTTP 429)',
    );
    expect(message).not.toContain('keywords=');
    expect(searchStoppedMessage('HTTP 500', { url: SEARCH_URL, title: ' ', html: '' })).toBe(
      `LinkedIn search failed at ${safeUrl(SEARCH_URL)}: HTTP 500`,
    );
  });

  it('clips the title and the whole message', () => {
    const message = searchStoppedMessage(long, {
      url: SEARCH_URL,
      title: `a\n\n  b ${long}`,
      html: '',
    });
    expect(message.length).toBeLessThanOrEqual(MAX_FAILURE_LENGTH);
    expect(message).toContain('title "a b ');
  });

  it('names an unreadable-cards page and a navigation failure', () => {
    expect(unreadableCardsMessage({ url: SEARCH_URL, title: '', html: '' })).toMatch(
      /cards but none could be read/,
    );
    expect(navigationFailureMessage(new Error('net::ERR_TOO_MANY_REDIRECTS'))).toBe(
      'LinkedIn search navigation failed: net::ERR_TOO_MANY_REDIRECTS',
    );
  });

  it('keeps every attempt within the cap', () => {
    const message = combineAttemptFailures([long, 'second cause']);
    expect(message.length).toBeLessThanOrEqual(MAX_FAILURE_LENGTH);
    expect(message).toContain('attempt 1: ');
    expect(message).toContain('attempt 2: second cause');
  });
});
