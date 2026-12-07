/**
 * Daily caps of the public `/fitcheck` endpoint (#298), per UTC day and
 * counted in this process's memory (see `routes/fitcheckRateLimit.ts`).
 *
 * - `FITCHECK_CLIENT_DAILY_CAP` requests per client (default 20).
 * - `FITCHECK_DAILY_CAP` requests across all clients (default 300).
 *
 * A missing or malformed value falls back to its default, as for the public
 * MCP's caps. Unlike those, a cap must be at least 1: 0 would turn the whole
 * fit check off.
 */
export interface FitcheckConfig {
  clientDailyCap: number;
  dailyCap: number;
}

export const DEFAULT_FITCHECK_CONFIG: FitcheckConfig = {
  clientDailyCap: 20,
  dailyCap: 300,
};

const ENV_NAMES: Record<keyof FitcheckConfig, string> = {
  clientDailyCap: 'FITCHECK_CLIENT_DAILY_CAP',
  dailyCap: 'FITCHECK_DAILY_CAP',
};

/** A positive integer env value, or `fallback` when missing or malformed. */
function positiveInt(raw: string | undefined, fallback: number): number {
  // Digits only: `Number(' ')` is 0.
  if (raw === undefined || !/^\d+$/.test(raw.trim())) return fallback;
  const n = Number(raw.trim());
  return Number.isSafeInteger(n) && n >= 1 ? n : fallback;
}

export function getFitcheckConfig(
  env: Record<string, string | undefined> = process.env,
): FitcheckConfig {
  return {
    clientDailyCap: positiveInt(
      env[ENV_NAMES.clientDailyCap],
      DEFAULT_FITCHECK_CONFIG.clientDailyCap,
    ),
    dailyCap: positiveInt(env[ENV_NAMES.dailyCap], DEFAULT_FITCHECK_CONFIG.dailyCap),
  };
}
