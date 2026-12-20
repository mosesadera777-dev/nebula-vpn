/** Input validation shared by API routes. Every function returns a typed value or an error string. */

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = <T>(error: string): Result<T> => ({ ok: false, error });

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,253}\.[^\s@]{2,63}$/;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const WG_KEY_RE = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw480]=$/;
const NODE_ID_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i;
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 256;

export function parseEmail(input: unknown): Result<string> {
  const email = typeof input === "string" ? input.trim().toLowerCase() : "";
  if (email.length > 254 || !EMAIL_RE.test(email)) return fail("Enter a valid email address.");
  return ok(email);
}

export function parsePassword(input: unknown): Result<string> {
  if (typeof input !== "string" || input.length < PASSWORD_MIN) {
    return fail(`Password must be at least ${PASSWORD_MIN} characters.`);
  }
  if (input.length > PASSWORD_MAX) return fail(`Password must be at most ${PASSWORD_MAX} characters.`);
  return ok(input);
}

export function parseDeviceName(input: unknown): Result<string> {
  const name = typeof input === "string" ? input.trim().replace(/\s+/g, " ") : "";
  if (name.length < 1 || name.length > 40) return fail("Device name must be 1–40 characters.");
  if (!/^[\p{L}\p{N} ._'()-]+$/u.test(name)) return fail("Device name may only use letters, numbers, spaces and . _ ' ( ) -");
  return ok(name);
}

export type Protocol = "wireguard" | "vless";

export function parseProtocol(input: unknown): Result<Protocol> {
  return input === "wireguard" || input === "vless" ? ok(input) : fail("Protocol must be wireguard or vless.");
}

export function isWireGuardKey(input: unknown): input is string {
  return typeof input === "string" && WG_KEY_RE.test(input);
}

export function isUuid(input: unknown): input is string {
  return typeof input === "string" && UUID_RE.test(input);
}

export function isNodeId(input: unknown): input is string {
  return typeof input === "string" && NODE_ID_RE.test(input);
}

export function isHost(input: unknown): input is string {
  return typeof input === "string" && (IPV4_RE.test(input) || HOST_RE.test(input));
}

function port(input: unknown): number | null {
  const n = typeof input === "string" ? Number(input) : input;
  return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
}

function shortText(input: unknown, max: number): string {
  return typeof input === "string" ? input.trim().slice(0, max) : "";
}

export interface NodeRegistration {
  id: string;
  name: string;
  city: string;
  countryCode: string;
  agentUrl: string;
  publicHost: string;
  wgPort: number;
  wgPublicKey: string;
  vlessPort: number | null;
  realityPublicKey: string | null;
  realityShortId: string | null;
  realitySni: string | null;
}

export function parseNodeRegistration(body: unknown): Result<NodeRegistration> {
  if (!body || typeof body !== "object") return fail("Body must be a JSON object.");
  const b = body as Record<string, unknown>;
  if (!isNodeId(b.id)) return fail("id must be 3–40 chars of a-z, 0-9 and '-'.");
  const name = shortText(b.name, 60);
  if (!name) return fail("name is required.");
  const countryCode = shortText(b.countryCode, 2).toUpperCase();
  if (countryCode && !/^[A-Z]{2}$/.test(countryCode)) return fail("countryCode must be ISO 3166-1 alpha-2.");

  let agentUrl: URL;
  try {
    agentUrl = new URL(String(b.agentUrl));
  } catch {
    return fail("agentUrl must be a URL.");
  }
  // No path: request signatures cover the path the agent sees, so a prefix would break them.
  const plain = !agentUrl.username && !agentUrl.password && !agentUrl.search && !agentUrl.hash && agentUrl.pathname === "/";
  if (agentUrl.protocol !== "https:" || !plain) return fail("agentUrl must be a plain https://host[:port] URL.");
  if (!isHost(b.publicHost)) return fail("publicHost must be an IPv4 address or hostname.");
  const wgPort = port(b.wgPort);
  if (!wgPort) return fail("wgPort is invalid.");
  if (!isWireGuardKey(b.wgPublicKey)) return fail("wgPublicKey is invalid.");

  let vlessPort: number | null = null;
  let realityPublicKey: string | null = null;
  let realityShortId: string | null = null;
  let realitySni: string | null = null;
  if (b.vlessPort !== undefined && b.vlessPort !== null) {
    vlessPort = port(b.vlessPort);
    if (!vlessPort) return fail("vlessPort is invalid.");
    if (typeof b.realityPublicKey !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(b.realityPublicKey)) {
      return fail("realityPublicKey is invalid.");
    }
    if (typeof b.realityShortId !== "string" || !/^([0-9a-f]{2}){1,8}$/.test(b.realityShortId)) {
      return fail("realityShortId is invalid.");
    }
    if (!isHost(b.realitySni) || IPV4_RE.test(String(b.realitySni))) return fail("realitySni must be a hostname.");
    realityPublicKey = b.realityPublicKey;
    realityShortId = b.realityShortId;
    realitySni = String(b.realitySni);
  }

  return ok({
    id: b.id,
    name,
    city: shortText(b.city, 60),
    countryCode,
    agentUrl: agentUrl.origin,
    publicHost: String(b.publicHost),
    wgPort,
    wgPublicKey: b.wgPublicKey,
    vlessPort,
    realityPublicKey,
    realityShortId,
    realitySni,
  });
}
