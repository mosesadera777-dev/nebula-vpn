/**
 * Central, validated access to server-side configuration.
 * On Cloudflare Workers, OpenNext copies Worker vars/secrets into process.env.
 */

export class ConfigError extends Error {}

function read(name: string): string | undefined {
  const v = process.env[name];
  return v === undefined || v.trim() === "" ? undefined : v.trim();
}

function intVar(name: string, fallback: number, min: number, max: number): number {
  const raw = read(name);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new ConfigError(`${name} must be an integer between ${min} and ${max}`);
  }
  return n;
}

function secretVar(name: string): string {
  const v = read(name);
  if (!v) throw new ConfigError(`${name} is not set`);
  if (v.length < 32) throw new ConfigError(`${name} must be at least 32 characters`);
  return v;
}

export function jwtSecret(): Uint8Array {
  return new TextEncoder().encode(secretVar("JWT_SECRET"));
}

export function nodeApiSecret(): string {
  return secretVar("NODE_API_SECRET");
}

export function databaseUrl(): string {
  const v = read("DATABASE_URL");
  if (!v) throw new ConfigError("DATABASE_URL is not set");
  return v;
}

export const limits = {
  maxDevicesPerUser: () => intVar("MAX_DEVICES_PER_USER", 5, 1, 100),
  /** Per-device monthly data allowance in GB; 0 disables the cap. */
  deviceMonthlyQuotaGb: () => intVar("DEVICE_MONTHLY_QUOTA_GB", 100, 0, 100_000),
  passwordIterations: () => intVar("PASSWORD_HASH_ITERATIONS", 100_000, 10_000, 100_000),
};

export function signupsEnabled(): boolean {
  return (read("SIGNUPS_ENABLED") ?? "true").toLowerCase() !== "false";
}

export function turnstileSecret(): string | undefined {
  return read("TURNSTILE_SECRET_KEY");
}

export function turnstileSiteKey(): string | undefined {
  return read("TURNSTILE_SITE_KEY");
}

/** Optional canonical origin (e.g. https://vpn.example.com) used for CSRF checks. */
export function appOrigin(): string | undefined {
  return read("APP_ORIGIN")?.replace(/\/+$/, "");
}

export function isProduction(): boolean {
  return process.env.NODE_ENV === "production";
}
