import { describe, expect, it } from 'vitest';
import { MAX_KEYWORD_LENGTH, MAX_KEYWORDS, parseKeywords, validateKeywords } from '../keywords';

describe('parseKeywords', () => {
  it('splits on commas, trims and drops empties', () => {
    expect(parseKeywords(' react , ,node,, ')).toEqual(['react', 'node']);
  });
});

describe('validateKeywords', () => {
  it('accepts empty input and keywords at the limit', () => {
    expect(validateKeywords('')).toBeNull();
    expect(validateKeywords(`a, ${'x'.repeat(MAX_KEYWORD_LENGTH)}`)).toBeNull();
  });

  it('accepts exactly the maximum number of keywords', () => {
    const max = Array.from({ length: MAX_KEYWORDS }, (_, i) => `k${i}`).join(',');
    expect(validateKeywords(max)).toBeNull();
  });

  it('does not count empty entries', () => {
    const padded = `${Array.from({ length: MAX_KEYWORDS }, (_, i) => `k${i}`).join(',')},,, `;
    expect(validateKeywords(padded)).toBeNull();
  });

  it('measures the trimmed keyword length', () => {
    expect(validateKeywords(`  ${'x'.repeat(MAX_KEYWORD_LENGTH)}  `)).toBeNull();
  });

  it('rejects a keyword over the limit', () => {
    expect(validateKeywords(`a, ${'x'.repeat(MAX_KEYWORD_LENGTH + 1)}`)).toMatch(
      /100 characters or fewer/,
    );
  });

  it('rejects too many keywords', () => {
    const many = Array.from({ length: MAX_KEYWORDS + 1 }, (_, i) => `k${i}`).join(',');
    expect(validateKeywords(many)).toMatch(/at most 50/);
  });
});
