import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  NodeService,
  StateStore,
  accountCounters,
  allocateIp,
  createRequestHandler,
  loadConfig,
  loadEnvFile,
  parseCidr,
  parseWgDump,
  parseXrayStats,
  periodKey,
  renderXrayConfig,
  rollover,
  signRequest,
  validateServeConfig,
} from "../node-agent/nebula-agent.mjs";
import { generateWireGuardKeypair } from "@/lib/wireguard";
import { FakeSystem } from "./helpers/fake-system";

const SECRET = "agent-test-secret-".padEnd(48, "x");

function makeConfig(stateFile: string) {
  return {
    ...loadConfig({}),
    secret: SECRET,
    nodeId: "test-1",
    publicHost: "203.0.113.7",
    wgPublicKey: generateWireGuardKeypair().publicKey,
    wgSubnet: "10.66.0.0/29",
    realityPrivateKey: "aGSYmMTnn-ZZYEhAKrkPOyIOqTVN3uk2y7DGmLv0ZGg",
    realityPublicKey: "Z84J2IelR9ch3k8VtlVhhs5ycBUlXA7wHBWcBrjqnAw",
    realityShortId: "6ba85179e30d4fc2",
    stateFile,
  };
}

describe("agent helpers", () => {
  it("parses CIDRs and allocates the first free host address", () => {
    expect(parseCidr("10.66.0.0/22")).toMatchObject({ prefix: 22, size: 1024, serverIp: "10.66.0.1" });
    expect(allocateIp("10.66.0.0/22", [])).toBe("10.66.0.2/32");
    expect(allocateIp("10.66.0.0/22", ["10.66.0.2/32", "10.66.0.3/32"])).toBe("10.66.0.4/32");
    expect(allocateIp("10.66.0.0/22", ["10.66.0.2/32", "10.66.0.4/32"])).toBe("10.66.0.3/32");
    // /29: .0 network, .1 server, .7 broadcast → .2-.6 usable
    expect(allocateIp("10.66.0.0/29", ["10.66.0.2", "10.66.0.3", "10.66.0.4", "10.66.0.5", "10.66.0.6"])).toBeNull();
    expect(allocateIp("10.66.0.0/22", Array.from({ length: 300 }, (_, i) => `10.66.${Math.floor((i + 2) / 256)}.${(i + 2) % 256}/32`))).toBe(
      "10.66.1.46/32",
    );
    expect(() => parseCidr("10.66.0.0/8")).toThrow();
    expect(() => parseCidr("300.1.1.1/24")).toThrow();
  });

  it("parses `wg show dump` output", () => {
    const dump = "PRIV\tPUB\t51820\toff\nPEER1\t(none)\t1.1.1.1:1\t10.66.0.2/32\t1700000000\t100\t200\t25\nPEER2\t(none)\t(none)\t10.66.0.3/32\t0\t0\t0\toff\n";
    const peers = parseWgDump(dump);
    expect(peers.get("PEER1")).toEqual({ latestHandshake: 1700000000, rx: 100, tx: 200 });
    expect(peers.size).toBe(2);
    expect(parseWgDump("").size).toBe(0);
  });

  it("parses Xray stats with string or numeric values", () => {
    const out = JSON.stringify({
      stat: [
        { name: "user>>>dev-a>>>traffic>>>uplink", value: "100" },
        { name: "user>>>dev-a>>>traffic>>>downlink", value: 400 },
        { name: "inbound>>>api>>>traffic>>>uplink", value: 9 },
        { name: "user>>>dev-b>>>traffic>>>downlink" },
      ],
    });
    const totals = parseXrayStats(out);
    expect(totals.get("dev-a")).toBe(500);
    expect(totals.get("dev-b")).toBe(0);
    expect(parseXrayStats("not json").size).toBe(0);
    expect(parseXrayStats("").size).toBe(0);
  });

  it("accounts counter deltas, including counter resets", () => {
    const d = { usedBytes: 0, lastCounter: 0 };
    accountCounters(d, 100, 50);
    accountCounters(d, 300, 100);
    expect(d.usedBytes).toBe(400);
    accountCounters(d, 10, 0); // interface restarted
    expect(d.usedBytes).toBe(410);
  });

  it("rolls usage over each calendar month", () => {
    const d = { period: "2026-11", usedBytes: 999, suspended: true };
    expect(rollover(d, new Date("2026-11-30T23:59:59Z"))).toBe(false);
    expect(rollover(d, new Date("2026-12-01T00:00:01Z"))).toBe(true);
    expect(d).toMatchObject({ period: "2026-12", usedBytes: 0, suspended: false });
    expect(periodKey(new Date("2027-01-05T00:00:00Z"))).toBe("2027-01");
  });

  it("renders a Reality config with only active VLESS clients and private-range blocking", () => {
    const cfg = makeConfig("/dev/null");
    const config = renderXrayConfig(cfg, [
      { id: "b", protocol: "vless", uuid: "u-b", suspended: false },
      { id: "a", protocol: "vless", uuid: "u-a", suspended: false },
      { id: "c", protocol: "vless", uuid: "u-c", suspended: true },
      { id: "d", protocol: "wireguard", publicKey: "k", suspended: false },
    ]);
    const inbound = config.inbounds[0];
    expect(inbound.port).toBe(443);
    expect(inbound.settings.clients.map((c: { email: string }) => c.email)).toEqual(["a", "b"]);
    expect(inbound.streamSettings.realitySettings).toMatchObject({
      dest: "dl.google.com:443",
      serverNames: ["dl.google.com"],
      shortIds: ["6ba85179e30d4fc2"],
    });
    expect(config.api.listen).toBe("127.0.0.1:10085");
    expect(config.routing.rules[0]).toMatchObject({ ip: ["geoip:private"], outboundTag: "block" });
  });

  it("loads env files and validates serve config", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nebula-env-"));
    const file = path.join(dir, "agent.env");
    fs.writeFileSync(file, '# comment\nNODE_ID=fra-1\nNODE_NAME="Frankfurt 1"\nCLIENT_DNS=9.9.9.9,149.112.112.112\nBAD LINE\n');
    const env = loadEnvFile(file);
    expect(env).toEqual({ NODE_ID: "fra-1", NODE_NAME: "Frankfurt 1", CLIENT_DNS: "9.9.9.9,149.112.112.112" });
    expect(loadConfig(env).clientDns).toEqual(["9.9.9.9", "149.112.112.112"]);
    expect(validateServeConfig(makeConfig(file))).toEqual([]);
    expect(validateServeConfig({ ...makeConfig(file), secret: "short" })).toContain("NODE_API_SECRET must be at least 32 characters");
  });
});

describe("NodeService", () => {
  let dir: string;
  let system: FakeSystem;
  let service: InstanceType<typeof NodeService>;
  let now: Date;
  const quiet = { info() {}, warn() {}, error() {} };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "nebula-agent-"));
    system = new FakeSystem();
    now = new Date("2026-12-20T12:00:00Z");
    const cfg = makeConfig(path.join(dir, "state.json"));
    service = new NodeService({ cfg, store: new StateStore(cfg.stateFile).load(), system, now: () => now, log: quiet });
  });

  it("provisions WireGuard peers idempotently with unique IPs and persists state", async () => {
    const id = crypto.randomUUID();
    const { publicKey } = generateWireGuardKeypair();
    const a = await service.provision(id, { protocol: "wireguard", publicKey, quotaBytes: 1000 });
    expect(a).toMatchObject({ protocol: "wireguard", assignedIp: "10.66.0.2/32", endpointHost: "203.0.113.7", endpointPort: 51820 });
    expect(await service.provision(id, { protocol: "wireguard", publicKey, quotaBytes: 1000 })).toEqual(a);
    expect(system.peers.get(publicKey)?.ip).toBe("10.66.0.2/32");

    const b = await service.provision(crypto.randomUUID(), { protocol: "wireguard", publicKey: generateWireGuardKeypair().publicKey });
    expect(b.assignedIp).toBe("10.66.0.3/32");

    const saved = JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8"));
    expect(Object.keys(saved.devices)).toHaveLength(2);
    expect(fs.statSync(path.join(dir, "state.json")).mode & 0o777).toBe(0o600);
  });

  it("rejects conflicting keys and invalid input", async () => {
    const id = crypto.randomUUID();
    const { publicKey } = generateWireGuardKeypair();
    await service.provision(id, { protocol: "wireguard", publicKey });
    await expect(service.provision(id, { protocol: "wireguard", publicKey: generateWireGuardKeypair().publicKey })).rejects.toMatchObject({ status: 409 });
    await expect(service.provision(crypto.randomUUID(), { protocol: "wireguard", publicKey })).rejects.toMatchObject({ status: 409 });
    await expect(service.provision("../../etc", { protocol: "wireguard", publicKey })).rejects.toMatchObject({ status: 400 });
    await expect(service.provision(crypto.randomUUID(), { protocol: "wireguard", publicKey: "x" })).rejects.toMatchObject({ status: 400 });
    await expect(service.provision(crypto.randomUUID(), { protocol: "ipsec" })).rejects.toMatchObject({ status: 400 });
    await expect(service.provision(crypto.randomUUID(), { protocol: "vless", uuid: crypto.randomUUID(), quotaBytes: -1 })).rejects.toMatchObject({
      status: 400,
    });
  });

  it("returns 507 when the address pool is exhausted and rolls back failed activations", async () => {
    for (let i = 0; i < 5; i++) await service.provision(crypto.randomUUID(), { protocol: "wireguard", publicKey: generateWireGuardKeypair().publicKey });
    await expect(service.provision(crypto.randomUUID(), { protocol: "wireguard", publicKey: generateWireGuardKeypair().publicKey })).rejects.toMatchObject({
      status: 507,
    });
    const id = (await service.list())[0].id;
    await service.revoke(id);
    system.failNextWg = true;
    await expect(service.provision(crypto.randomUUID(), { protocol: "wireguard", publicKey: generateWireGuardKeypair().publicKey })).rejects.toThrow("wg failed");
    expect(service.list()).toHaveLength(4);
  });

  it("provisions and revokes VLESS clients through Xray", async () => {
    const id = crypto.randomUUID();
    const uuid = crypto.randomUUID();
    const client = await service.provision(id, { protocol: "vless", uuid });
    expect(client).toMatchObject({ protocol: "vless", uuid, port: 443, sni: "dl.google.com", shortId: "6ba85179e30d4fc2" });
    expect(system.xrayClients.has(id)).toBe(true);
    expect(JSON.stringify(system.xrayConfig)).toContain(uuid);

    expect(await service.revoke(id)).toEqual({ removed: true });
    expect(system.xrayClients.has(id)).toBe(false);
    expect(JSON.stringify(system.xrayConfig)).not.toContain(uuid);
    await expect(service.revoke(id)).rejects.toMatchObject({ status: 404 });
  });

  it("meters usage, suspends over-quota devices and re-enables them next month", async () => {
    const wgId = crypto.randomUUID();
    const { publicKey } = generateWireGuardKeypair();
    await service.provision(wgId, { protocol: "wireguard", publicKey, quotaBytes: 1000 });
    const vId = crypto.randomUUID();
    await service.provision(vId, { protocol: "vless", uuid: crypto.randomUUID(), quotaBytes: 1000 });

    system.peers.get(publicKey)!.rx = 300;
    system.peers.get(publicKey)!.tx = 200;
    system.xrayTraffic.set(vId, 400);
    await service.pollUsage();
    expect(service.usage([wgId, vId])).toMatchObject({
      [wgId]: { usedBytes: 500, suspended: false },
      [vId]: { usedBytes: 400, suspended: false },
    });

    system.peers.get(publicKey)!.rx = 900;
    system.xrayTraffic.set(vId, 700);
    await service.pollUsage();
    expect(service.usage([wgId])[wgId]).toMatchObject({ usedBytes: 1100, suspended: true });
    expect(service.usage([vId])[vId]).toMatchObject({ usedBytes: 1100, suspended: true });
    expect(system.peers.has(publicKey)).toBe(false);
    expect(system.xrayClients.has(vId)).toBe(false);

    now = new Date("2027-01-01T00:05:00Z");
    await service.pollUsage();
    expect(service.usage([wgId, vId])).toMatchObject({
      [wgId]: { usedBytes: 0, suspended: false, period: "2027-01" },
      [vId]: { usedBytes: 0, suspended: false, period: "2027-01" },
    });
    expect(system.peers.has(publicKey)).toBe(true);
    expect(system.xrayClients.has(vId)).toBe(true);
  });

  it("re-syncs WireGuard from state on start-up and removes unknown peers", async () => {
    const { publicKey } = generateWireGuardKeypair();
    await service.provision(crypto.randomUUID(), { protocol: "wireguard", publicKey });
    system.peers.clear();
    system.peers.set("STRAY", { ip: "10.66.0.9/32", rx: 0, tx: 0 });
    await service.syncAll();
    expect([...system.peers.keys()]).toEqual([publicKey]);
  });

  it("serialises concurrent provisioning so IPs never collide", async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () => service.provision(crypto.randomUUID(), { protocol: "wireguard", publicKey: generateWireGuardKeypair().publicKey })),
    );
    expect(new Set(results.map((r) => r.assignedIp)).size).toBe(5);
  });
});

describe("agent HTTP API", () => {
  let server: http.Server;
  let base: string;
  let system: FakeSystem;

  beforeAll(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nebula-http-"));
    const cfg = makeConfig(path.join(dir, "state.json"));
    system = new FakeSystem();
    const quiet = { info() {}, warn() {}, error() {} };
    const service = new NodeService({ cfg, store: new StateStore(cfg.stateFile), system, log: quiet });
    server = http.createServer(createRequestHandler(service, cfg, { log: quiet }));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const call = (method: string, p: string, body?: unknown, sign = true) => {
    const raw = body === undefined ? "" : JSON.stringify(body);
    return fetch(`${base}${p}`, {
      method,
      headers: { "content-type": "application/json", ...(sign ? signRequest(SECRET, method, p, raw) : {}) },
      body: body === undefined ? undefined : raw,
    });
  };

  it("serves a public CORS-enabled health check", async () => {
    const res = await fetch(`${base}/healthz`);
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(await res.json()).toMatchObject({ ok: true, nodeId: "test-1" });
  });

  it("rejects unsigned, mis-signed and replayed requests", async () => {
    expect((await call("GET", "/v1/status", undefined, false)).status).toBe(401);
    const headers = signRequest("wrong-secret".padEnd(48, "y"), "GET", "/v1/status", "");
    expect((await fetch(`${base}/v1/status`, { headers })).status).toBe(401);
    const good = signRequest(SECRET, "GET", "/v1/status", "");
    expect((await fetch(`${base}/v1/status`, { headers: good })).status).toBe(200);
    expect((await fetch(`${base}/v1/status`, { headers: good })).status).toBe(401);
  });

  it("provisions, reports usage for and revokes a device", async () => {
    const id = crypto.randomUUID();
    const { publicKey } = generateWireGuardKeypair();
    const put = await call("PUT", `/v1/devices/${id}`, { protocol: "wireguard", publicKey, quotaBytes: 5000 });
    expect(put.status).toBe(200);
    expect((await put.json()).client.assignedIp).toMatch(/^10\.66\.0\.\d\/32$/);

    const usage = await call("GET", `/v1/devices?ids=${encodeURIComponent(`${id},${crypto.randomUUID()}`)}`);
    expect((await usage.json()).devices).toEqual({ [id]: { usedBytes: 0, quotaBytes: 5000, suspended: false, period: expect.any(String) } });

    expect((await call("DELETE", `/v1/devices/${id}`)).status).toBe(200);
    expect((await call("DELETE", `/v1/devices/${id}`)).status).toBe(404);
  });

  it("returns 400 for malformed JSON and 413 for oversized bodies", async () => {
    const p = `/v1/devices/${crypto.randomUUID()}`;
    const raw = "{nope";
    expect((await fetch(`${base}${p}`, { method: "PUT", headers: signRequest(SECRET, "PUT", p, raw), body: raw })).status).toBe(400);
    const big = JSON.stringify({ pad: "x".repeat(20_000) });
    const res = await fetch(`${base}${p}`, { method: "PUT", headers: signRequest(SECRET, "PUT", p, big), body: big }).catch(() => null);
    expect(res === null || res.status === 413).toBe(true);
  });

  it("returns 404 for unknown routes", async () => {
    expect((await call("GET", "/v1/nope")).status).toBe(404);
  });
});
