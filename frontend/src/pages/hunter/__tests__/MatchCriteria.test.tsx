import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import MatchCriteria from '../MatchCriteria';

describe('MatchCriteria', () => {
  it('shows the form labels for a known seniority level and employment type', () => {
    const html = renderToStaticMarkup(<MatchCriteria seniorityLevel="4" employmentType="F" />);
    expect(html).toContain('Mid-Senior');
    expect(html).toContain('Full-time');
  });

  it('shows only the value that is known', () => {
    const html = renderToStaticMarkup(<MatchCriteria seniorityLevel={null} employmentType="C" />);
    expect(html).toContain('Contract');
    expect(html).not.toContain('Mid-Senior');
  });

  it('shows nothing when both are null', () => {
    expect(
      renderToStaticMarkup(<MatchCriteria seniorityLevel={null} employmentType={null} />),
    ).toBe('');
  });
});
