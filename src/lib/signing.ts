import { bytesToHex, timingSafeEqualString } from "./encoding";

/**
 * HMAC request signing shared by the control plane and node agents.
 * The secret never travels on the wire, and each signature is bound to the
 * method, path, body hash, timestamp and a one-time nonce.
 *
 *   canonical = `${ts}\n${nonce}\n${METHOD}\n${pathWithQuery}\n${hex(sha256(body))}`
 *   X-Nebula-Signature: v1=<hex(hmac_sha256(secret, canonical))>
 *
 * node-agent/nebula-agent.mjs implements the same scheme with node:crypto.
 */
export const SIGNATURE_MAX_SKEW_SECONDS = 300;

const enc = new TextEncoder();

async function sha256Hex(data: string): Promise<string> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(data))));
}

async function hmacHex(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return bytesToHex(new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data))));
}

export async function canonicalString(ts: string, nonce: string, method: string, path: string, body: string) {
  return `${ts}\n${nonce}\n${method.toUpperCase()}\n${path}\n${await sha256Hex(body)}`;
}

export async function signRequest(
  secret: string,
  method: string,
  path: string,
  body = "",
  now = Date.now(),
): Promise<Record<string, string>> {
  const ts = String(Math.floor(now / 1000));
  const nonce = bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
  const sig = await hmacHex(secret, await canonicalString(ts, nonce, method, path, body));
  return { "x-nebula-timestamp": ts, "x-nebula-nonce": nonce, "x-nebula-signature": `v1=${sig}` };
}

export type VerifyResult = { ok: true; nonce: string; timestamp: number } | { ok: false; reason: string };

export async function verifyRequest(
  secret: string,
  headers: { get(name: string): string | null },
  method: string,
  path: string,
  body: string,
  now = Date.now(),
): Promise<VerifyResult> {
  const ts = headers.get("x-nebula-timestamp") ?? "";
  const nonce = headers.get("x-nebula-nonce") ?? "";
  const sig = headers.get("x-nebula-signature") ?? "";
  if (!/^\d{1,12}$/.test(ts) || !/^[0-9a-f]{32}$/.test(nonce) || !/^v1=[0-9a-f]{64}$/.test(sig)) {
    return { ok: false, reason: "missing or malformed signature headers" };
  }
  if (Math.abs(Math.floor(now / 1000) - Number(ts)) > SIGNATURE_MAX_SKEW_SECONDS) {
    return { ok: false, reason: "timestamp outside allowed window" };
  }
  const expected = `v1=${await hmacHex(secret, await canonicalString(ts, nonce, method, path, body))}`;
  return timingSafeEqualString(expected, sig) ? { ok: true, nonce, timestamp: Number(ts) } : { ok: false, reason: "bad signature" };
}
