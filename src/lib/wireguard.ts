import nacl from "tweetnacl";
import { base64ToBytes, bytesToBase64 } from "./encoding";

/** Client-safe WireGuard helpers. Private keys are generated in the browser and never sent anywhere. */

export interface WireGuardKeypair {
  privateKey: string;
  publicKey: string;
}

/** Curve25519 clamping, exactly as `wg genkey` does. */
export function clamp(secret: Uint8Array): Uint8Array {
  const out = new Uint8Array(secret);
  out[0] &= 248;
  out[31] &= 127;
  out[31] |= 64;
  return out;
}

export function publicKeyFromPrivate(privateKey: string): string {
  const secret = base64ToBytes(privateKey);
  if (secret.length !== 32) throw new Error("WireGuard private key must be 32 bytes");
  return bytesToBase64(nacl.scalarMult.base(clamp(secret)));
}

export function generateWireGuardKeypair(random: (n: number) => Uint8Array = nacl.randomBytes): WireGuardKeypair {
  const secret = clamp(random(32));
  return { privateKey: bytesToBase64(secret), publicKey: bytesToBase64(nacl.scalarMult.base(secret)) };
}

export interface WireGuardConfigInput {
  deviceName: string;
  privateKey: string;
  address: string;
  serverPublicKey: string;
  endpointHost: string;
  endpointPort: number;
  dns?: string[];
  mtu?: number;
  nodeLabel?: string;
}

function hostForEndpoint(host: string): string {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

/** Builds a wg-quick / WireGuard-app compatible client config. */
export function buildWireGuardConfig(input: WireGuardConfigInput): string {
  const dns = input.dns ?? ["1.1.1.1", "1.0.0.1"];
  const safe = (s: string) => s.replace(/[\r\n]/g, " ");
  return [
    "[Interface]",
    `# Device: ${safe(input.deviceName)}`,
    `PrivateKey = ${input.privateKey}`,
    `Address = ${input.address}`,
    `DNS = ${dns.join(", ")}`,
    `MTU = ${input.mtu ?? 1280}`,
    "",
    "[Peer]",
    ...(input.nodeLabel ? [`# Node: ${safe(input.nodeLabel)}`] : []),
    `PublicKey = ${input.serverPublicKey}`,
    `Endpoint = ${hostForEndpoint(input.endpointHost)}:${input.endpointPort}`,
    // ::/0 routes (and blackholes) IPv6 through the tunnel so it cannot leak.
    "AllowedIPs = 0.0.0.0/0, ::/0",
    "PersistentKeepalive = 25",
    "",
  ].join("\n");
}

export function configFileName(deviceName: string): string {
  const slug = deviceName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "device";
  // WireGuard apps derive the tunnel name from the file name: max 15 chars of [a-zA-Z0-9_=+.-].
  return `${`nb-${slug}`.slice(0, 15).replace(/-+$/, "")}.conf`;
}
