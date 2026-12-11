import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import MatchCriteria from '../MatchCriteria';
import type { ExperienceLevel, JobType } from '../types';

const render = (seniorityLevel: ExperienceLevel | null, employmentType: JobType | null) =>
  renderToStaticMarkup(createElement(MatchCriteria, { seniorityLevel, employmentType }));

describe('MatchCriteria', () => {
  it('shows the form labels for a known seniority level and employment type', () => {
    const html = render('4', 'F');
    expect(html).toContain('Mid-Senior');
    expect(html).toContain('Full-time');
  });

  it('shows only the value that is known', () => {
    const html = render(null, 'C');
    expect(html).toContain('Contract');
    expect(html).not.toContain('Mid-Senior');
  });

  it('shows nothing when both are null', () => {
    expect(render(null, null)).toBe('');
  });

  it('drops the form\'s "(level)" suffix for an internship level', () => {
    const html = render('1', 'I');
    expect(html).not.toContain('(level)');
    expect(html).toContain('Internship · Internship');
  });

  it('shows nothing for a stored value it does not know', () => {
    expect(render('9' as unknown as ExperienceLevel, 'Z' as unknown as JobType)).toBe('');
  });
});
