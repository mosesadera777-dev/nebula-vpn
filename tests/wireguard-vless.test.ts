import { describe, expect, it } from "vitest";
import { buildWireGuardClientConfig, generateX25519 } from "../node-agent/nebula-agent.mjs";
import { base64ToBytes, bytesToBase64, hexToBytes } from "@/lib/encoding";
import { buildVlessLink } from "@/lib/vless";
import { buildWireGuardConfig, clamp, configFileName, generateWireGuardKeypair, publicKeyFromPrivate } from "@/lib/wireguard";

describe("WireGuard keys", () => {
  it("matches the RFC 7748 X25519 test vector", () => {
    const priv = bytesToBase64(hexToBytes("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a"));
    const pub = bytesToBase64(hexToBytes("8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a"));
    expect(publicKeyFromPrivate(priv)).toBe(pub);
  });

  it("generates clamped 32-byte keys like `wg genkey`", () => {
    const { privateKey, publicKey } = generateWireGuardKeypair();
    const sk = base64ToBytes(privateKey);
    expect(sk).toHaveLength(32);
    expect(sk[0] & 7).toBe(0);
    expect(sk[31] & 128).toBe(0);
    expect(sk[31] & 64).toBe(64);
    expect(publicKeyFromPrivate(privateKey)).toBe(publicKey);
    expect(clamp(sk)).toEqual(sk);
  });

  it("agrees with node:crypto X25519 used by the node agent CLI", () => {
    const { privateKey, publicKey } = generateX25519();
    expect(publicKeyFromPrivate(privateKey)).toBe(publicKey);
  });

  it("builds a client config that routes everything and blocks IPv6 leaks", () => {
    const cfg = buildWireGuardConfig({
      deviceName: "Phone\n[Peer]",
      privateKey: "PRIV",
      address: "10.66.0.2/32",
      serverPublicKey: "SERVERPUB",
      endpointHost: "1.2.3.4",
      endpointPort: 51820,
    });
    expect(cfg).toContain("PrivateKey = PRIV");
    expect(cfg).toContain("Endpoint = 1.2.3.4:51820");
    expect(cfg).toContain("AllowedIPs = 0.0.0.0/0, ::/0");
    expect(cfg).toContain("DNS = 1.1.1.1, 1.0.0.1");
    // Newlines in a device name must not be able to inject config sections.
    expect(cfg.match(/^\[Peer\]$/gm)).toHaveLength(1);
  });

  it("brackets IPv6 endpoints and matches the agent CLI config format", () => {
    const web = buildWireGuardConfig({
      deviceName: "x",
      privateKey: "P",
      address: "10.66.0.2/32",
      serverPublicKey: "S",
      endpointHost: "2001:db8::1",
      endpointPort: 51820,
    });
    expect(web).toContain("Endpoint = [2001:db8::1]:51820");
    const cli = buildWireGuardClientConfig({
      name: "x",
      privateKey: "P",
      client: { assignedIp: "10.66.0.2/32", serverPublicKey: "S", endpointHost: "2001:db8::1", endpointPort: 51820, dns: ["1.1.1.1", "1.0.0.1"] },
    });
    expect(cli).toBe(web);
  });

  it("produces tunnel-safe file names", () => {
    expect(configFileName("My Pixel 9 Pro XL")).toBe("nb-my-pixel-9-p.conf");
    expect(configFileName("!!!")).toBe("nb-device.conf");
    expect(configFileName("a-")).toBe("nb-a.conf");
  });
});

describe("VLESS links", () => {
  it("builds a Reality share link", () => {
    const link = buildVlessLink({
      uuid: "6f1e0f3a-6a43-4f6b-9b6f-2d0c3c1d2e3f",
      host: "1.2.3.4",
      port: 443,
      sni: "www.microsoft.com",
      publicKey: "Z84J2IelR9ch3k8VtlVhhs5ycBUlXA7wHBWcBrjqnAw",
      shortId: "6ba85179e30d4fc2",
      name: "Nebula FRA · Pixel",
    });
    const url = new URL(link);
    expect(url.protocol).toBe("vless:");
    expect(url.username).toBe("6f1e0f3a-6a43-4f6b-9b6f-2d0c3c1d2e3f");
    expect(url.port).toBe("443");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      security: "reality",
      flow: "xtls-rprx-vision",
      sni: "www.microsoft.com",
      pbk: "Z84J2IelR9ch3k8VtlVhhs5ycBUlXA7wHBWcBrjqnAw",
      sid: "6ba85179e30d4fc2",
      fp: "chrome",
      type: "tcp",
      encryption: "none",
    });
    expect(decodeURIComponent(url.hash.slice(1))).toBe("Nebula FRA · Pixel");
  });
});
