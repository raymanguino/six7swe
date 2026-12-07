import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  classifySearchPage,
  searchFailureMessage,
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
    expect(result.kind).toBe('blocked');
    if (result.kind === 'blocked') {
      expect(searchFailureMessage(result, snapshot)).toMatch(/^LinkedIn blocked the search/);
    }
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

  it('reports URL, title and a text excerpt for an unknown page', () => {
    const snapshot = { url: SEARCH_URL, title: 'LinkedIn', html: fixture('unknown.html') };
    const result = classifySearchPage(snapshot);
    expect(result.kind).toBe('unknown');
    if (result.kind === 'unknown') {
      expect(result.excerpt).toContain('Something went wrong');
      expect(result.excerpt).not.toContain('window.x');
      const message = searchFailureMessage(result, snapshot);
      expect(message).toContain(SEARCH_URL);
      expect(message).toContain('title "LinkedIn"');
      expect(message).toContain('Something went wrong');
      expect(message).not.toContain('.base-card');
    }
  });
});
