import { describe, expect, it } from 'vitest';
import { redactSecrets } from '../lib/redact.js';

const KEY = 'sk-abcdefghijklmnopqrstuvwxyz';
// Puts the key 10 characters before the cut, too few left for its pattern to match.
const PADDING = `${'a'.repeat(489)} `;

describe('redactSecrets', () => {
  it('masks a pattern-matched key that straddles the truncation boundary', () => {
    const output = redactSecrets(`${PADDING}${KEY}`);
    expect(output).not.toContain('sk-');
    expect(output).toBe(`${PADDING}[redacted]`);
  });

  it('masks a known secret that straddles the truncation boundary', () => {
    // No pattern matches this value, so only the known-value mask can catch it.
    const secret = 'plainvalue-0123456789';
    const output = redactSecrets(`${PADDING}${secret}`, [secret]);
    expect(output).toBe(`${PADDING}[redacted]`);
  });

  it('truncates a long body', () => {
    expect(redactSecrets('a'.repeat(1000)).length).toBe(500);
  });
});
