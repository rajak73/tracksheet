/**
 * Validated numeric configuration.
 *
 * These settings used to be read as `Number(process.env.X ?? default)`. A typo
 * in a deployment ("12h", "", "abc") turned into `NaN`, and `NaN` does not fail
 * loudly — it produced an invalid session `expiresAt` (every login answered
 * 500) or a rate limiter whose limit compared false against everything.
 *
 * `readNumber` accepts an unset or blank variable as "use the default", and
 * throws a clear error for anything that is set but is not a finite number in
 * range. `assertNumericEnv()` runs every check once at server start (from
 * `instrumentation.ts`) so a bad value stops the boot instead of surfacing on
 * the first request.
 */

/** Anything shaped like `process.env` (tests pass a plain object). */
type EnvSource = Record<string, string | undefined>;

type NumberRule = { default: number; min: number; max?: number; integer?: boolean };

export class EnvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EnvError";
  }
}

export function readNumber(name: string, rule: NumberRule, env: EnvSource = process.env): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return rule.default;
  const value = Number(raw.trim());
  const range = `${rule.min}..${rule.max ?? "∞"}`;
  if (!Number.isFinite(value)) {
    throw new EnvError(`${name} must be a number (got "${raw}")`);
  }
  if (rule.integer && !Number.isInteger(value)) {
    throw new EnvError(`${name} must be a whole number (got "${raw}")`);
  }
  if (value < rule.min || (rule.max !== undefined && value > rule.max)) {
    throw new EnvError(`${name} must be in ${range} (got "${raw}")`);
  }
  return value;
}

/** Every numeric setting the server reads, with its default and valid range. */
export const NUMERIC_ENV = {
  SESSION_TTL_HOURS: { default: 12, min: 0.25, max: 24 * 90 },
  RATE_LIMIT_LOGIN_IP: { default: 200, min: 1, integer: true },
  RATE_LIMIT_LOGIN_EMAIL: { default: 8, min: 1, integer: true },
  TRUSTED_PROXY_HOPS: { default: 1, min: 0, max: 10, integer: true },
  SLOW_REQUEST_MS: { default: 2000, min: 1 },
  DB_CONNECTION_TIMEOUT_MS: { default: 10_000, min: 1 },
  AI_MAX_CONCURRENCY: { default: 6, min: 1, integer: true },
  WORKERS_AI_TIMEOUT_MS: { default: 30_000, min: 1 },
  GEMINI_TIMEOUT_MS: { default: 8_000, min: 1 },
  GEMINI_DOCUMENT_TIMEOUT_MS: { default: 60_000, min: 1 },
  GEMINI_DAILY_COOLDOWN_MS: { default: 3_600_000, min: 0 },
  GEMINI_BURST_COOLDOWN_MS: { default: 60_000, min: 0 },
  ROLLUP_INTERVAL_MINUTES: { default: 60, min: 1 },
  ROLLUP_WINDOW_DAYS: { default: 3, min: 1, integer: true },
  INSIGHT_RECONCILE_INTERVAL_MINUTES: { default: 15, min: 1 },
  INSIGHT_RECONCILE_BATCH: { default: 25, min: 1, integer: true },
  INSIGHT_RECONCILE_WINDOW_DAYS: { default: 14, min: 1, integer: true },
  INSIGHT_RETRY_BACKOFF_MINUTES: { default: 20, min: 0 },
} as const satisfies Record<string, NumberRule>;

export type NumericEnvName = keyof typeof NUMERIC_ENV;

/** Reads one of the known numeric settings, validated against its rule. */
export function envNumber(name: NumericEnvName, env: EnvSource = process.env): number {
  return readNumber(name, NUMERIC_ENV[name], env);
}

/**
 * Validates every known numeric setting at once and throws one error listing
 * all of the bad ones, so a deployment can fix them in a single pass.
 */
export function assertNumericEnv(env: EnvSource = process.env): void {
  const problems: string[] = [];
  for (const name of Object.keys(NUMERIC_ENV) as NumericEnvName[]) {
    try {
      envNumber(name, env);
    } catch (err) {
      problems.push((err as Error).message);
    }
  }
  if (problems.length > 0) {
    throw new EnvError(`Invalid environment configuration:\n  - ${problems.join("\n  - ")}`);
  }
}
