import { appOrigin } from "./env";
import type { RateLimitResult } from "./rate-limit";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

const NO_STORE = { "cache-control": "no-store" };

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(data, { status, headers: { ...NO_STORE, ...headers } });
}

export function errorResponse(err: unknown): Response {
  if (err instanceof HttpError) return json({ error: err.message }, err.status, err.headers);
  console.error("unhandled API error:", err instanceof Error ? err.message : err);
  return json({ error: "Something went wrong. Please try again." }, 500);
}

/** Wraps a route handler so thrown HttpErrors become JSON responses. */
export function handler<A extends unknown[]>(fn: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    try {
      return await fn(...args);
    } catch (err) {
      return errorResponse(err);
    }
  };
}

export function clientIp(req: Request): string {
  return (
    req.headers.get("cf-connecting-ip") ??
    req.headers.get("x-real-ip") ??
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown"
  );
}

/**
 * CSRF defence for cookie-authenticated, state-changing requests:
 * the browser-supplied Origin must match APP_ORIGIN (or the request's own host).
 */
export function assertSameOrigin(req: Request): void {
  const origin = req.headers.get("origin");
  if (!origin) {
    // Non-browser clients omit Origin; browsers always send it on POST/DELETE.
    if (req.headers.get("sec-fetch-site") && req.headers.get("sec-fetch-site") !== "same-origin") {
      throw new HttpError(403, "Cross-site request blocked.");
    }
    return;
  }
  const allowed = new Set([new URL(req.url).origin]);
  const configured = appOrigin();
  if (configured) allowed.add(configured);
  // Browsers set both Origin and Host themselves, so a cross-site page cannot make them agree.
  let originHost: string | null = null;
  try {
    originHost = new URL(origin).host;
  } catch {
    /* malformed Origin */
  }
  const sameHost = originHost !== null && originHost === req.headers.get("host");
  if (!allowed.has(origin) && !sameHost) throw new HttpError(403, "Cross-site request blocked.");
}

export async function readJson<T = unknown>(req: Request, maxBytes = 8 * 1024): Promise<{ data: T; raw: string }> {
  const type = req.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("application/json")) throw new HttpError(415, "Expected application/json.");
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > maxBytes) throw new HttpError(413, "Request body too large.");
  const raw = await req.text();
  if (new TextEncoder().encode(raw).length > maxBytes) throw new HttpError(413, "Request body too large.");
  try {
    return { data: JSON.parse(raw) as T, raw };
  } catch {
    throw new HttpError(400, "Malformed JSON.");
  }
}

export function enforce(limit: RateLimitResult): void {
  if (!limit.allowed) {
    throw new HttpError(429, "Too many requests. Please slow down and try again shortly.", {
      "retry-after": String(limit.retryAfterSeconds),
    });
  }
}
