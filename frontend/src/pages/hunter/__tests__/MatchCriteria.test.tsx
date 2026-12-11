import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import MatchCriteria from '../MatchCriteria';
import type { ExperienceLevel, JobType } from '../types';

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

  it('drops the form\'s "(level)" suffix for an internship level', () => {
    const html = renderToStaticMarkup(<MatchCriteria seniorityLevel="1" employmentType="I" />);
    expect(html).not.toContain('(level)');
    expect(html).toContain('Internship · Internship');
  });

  it('shows nothing for a stored value it does not know', () => {
    const html = renderToStaticMarkup(
      <MatchCriteria
        seniorityLevel={'9' as unknown as ExperienceLevel}
        employmentType={'Z' as unknown as JobType}
      />,
    );
    expect(html).toBe('');
  });
});
