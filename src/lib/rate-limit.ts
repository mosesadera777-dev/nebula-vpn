import type { Sql } from "./db";

export interface RateLimitRule {
  /** Bucket name, e.g. "login:ip". */
  name: string;
  limit: number;
  windowSeconds: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export function windowStart(now: number, windowSeconds: number): number {
  const ms = windowSeconds * 1000;
  return Math.floor(now / ms) * ms;
}

function result(count: number, rule: RateLimitRule, start: number, now: number): RateLimitResult {
  const allowed = count <= rule.limit;
  return {
    allowed,
    remaining: Math.max(0, rule.limit - count),
    retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil((start + rule.windowSeconds * 1000 - now) / 1000)),
  };
}

/** Fixed-window counter in PostgreSQL so limits hold across every Worker isolate. */
export async function rateLimit(sql: Sql, rule: RateLimitRule, subject: string, now = Date.now()): Promise<RateLimitResult> {
  const start = windowStart(now, rule.windowSeconds);
  const key = `${rule.name}:${subject}`;
  const rows = await sql<{ count: number }>`
    insert into rate_limits (key, window_start, count)
    values (${key}, ${new Date(start).toISOString()}, 1)
    on conflict (key, window_start) do update set count = rate_limits.count + 1
    returning count
  `;
  // Opportunistic cleanup keeps the table tiny without a cron job.
  if (Math.random() < 0.02) {
    await sql`delete from rate_limits where window_start < now() - interval '1 day'`;
  }
  return result(Number(rows[0]?.count ?? 1), rule, start, now);
}

/** In-memory limiter (per isolate) for tests and as a cheap first line of defence. */
export class MemoryRateLimiter {
  private buckets = new Map<string, { start: number; count: number }>();

  hit(rule: RateLimitRule, subject: string, now = Date.now()): RateLimitResult {
    const start = windowStart(now, rule.windowSeconds);
    const key = `${rule.name}:${subject}`;
    const b = this.buckets.get(key);
    const count = b && b.start === start ? b.count + 1 : 1;
    this.buckets.set(key, { start, count });
    if (this.buckets.size > 10_000) {
      for (const [k, v] of this.buckets) if (v.start < start) this.buckets.delete(k);
    }
    return result(count, rule, start, now);
  }
}

export const RULES = {
  signupIp: { name: "signup:ip", limit: 5, windowSeconds: 3600 },
  loginIp: { name: "login:ip", limit: 20, windowSeconds: 900 },
  loginEmail: { name: "login:email", limit: 8, windowSeconds: 900 },
  deviceWrite: { name: "device:user", limit: 30, windowSeconds: 3600 },
  nodesRead: { name: "nodes:ip", limit: 120, windowSeconds: 60 },
  nodeRegister: { name: "node-register:ip", limit: 20, windowSeconds: 3600 },
} satisfies Record<string, RateLimitRule>;
