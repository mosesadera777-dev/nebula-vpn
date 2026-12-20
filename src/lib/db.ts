import { neon } from "@neondatabase/serverless";
import postgres from "postgres";
import { databaseUrl } from "./env";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>;

/** Tagged-template SQL function. Values are always sent as bind parameters. */
export type Sql = <T extends Row = Row>(strings: TemplateStringsArray, ...values: unknown[]) => Promise<T[]>;

export type DbDriver = "neon" | "postgres";

/**
 * Neon's HTTP driver needs no socket and is the fastest option on Workers.
 * Any other PostgreSQL (Supabase, self-hosted, local dev) uses postgres.js over TCP,
 * which Workers support through `nodejs_compat` + `cloudflare:sockets`.
 */
export function pickDriver(url: string, override = process.env.DB_DRIVER): DbDriver {
  if (override === "neon" || override === "postgres") return override;
  try {
    return new URL(url).hostname.endsWith(".neon.tech") ? "neon" : "postgres";
  } catch {
    return "postgres";
  }
}

/**
 * Runs `fn` with a database handle scoped to the current request.
 * Workers cannot share TCP sockets between requests, so postgres.js clients
 * are created per call and closed afterwards.
 */
export async function withDb<T>(fn: (sql: Sql) => Promise<T>): Promise<T> {
  const url = databaseUrl();
  if (pickDriver(url) === "neon") {
    return fn(neon(url) as unknown as Sql);
  }
  const client = postgres(url, {
    max: 1,
    prepare: false, // required for Supabase's transaction pooler (port 6543)
    fetch_types: false,
    connect_timeout: 10,
    idle_timeout: 5,
    onnotice: () => {},
  });
  try {
    return await fn(client as unknown as Sql);
  } finally {
    await client.end({ timeout: 2 }).catch(() => {});
  }
}
