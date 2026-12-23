import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * The backend's production-only startup checks (`AUTH_DEV_BYPASS`, the runtime role) depend on
 * `NODE_ENV`, so `.railway/railway.ts` must pin it rather than keep whatever Railway holds.
 */
describe('.railway/railway.ts', () => {
  const source = readFileSync(
    path.join(__dirname, '..', '..', '..', '..', '.railway', 'railway.ts'),
    'utf8',
  );

  it('pins NODE_ENV=production on the backend service', () => {
    const start = source.indexOf("service('@six7swe/backend'");
    const end = source.indexOf("service('@six7swe/job-worker'");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);

    // Anchored to the line, so a mention in a comment does not count.
    expect(source.slice(start, end)).toMatch(/^\s*NODE_ENV: 'production',\s*$/m);
  });
});
