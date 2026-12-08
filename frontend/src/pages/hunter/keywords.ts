/** Mirrors the backend profile schema: each keyword 1..100 chars, at most 50 keywords. */
export const MAX_KEYWORD_LENGTH = 100;
export const MAX_KEYWORDS = 50;

export function parseKeywords(text: string): string[] {
  return text
    .split(',')
    .map((keyword) => keyword.trim())
    .filter(Boolean);
}

/** Returns an error message when the comma-separated keywords break the backend limits, else null. */
export function validateKeywords(text: string): string | null {
  const keywords = parseKeywords(text);
  if (keywords.length > MAX_KEYWORDS) {
    return `Use at most ${MAX_KEYWORDS} keywords.`;
  }
  const tooLong = keywords.find((keyword) => keyword.length > MAX_KEYWORD_LENGTH);
  if (tooLong !== undefined) {
    return `Each keyword must be ${MAX_KEYWORD_LENGTH} characters or fewer ("${Array.from(tooLong).slice(0, 20).join('')}..." is ${tooLong.length}).`;
  }
  return null;
}
