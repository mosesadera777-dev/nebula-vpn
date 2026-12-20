/** Builds share links understood by v2rayNG, Streisand, Hiddify, v2rayN, V2Box, FoXray, NekoBox… */

export interface VlessRealityParams {
  uuid: string;
  host: string;
  port: number;
  sni: string;
  publicKey: string;
  shortId: string;
  name: string;
  fingerprint?: string;
  flow?: string;
}

export function buildVlessLink(p: VlessRealityParams): string {
  const query = new URLSearchParams({
    encryption: "none",
    flow: p.flow ?? "xtls-rprx-vision",
    security: "reality",
    sni: p.sni,
    fp: p.fingerprint ?? "chrome",
    pbk: p.publicKey,
    sid: p.shortId,
    type: "tcp",
    headerType: "none",
  });
  const host = p.host.includes(":") && !p.host.startsWith("[") ? `[${p.host}]` : p.host;
  return `vless://${p.uuid}@${host}:${p.port}?${query.toString()}#${encodeURIComponent(p.name)}`;
}
