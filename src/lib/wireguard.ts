import nacl from "tweetnacl";
import { encodeBase64 } from "tweetnacl-util";

export interface VpnNode {
  id: string;
  city: string;
  country: string;
  flag: string;
  endpoint: string;
  serverPublicKey: string;
  latencyMs: number;
  protocol: "WireGuard" | "AmneziaWG";
}

export const DEMO_NODES: VpnNode[] = [
  { id: "de-fra-01", city: "Frankfurt", country: "Germany", flag: "🇩🇪", endpoint: "fra1.nebulavpn.io:51820", serverPublicKey: "xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=", latencyMs: 28, protocol: "WireGuard" },
  { id: "fi-hel-01", city: "Helsinki", country: "Finland", flag: "🇫🇮", endpoint: "hel1.nebulavpn.io:51820", serverPublicKey: "m9K2pL8vQ4wR7yT1nB6xZ3cV5fH8jK0mN2pQ4sW6yU8=", latencyMs: 21, protocol: "AmneziaWG" },
  { id: "nl-ams-01", city: "Amsterdam", country: "Netherlands", flag: "🇳🇱", endpoint: "ams1.nebulavpn.io:51820", serverPublicKey: "k7J4hG2fD9sA1qW3eR5tY7uI9oP0zX8cV6bN4mK2lJ0=", latencyMs: 32, protocol: "WireGuard" },
];

export interface GeneratedTunnel {
  deviceName: string;
  privateKey: string;
  publicKey: string;
  assignedIp: string;
  node: VpnNode;
  configText: string;
  createdAt: string;
}

export function generateWireGuardKeypair() {
  const pair = nacl.box.keyPair();
  return { privateKey: encodeBase64(pair.secretKey), publicKey: encodeBase64(pair.publicKey) };
}

export function buildClientConfig(params: { deviceName: string; node: VpnNode; assignedIp?: string }): GeneratedTunnel {
  const { privateKey, publicKey } = generateWireGuardKeypair();
  const assignedIp = params.assignedIp || "10.8.0.2/32";
  const configText = [
    "[Interface]",
    `# Device: ${params.deviceName}`,
    `PrivateKey = ${privateKey}`,
    `Address = ${assignedIp}`,
    "DNS = 1.1.1.1, 9.9.9.9",
    "",
    "[Peer]",
    `# Node: ${params.node.city}, ${params.node.country} (${params.node.protocol})`,
    `PublicKey = ${params.node.serverPublicKey}`,
    `Endpoint = ${params.node.endpoint}`,
    "AllowedIPs = 0.0.0.0/0, ::/0",
    "PersistentKeepalive = 25",
  ].join("\n");

  return { deviceName: params.deviceName, privateKey, publicKey, assignedIp, node: params.node, configText, createdAt: new Date().toISOString() };
}
