import { bytesToHex, hexToBytes, timingSafeEqual } from "./encoding";

/**
 * PBKDF2-HMAC-SHA256 via WebCrypto (native on Workers and Node).
 * Workers cap PBKDF2 at 100k iterations, so that is the default and maximum.
 * Format: pbkdf2-sha256$<iterations>$<salt hex>$<hash hex>
 * Legacy format from the previous app: pbkdf2:<salt hex>:<hash hex> (100k iterations).
 */
const KEY_BITS = 256;
const LEGACY_ITERATIONS = 100_000;

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: salt as BufferSource, iterations, hash: "SHA-256" },
    key,
    KEY_BITS,
  );
  return new Uint8Array(bits);
}

export async function hashPassword(password: string, iterations = 100_000): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derive(password, salt, iterations);
  return `pbkdf2-sha256$${iterations}$${bytesToHex(salt)}$${bytesToHex(hash)}`;
}

function parse(stored: string): { iterations: number; salt: Uint8Array; hash: Uint8Array } | null {
  try {
    if (stored.startsWith("pbkdf2-sha256$")) {
      const [, iter, salt, hash] = stored.split("$");
      const iterations = Number(iter);
      if (!Number.isInteger(iterations) || iterations < 1 || iterations > 100_000) return null;
      return { iterations, salt: hexToBytes(salt), hash: hexToBytes(hash) };
    }
    if (stored.startsWith("pbkdf2:")) {
      const [, salt, hash] = stored.split(":");
      return { iterations: LEGACY_ITERATIONS, salt: hexToBytes(salt), hash: hexToBytes(hash) };
    }
  } catch {
    return null;
  }
  return null;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parsed = parse(stored);
  if (!parsed || parsed.hash.length === 0) return false;
  const actual = await derive(password, parsed.salt, parsed.iterations);
  return timingSafeEqual(actual, parsed.hash);
}

/** True when a stored hash should be upgraded to the current format/cost. */
export function needsRehash(stored: string, iterations: number): boolean {
  const parsed = parse(stored);
  return !stored.startsWith("pbkdf2-sha256$") || !parsed || parsed.iterations !== iterations;
}

/** A hash of a random password, used to keep login timing uniform for unknown emails. */
export const DUMMY_HASH =
  "pbkdf2-sha256$100000$00000000000000000000000000000000$0000000000000000000000000000000000000000000000000000000000000000";
