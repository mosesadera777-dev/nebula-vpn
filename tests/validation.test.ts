import { describe, expect, it } from "vitest";
import {
  isUuid,
  isWireGuardKey,
  parseDeviceName,
  parseEmail,
  parseNodeRegistration,
  parsePassword,
  parseProtocol,
} from "@/lib/validation";
import { generateWireGuardKeypair } from "@/lib/wireguard";

const validNode = {
  id: "fra-1",
  name: "Frankfurt 1",
  city: "Frankfurt",
  countryCode: "de",
  agentUrl: "https://1-2-3-4.sslip.io:8443/",
  publicHost: "1.2.3.4",
  wgPort: 51820,
  wgPublicKey: generateWireGuardKeypair().publicKey,
  vlessPort: 443,
  realityPublicKey: "Z84J2IelR9ch3k8VtlVhhs5ycBUlXA7wHBWcBrjqnAw",
  realityShortId: "6ba85179e30d4fc2",
  realitySni: "www.microsoft.com",
};

describe("validation", () => {
  it("normalises emails", () => {
    expect(parseEmail("  Alice@Example.COM ")).toEqual({ ok: true, value: "alice@example.com" });
    expect(parseEmail("not-an-email").ok).toBe(false);
    expect(parseEmail("a@b").ok).toBe(false);
    expect(parseEmail(42).ok).toBe(false);
  });

  it("enforces password length", () => {
    expect(parsePassword("short").ok).toBe(false);
    expect(parsePassword("long enough pw").ok).toBe(true);
    expect(parsePassword("x".repeat(257)).ok).toBe(false);
  });

  it("validates device names", () => {
    expect(parseDeviceName("  My   Pixel 9 ")).toEqual({ ok: true, value: "My Pixel 9" });
    expect(parseDeviceName("Zoë's iPad (work)").ok).toBe(true);
    expect(parseDeviceName("").ok).toBe(false);
    expect(parseDeviceName("<script>").ok).toBe(false);
    expect(parseDeviceName("x".repeat(41)).ok).toBe(false);
  });

  it("validates protocols, keys and uuids", () => {
    expect(parseProtocol("wireguard").ok).toBe(true);
    expect(parseProtocol("openvpn").ok).toBe(false);
    expect(isWireGuardKey(generateWireGuardKeypair().publicKey)).toBe(true);
    expect(isWireGuardKey("not a key")).toBe(false);
    // 44 chars but the last data char has non-zero padding bits: not a 32-byte key.
    expect(isWireGuardKey("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB=")).toBe(false);
    expect(isUuid(crypto.randomUUID())).toBe(true);
    expect(isUuid("123")).toBe(false);
  });

  it("parses a node registration", () => {
    const r = parseNodeRegistration(validNode);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.countryCode).toBe("DE");
      expect(r.value.agentUrl).toBe("https://1-2-3-4.sslip.io:8443");
    }
  });

  it("accepts WireGuard-only nodes", () => {
    const wgOnly = Object.fromEntries(Object.entries(validNode).filter(([k]) => !/^(vless|reality)/.test(k)));
    const r = parseNodeRegistration(wgOnly);
    expect(r.ok && r.value.vlessPort === null).toBe(true);
  });

  it("rejects unsafe node registrations", () => {
    expect(parseNodeRegistration({ ...validNode, agentUrl: "http://1.2.3.4:7070" }).ok).toBe(false);
    expect(parseNodeRegistration({ ...validNode, agentUrl: "https://user:pw@host" }).ok).toBe(false);
    expect(parseNodeRegistration({ ...validNode, agentUrl: "https://host.example/prefix" }).ok).toBe(false);
    expect(parseNodeRegistration({ ...validNode, id: "Bad ID" }).ok).toBe(false);
    expect(parseNodeRegistration({ ...validNode, publicHost: "1.2.3.4; rm -rf /" }).ok).toBe(false);
    expect(parseNodeRegistration({ ...validNode, realityShortId: "xyz" }).ok).toBe(false);
    expect(parseNodeRegistration({ ...validNode, realitySni: "1.2.3.4" }).ok).toBe(false);
    expect(parseNodeRegistration(null).ok).toBe(false);
  });
});
