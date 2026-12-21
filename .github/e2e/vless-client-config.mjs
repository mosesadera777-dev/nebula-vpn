// Turns a vless:// share link into an Xray client config exposing a SOCKS5 proxy.
// Usage: node vless-client-config.mjs '<vless link>' [socksPort]
const link = new URL(process.argv[2]);
const q = link.searchParams;
const config = {
  log: { loglevel: "warning" },
  inbounds: [{ listen: "127.0.0.1", port: Number(process.argv[3] ?? 10808), protocol: "socks", settings: { udp: true } }],
  outbounds: [
    {
      protocol: "vless",
      settings: {
        vnext: [
          {
            address: link.hostname.replace(/^\[|\]$/g, ""),
            port: Number(link.port),
            users: [{ id: decodeURIComponent(link.username), encryption: q.get("encryption") ?? "none", flow: q.get("flow") ?? "" }],
          },
        ],
      },
      streamSettings: {
        network: q.get("type") ?? "tcp",
        security: "reality",
        realitySettings: { serverName: q.get("sni"), fingerprint: q.get("fp") ?? "chrome", publicKey: q.get("pbk"), shortId: q.get("sid") ?? "" },
      },
    },
  ],
};
process.stdout.write(`${JSON.stringify(config, null, 2)}\n`);
