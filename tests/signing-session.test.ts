import { describe, expect, it } from "vitest";
import { NonceCache, signRequest as agentSign, verifySignature as agentVerify } from "../node-agent/nebula-agent.mjs";
import { createSessionToken, readSessionToken } from "@/lib/session";
import { signRequest, verifyRequest } from "@/lib/signing";

const SECRET = "s".repeat(48);
const asHeaders = (h: Record<string, string>) => new Headers(h);

describe("request signing (control plane ↔ agent)", () => {
  it("signatures made with WebCrypto verify in the agent", async () => {
    const body = JSON.stringify({ protocol: "vless", uuid: crypto.randomUUID() });
    const headers = await signRequest(SECRET, "PUT", "/v1/devices/abc", body);
    expect(agentVerify(SECRET, headers, "PUT", "/v1/devices/abc", body, new NonceCache())).toEqual({ ok: true });
  });

  it("signatures made by the agent verify in the control plane", async () => {
    const body = '{"id":"fra-1"}';
    const headers = agentSign(SECRET, "POST", "/api/nodes/register", body);
    const r = await verifyRequest(SECRET, asHeaders(headers), "POST", "/api/nodes/register", body);
    expect(r.ok).toBe(true);
  });

  it("rejects tampering with body, path, method or secret", async () => {
    const headers = await signRequest(SECRET, "PUT", "/v1/devices/a", "{}");
    const h = asHeaders(headers);
    expect((await verifyRequest(SECRET, h, "PUT", "/v1/devices/a", '{"x":1}')).ok).toBe(false);
    expect((await verifyRequest(SECRET, h, "PUT", "/v1/devices/b", "{}")).ok).toBe(false);
    expect((await verifyRequest(SECRET, h, "DELETE", "/v1/devices/a", "{}")).ok).toBe(false);
    expect((await verifyRequest("t".repeat(48), h, "PUT", "/v1/devices/a", "{}")).ok).toBe(false);
  });

  it("rejects stale timestamps and missing headers", async () => {
    const old = await signRequest(SECRET, "GET", "/v1/status", "", Date.now() - 10 * 60 * 1000);
    expect(await verifyRequest(SECRET, asHeaders(old), "GET", "/v1/status", "")).toMatchObject({ ok: false });
    expect(await verifyRequest(SECRET, asHeaders({}), "GET", "/v1/status", "")).toMatchObject({ ok: false });
  });

  it("agent rejects replayed nonces", async () => {
    const nonces = new NonceCache();
    const headers = await signRequest(SECRET, "GET", "/v1/status", "");
    expect(agentVerify(SECRET, headers, "GET", "/v1/status", "", nonces).ok).toBe(true);
    expect(agentVerify(SECRET, headers, "GET", "/v1/status", "", nonces)).toEqual({ ok: false, reason: "replayed nonce" });
  });
});

describe("session tokens", () => {
  const key = new TextEncoder().encode("k".repeat(40));

  it("round-trips claims", async () => {
    const token = await createSessionToken({ userId: crypto.randomUUID(), email: "a@b.co", tv: 3 }, key);
    const claims = await readSessionToken(token, key);
    expect(claims).toMatchObject({ email: "a@b.co", tv: 3 });
  });

  it("rejects tokens signed with another key or tampered with", async () => {
    const token = await createSessionToken({ userId: crypto.randomUUID(), email: "a@b.co", tv: 0 }, key);
    expect(await readSessionToken(token, new TextEncoder().encode("x".repeat(40)))).toBeNull();
    const [h, , s] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ sub: "x", email: "evil@x.co", tv: 0 })).toString("base64url");
    expect(await readSessionToken(`${h}.${forged}.${s}`, key)).toBeNull();
    expect(await readSessionToken("garbage", key)).toBeNull();
  });
});
