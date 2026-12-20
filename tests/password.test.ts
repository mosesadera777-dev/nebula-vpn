import { describe, expect, it } from "vitest";
import { bytesToHex } from "@/lib/encoding";
import { DUMMY_HASH, hashPassword, needsRehash, verifyPassword } from "@/lib/password";

describe("password hashing", () => {
  it("hashes and verifies with PBKDF2-SHA256", async () => {
    const hash = await hashPassword("correct horse battery staple", 10_000);
    expect(hash).toMatch(/^pbkdf2-sha256\$10000\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
    expect(await verifyPassword("correct horse battery staple", hash)).toBe(true);
    expect(await verifyPassword("wrong password!!", hash)).toBe(false);
  });

  it("uses a fresh salt every time", async () => {
    const [a, b] = await Promise.all([hashPassword("same-password", 10_000), hashPassword("same-password", 10_000)]);
    expect(a).not.toEqual(b);
  });

  it("still accepts hashes from the legacy pbkdf2:<salt>:<hash> format", async () => {
    const salt = new Uint8Array(16).fill(7);
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("legacy-pass"), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: 100_000, hash: "SHA-256" }, key, 256);
    const legacy = `pbkdf2:${bytesToHex(salt)}:${bytesToHex(new Uint8Array(bits))}`;
    expect(await verifyPassword("legacy-pass", legacy)).toBe(true);
    expect(needsRehash(legacy, 100_000)).toBe(true);
  });

  it("rejects malformed hashes and the dummy hash", async () => {
    for (const bad of ["", "plain", "pbkdf2-sha256$abc$zz$zz", "pbkdf2-sha256$999999$00$00", "pbkdf2:nothex:00"]) {
      expect(await verifyPassword("anything", bad)).toBe(false);
    }
    expect(await verifyPassword("anything", DUMMY_HASH)).toBe(false);
  });

  it("flags hashes whose cost differs from the configured one", async () => {
    const hash = await hashPassword("pw-pw-pw-pw", 10_000);
    expect(needsRehash(hash, 10_000)).toBe(false);
    expect(needsRehash(hash, 100_000)).toBe(true);
  });
});
