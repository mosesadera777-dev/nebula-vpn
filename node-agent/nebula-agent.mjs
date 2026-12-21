#!/usr/bin/env node
// NebulaVPN node agent — zero-dependency (Node.js >= 18) control agent for a VPN node.
//
//  * Manages WireGuard peers (`wg set`) and Xray VLESS+Reality clients (config + gRPC API).
//  * Exposes a small HTTPS API (behind Caddy or a Cloudflare Tunnel) authenticated with
//    HMAC-SHA256 request signatures derived from NODE_API_SECRET. The secret never crosses the wire.
//  * Tracks per-device monthly data usage and suspends devices that exceed their quota.
//  * Doubles as an admin CLI: `nebula-node help`.
//
// The node's state file (/var/lib/nebula-agent/state.json) is the source of truth for which
// peers exist on this node; on start-up the agent re-applies it to WireGuard and Xray.

import { execFile as execFileCb } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFile = promisify(execFileCb);

export const VERSION = "1.0.0";
export const SIGNATURE_MAX_SKEW_SECONDS = 300;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const WG_KEY_RE = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw480]=$/;
const MAX_BODY_BYTES = 16 * 1024;
const MAX_QUOTA_BYTES = Number.MAX_SAFE_INTEGER;

// ---------------------------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------------------------

/**
 * @param {string} file
 * @returns {Record<string, string>}
 */
export function loadEnvFile(file) {
  /** @type {Record<string, string>} */
  const out = {};
  if (!file || !fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trimStart().startsWith("#")) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

/** @param {Record<string, string | undefined>} [env] */
export function loadConfig(env = process.env) {
  const bool = (v, d) => (v === undefined || v === "" ? d : !["0", "false", "no", "off"].includes(String(v).toLowerCase()));
  const int = (v, d) => {
    const n = Number(v);
    return v === undefined || v === "" || !Number.isInteger(n) ? d : n;
  };
  const [listenHost, listenPort] = (env.AGENT_LISTEN || "127.0.0.1:7070").split(/:(?=\d+$)/);
  const cfg = {
    secret: env.NODE_API_SECRET || "",
    nodeId: env.NODE_ID || os.hostname().toLowerCase().replace(/[^a-z0-9-]/g, "-"),
    nodeName: env.NODE_NAME || env.NODE_ID || os.hostname(),
    nodeCity: env.NODE_CITY || "",
    nodeCountryCode: (env.NODE_COUNTRY_CODE || "").toUpperCase(),
    publicHost: env.PUBLIC_HOST || "",
    agentPublicUrl: (env.AGENT_PUBLIC_URL || "").replace(/\/+$/, ""),
    controlPlaneUrl: (env.CONTROL_PLANE_URL || "").replace(/\/+$/, ""),
    listenHost: listenHost || "127.0.0.1",
    listenPort: int(listenPort, 7070),
    wgInterface: env.WG_INTERFACE || "wg0",
    wgPort: int(env.WG_PORT, 51820),
    wgSubnet: env.WG_SUBNET || "10.66.0.0/22",
    wgPublicKeyFile: env.WG_PUBLIC_KEY_FILE || "/etc/wireguard/server_public.key",
    wgPublicKey: env.WG_PUBLIC_KEY || "",
    xrayEnabled: bool(env.XRAY_ENABLED, true),
    xrayBin: env.XRAY_BIN || "/usr/local/bin/xray",
    xrayConfig: env.XRAY_CONFIG || "/usr/local/etc/xray/config.json",
    xrayApi: env.XRAY_API || "127.0.0.1:10085",
    xrayTag: env.XRAY_INBOUND_TAG || "vless-reality",
    xrayService: env.XRAY_SERVICE || "xray",
    vlessPort: int(env.VLESS_PORT, 443),
    realityPrivateKey: env.REALITY_PRIVATE_KEY || "",
    realityPublicKey: env.REALITY_PUBLIC_KEY || "",
    realityShortId: env.REALITY_SHORT_ID || "",
    realitySni: env.REALITY_SNI || "dl.google.com",
    realityDest: env.REALITY_DEST || "",
    stateFile: env.STATE_FILE || "/var/lib/nebula-agent/state.json",
    usagePollSeconds: int(env.USAGE_POLL_SECONDS, 60),
    clientDns: (env.CLIENT_DNS || "1.1.1.1, 1.0.0.1").split(/[,\s]+/).filter(Boolean),
  };
  if (!cfg.realityDest) cfg.realityDest = `${cfg.realitySni}:443`;
  if (!cfg.wgPublicKey && fs.existsSync(cfg.wgPublicKeyFile)) {
    cfg.wgPublicKey = fs.readFileSync(cfg.wgPublicKeyFile, "utf8").trim();
  }
  return cfg;
}

export function validateServeConfig(cfg) {
  const errors = [];
  if (cfg.secret.length < 32) errors.push("NODE_API_SECRET must be at least 32 characters");
  if (!cfg.publicHost) errors.push("PUBLIC_HOST is required");
  if (!WG_KEY_RE.test(cfg.wgPublicKey)) errors.push("WireGuard server public key missing/invalid");
  parseCidr(cfg.wgSubnet);
  if (cfg.xrayEnabled) {
    if (!cfg.realityPublicKey || !cfg.realityPrivateKey) errors.push("REALITY_PUBLIC_KEY/REALITY_PRIVATE_KEY required when XRAY_ENABLED");
    if (!/^([0-9a-f]{2}){1,8}$/.test(cfg.realityShortId)) errors.push("REALITY_SHORT_ID must be 2-16 hex chars");
  }
  return errors;
}

// ---------------------------------------------------------------------------------------------
// HMAC request signing (mirrors src/lib/signing.ts)
// ---------------------------------------------------------------------------------------------

const sha256Hex = (data) => crypto.createHash("sha256").update(data).digest("hex");

export function canonicalString(ts, nonce, method, pathWithQuery, body) {
  return `${ts}\n${nonce}\n${method.toUpperCase()}\n${pathWithQuery}\n${sha256Hex(body)}`;
}

export function signRequest(secret, method, pathWithQuery, body = "", now = Date.now()) {
  const ts = String(Math.floor(now / 1000));
  const nonce = crypto.randomBytes(16).toString("hex");
  const sig = crypto.createHmac("sha256", secret).update(canonicalString(ts, nonce, method, pathWithQuery, body)).digest("hex");
  return { "x-nebula-timestamp": ts, "x-nebula-nonce": nonce, "x-nebula-signature": `v1=${sig}` };
}

export class NonceCache {
  constructor(ttlMs = SIGNATURE_MAX_SKEW_SECONDS * 2 * 1000, max = 50_000) {
    this.ttlMs = ttlMs;
    this.max = max;
    this.map = new Map();
  }
  /** Returns false if the nonce was already used. */
  use(nonce, now = Date.now()) {
    if (this.map.size >= this.max) {
      for (const [k, exp] of this.map) if (exp <= now) this.map.delete(k);
      if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value);
    }
    const exp = this.map.get(nonce);
    if (exp && exp > now) return false;
    this.map.set(nonce, now + this.ttlMs);
    return true;
  }
}

export function verifySignature(secret, headers, method, pathWithQuery, body, nonces, now = Date.now()) {
  const ts = String(headers["x-nebula-timestamp"] ?? "");
  const nonce = String(headers["x-nebula-nonce"] ?? "");
  const sig = String(headers["x-nebula-signature"] ?? "");
  if (!/^\d{1,12}$/.test(ts) || !/^[0-9a-f]{32}$/.test(nonce) || !/^v1=[0-9a-f]{64}$/.test(sig)) {
    return { ok: false, reason: "missing or malformed signature headers" };
  }
  if (Math.abs(Math.floor(now / 1000) - Number(ts)) > SIGNATURE_MAX_SKEW_SECONDS) {
    return { ok: false, reason: "timestamp outside allowed window" };
  }
  const expected = Buffer.from(
    `v1=${crypto.createHmac("sha256", secret).update(canonicalString(ts, nonce, method, pathWithQuery, body)).digest("hex")}`,
  );
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return { ok: false, reason: "bad signature" };
  if (nonces && !nonces.use(nonce, now)) return { ok: false, reason: "replayed nonce" };
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// IP allocation
// ---------------------------------------------------------------------------------------------

export const ipToInt = (ip) => ip.split(".").reduce((acc, o) => (acc << 8) + Number(o), 0) >>> 0;
export const intToIp = (n) => [24, 16, 8, 0].map((s) => (n >>> s) & 255).join(".");

export function parseCidr(cidr) {
  const m = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(cidr);
  if (!m || m[1].split(".").some((o) => Number(o) > 255)) throw new Error(`invalid CIDR: ${cidr}`);
  const prefix = Number(m[2]);
  if (prefix < 16 || prefix > 29) throw new Error("WG_SUBNET prefix must be between /16 and /29");
  const size = 2 ** (32 - prefix);
  const network = (ipToInt(m[1]) & ~(size - 1)) >>> 0;
  return { network, prefix, size, serverIp: intToIp(network + 1) };
}

/** First free host address in the subnet (skipping network, the server's .1 and broadcast). */
export function allocateIp(cidr, usedIps) {
  const { network, size } = parseCidr(cidr);
  const used = new Set([...usedIps].map((ip) => ip.replace(/\/32$/, "")));
  for (let i = 2; i < size - 1; i++) {
    const ip = intToIp(network + i);
    if (!used.has(ip)) return `${ip}/32`;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Usage accounting
// ---------------------------------------------------------------------------------------------

export const periodKey = (date) => `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;

/** `wg show <if> dump` → Map(publicKey → { rx, tx, latestHandshake }). */
export function parseWgDump(text) {
  const peers = new Map();
  const lines = text.trim().split("\n").filter(Boolean);
  for (const line of lines.slice(1)) {
    const f = line.split("\t");
    if (f.length < 8) continue;
    peers.set(f[0], { latestHandshake: Number(f[4]) || 0, rx: Number(f[5]) || 0, tx: Number(f[6]) || 0 });
  }
  return peers;
}

/** `xray api statsquery` JSON → Map(email → bytes) summing uplink + downlink. */
export function parseXrayStats(output) {
  const totals = new Map();
  let data;
  try {
    data = typeof output === "string" ? JSON.parse(output || "{}") : output;
  } catch {
    return totals;
  }
  for (const s of data?.stat ?? []) {
    const m = /^user>>>(.+)>>>traffic>>>(uplink|downlink)$/.exec(s.name ?? "");
    if (!m) continue;
    totals.set(m[1], (totals.get(m[1]) ?? 0) + (Number(s.value) || 0));
  }
  return totals;
}

/** Adds the delta between the last seen WireGuard counters and the current ones (handles resets). */
export function accountCounters(device, rx, tx) {
  const total = rx + tx;
  const last = device.lastCounter ?? 0;
  const delta = total >= last ? total - last : total;
  device.lastCounter = total;
  device.usedBytes = (device.usedBytes ?? 0) + delta;
  return delta;
}

/** Resets usage at the start of each calendar month (UTC). Returns true if the period changed. */
export function rollover(device, now) {
  const key = periodKey(now);
  if (device.period === key) return false;
  device.period = key;
  device.usedBytes = 0;
  device.suspended = false;
  return true;
}

export const overQuota = (d) => d.quotaBytes > 0 && d.usedBytes >= d.quotaBytes;

// ---------------------------------------------------------------------------------------------
// Xray configuration
// ---------------------------------------------------------------------------------------------

export function renderXrayConfig(cfg, devices) {
  const clients = devices
    .filter((d) => d.protocol === "vless" && !d.suspended)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((d) => ({ id: d.uuid, email: d.id, flow: "xtls-rprx-vision", level: 0 }));
  return {
    log: { loglevel: "warning", access: "none" },
    api: { tag: "api", listen: cfg.xrayApi, services: ["HandlerService", "StatsService"] },
    stats: {},
    policy: {
      levels: { 0: { statsUserUplink: true, statsUserDownlink: true, handshake: 4, connIdle: 300 } },
      system: { statsInboundUplink: false, statsInboundDownlink: false },
    },
    inbounds: [
      {
        tag: cfg.xrayTag,
        listen: "0.0.0.0",
        port: cfg.vlessPort,
        protocol: "vless",
        settings: { clients, decryption: "none" },
        streamSettings: {
          network: "tcp",
          security: "reality",
          realitySettings: {
            show: false,
            dest: cfg.realityDest,
            xver: 0,
            serverNames: [cfg.realitySni],
            privateKey: cfg.realityPrivateKey,
            shortIds: [cfg.realityShortId],
          },
        },
        sniffing: { enabled: true, destOverride: ["http", "tls", "quic"], routeOnly: true },
      },
    ],
    outbounds: [
      { protocol: "freedom", tag: "direct" },
      { protocol: "blackhole", tag: "block" },
    ],
    routing: {
      domainStrategy: "IPIfNonMatch",
      rules: [
        // Never let clients reach the node's private network or the cloud metadata service.
        { type: "field", ip: ["geoip:private"], outboundTag: "block" },
        { type: "field", protocol: ["bittorrent"], outboundTag: "block" },
      ],
    },
  };
}

// ---------------------------------------------------------------------------------------------
// State store
// ---------------------------------------------------------------------------------------------

export function writeFileAtomic(file, data, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let owner = null;
  try {
    const st = fs.statSync(file);
    owner = { uid: st.uid, gid: st.gid, mode: st.mode & 0o777 };
  } catch {
    /* new file */
  }
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, data, { mode: owner?.mode ?? mode });
  if (owner && typeof process.getuid === "function" && process.getuid() === 0) fs.chownSync(tmp, owner.uid, owner.gid);
  fs.renameSync(tmp, file);
}

export class StateStore {
  constructor(file) {
    this.file = file;
    this.state = { version: 1, devices: {} };
  }
  load() {
    if (fs.existsSync(this.file)) {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      if (parsed && typeof parsed.devices === "object") this.state = parsed;
    }
    return this;
  }
  save() {
    writeFileAtomic(this.file, JSON.stringify(this.state, null, 2));
  }
  get devices() {
    return Object.values(this.state.devices);
  }
  get(id) {
    return this.state.devices[id] ?? null;
  }
  put(device) {
    this.state.devices[device.id] = device;
  }
  remove(id) {
    delete this.state.devices[id];
  }
}

// ---------------------------------------------------------------------------------------------
// System adapter (the only part that touches wg / xray / systemd)
// ---------------------------------------------------------------------------------------------

export function makeSystem(cfg, log = console) {
  const run = (cmd, args, opts = {}) => execFile(cmd, args, { timeout: 15_000, maxBuffer: 8 * 1024 * 1024, ...opts });
  return {
    async wgSetPeer(publicKey, allowedIp) {
      await run("wg", ["set", cfg.wgInterface, "peer", publicKey, "allowed-ips", allowedIp]);
    },
    async wgRemovePeer(publicKey) {
      await run("wg", ["set", cfg.wgInterface, "peer", publicKey, "remove"]);
    },
    async wgDump() {
      return (await run("wg", ["show", cfg.wgInterface, "dump"])).stdout;
    },
    async xrayWriteConfig(config) {
      const next = `${JSON.stringify(config, null, 2)}\n`;
      const current = fs.existsSync(cfg.xrayConfig) ? fs.readFileSync(cfg.xrayConfig, "utf8") : null;
      if (current === next) return false;
      writeFileAtomic(cfg.xrayConfig, next, 0o640);
      return true;
    },
    /** Hot-add a client through Xray's API; falls back to a restart if the API is unavailable. */
    async xrayAddClient(client) {
      const tmp = path.join(os.tmpdir(), `nebula-adu-${crypto.randomBytes(6).toString("hex")}.json`);
      const inbound = { inbounds: [{ tag: cfg.xrayTag, protocol: "vless", port: cfg.vlessPort, settings: { clients: [client], decryption: "none" } }] };
      try {
        fs.writeFileSync(tmp, JSON.stringify(inbound), { mode: 0o600 });
        await run(cfg.xrayBin, ["api", "adu", `--server=${cfg.xrayApi}`, tmp]);
      } catch (err) {
        log.warn?.(`xray api adu failed (${err.message.split("\n")[0]}); restarting xray`);
        await this.xrayRestart();
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    },
    async xrayRemoveClient(email) {
      try {
        await run(cfg.xrayBin, ["api", "rmu", `--server=${cfg.xrayApi}`, `-tag=${cfg.xrayTag}`, email]);
      } catch (err) {
        log.warn?.(`xray api rmu failed (${err.message.split("\n")[0]}); restarting xray`);
        await this.xrayRestart();
      }
    },
    async xrayRestart() {
      await run("systemctl", ["restart", cfg.xrayService]);
    },
    async xrayStats() {
      return (await run(cfg.xrayBin, ["api", "statsquery", `--server=${cfg.xrayApi}`, "-pattern", "user>>>", "-reset"])).stdout;
    },
    async isActive(unit) {
      try {
        return (await run("systemctl", ["is-active", unit])).stdout.trim() === "active";
      } catch {
        return false;
      }
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Node service (business logic, fully testable with a fake system adapter)
// ---------------------------------------------------------------------------------------------

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * @typedef {ReturnType<typeof loadConfig>} AgentConfig
 * @typedef {Partial<Pick<Console, "info" | "warn" | "error">>} Logger
 * @typedef {{ usedBytes: number, quotaBytes: number, suspended: boolean, period: string }} DeviceUsage
 */

export class NodeService {
  /**
   * @param {{ cfg: AgentConfig, store: StateStore, system: ReturnType<typeof makeSystem> | Record<string, any>, now?: () => Date, log?: Logger }} opts
   */
  constructor({ cfg, store, system, now = () => new Date(), log = console }) {
    this.cfg = cfg;
    this.store = store;
    this.system = system;
    this.now = now;
    this.log = log;
    this.queue = Promise.resolve();
    this.startedAt = Date.now();
  }

  /**
   * Serialises every mutation so concurrent requests cannot race on IPs or config files.
   * @template T
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  exclusive(fn) {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  clientParams(d) {
    if (d.protocol === "wireguard") {
      return {
        protocol: "wireguard",
        assignedIp: d.ip,
        serverPublicKey: this.cfg.wgPublicKey,
        endpointHost: this.cfg.publicHost,
        endpointPort: this.cfg.wgPort,
        dns: this.cfg.clientDns,
      };
    }
    return {
      protocol: "vless",
      uuid: d.uuid,
      host: this.cfg.publicHost,
      port: this.cfg.vlessPort,
      sni: this.cfg.realitySni,
      publicKey: this.cfg.realityPublicKey,
      shortId: this.cfg.realityShortId,
      flow: "xtls-rprx-vision",
    };
  }

  /** Writes the Xray config from state; resolves to true if the file content changed. */
  async applyXray() {
    return this.system.xrayWriteConfig(renderXrayConfig(this.cfg, this.store.devices));
  }

  async activate(d) {
    if (d.protocol === "wireguard") await this.system.wgSetPeer(d.publicKey, d.ip);
    else {
      await this.applyXray();
      await this.system.xrayAddClient({ id: d.uuid, email: d.id, flow: "xtls-rprx-vision", level: 0 });
    }
  }

  async deactivate(d) {
    if (d.protocol === "wireguard") await this.system.wgRemovePeer(d.publicKey);
    else {
      await this.applyXray();
      await this.system.xrayRemoveClient(d.id);
    }
  }

  /**
   * @param {string} id
   * @param {any} body
   * @returns {Promise<Record<string, any>>}
   */
  provision(id, body) {
    return this.exclusive(async () => {
      if (!UUID_RE.test(id)) throw new HttpError(400, "invalid device id");
      if (!body || typeof body !== "object") throw new HttpError(400, "body must be an object");
      const quotaBytes = body.quotaBytes ?? 0;
      if (!Number.isSafeInteger(quotaBytes) || quotaBytes < 0 || quotaBytes > MAX_QUOTA_BYTES) {
        throw new HttpError(400, "invalid quotaBytes");
      }
      const existing = this.store.get(id);
      if (body.protocol === "wireguard") {
        if (!WG_KEY_RE.test(body.publicKey ?? "")) throw new HttpError(400, "invalid publicKey");
        if (existing) {
          if (existing.protocol !== "wireguard" || existing.publicKey !== body.publicKey) throw new HttpError(409, "device exists with different key");
          return this.clientParams(existing);
        }
        if (this.store.devices.some((d) => d.publicKey === body.publicKey)) throw new HttpError(409, "publicKey already in use");
        const ip = allocateIp(this.cfg.wgSubnet, this.store.devices.filter((d) => d.ip).map((d) => d.ip));
        if (!ip) throw new HttpError(507, "address pool exhausted");
        const device = this.newDevice(id, "wireguard", quotaBytes, { publicKey: body.publicKey, ip });
        return this.commit(device);
      }
      if (body.protocol === "vless") {
        if (!this.cfg.xrayEnabled) throw new HttpError(400, "VLESS is not enabled on this node");
        if (!UUID_RE.test(body.uuid ?? "")) throw new HttpError(400, "invalid uuid");
        if (existing) {
          if (existing.protocol !== "vless" || existing.uuid !== body.uuid) throw new HttpError(409, "device exists with different uuid");
          return this.clientParams(existing);
        }
        if (this.store.devices.some((d) => d.uuid === body.uuid)) throw new HttpError(409, "uuid already in use");
        return this.commit(this.newDevice(id, "vless", quotaBytes, { uuid: body.uuid.toLowerCase() }));
      }
      throw new HttpError(400, "protocol must be wireguard or vless");
    });
  }

  newDevice(id, protocol, quotaBytes, extra) {
    const now = this.now();
    return { id, protocol, quotaBytes, usedBytes: 0, lastCounter: 0, period: periodKey(now), suspended: false, createdAt: now.toISOString(), ...extra };
  }

  async commit(device) {
    this.store.put(device);
    try {
      await this.activate(device);
    } catch (err) {
      this.store.remove(device.id);
      if (device.protocol === "vless") await this.applyXray().catch(() => {});
      throw err;
    }
    this.store.save();
    return this.clientParams(device);
  }

  revoke(id) {
    return this.exclusive(async () => {
      if (!UUID_RE.test(id)) throw new HttpError(400, "invalid device id");
      const device = this.store.get(id);
      if (!device) throw new HttpError(404, "device not found");
      this.store.remove(id);
      try {
        if (!device.suspended) await this.deactivate(device);
        else if (device.protocol === "vless") await this.applyXray();
      } catch (err) {
        this.store.put(device);
        throw err;
      }
      this.store.save();
      return { removed: true };
    });
  }

  /**
   * @param {string[]} ids
   * @returns {Record<string, DeviceUsage>}
   */
  usage(ids) {
    /** @type {Record<string, DeviceUsage>} */
    const out = {};
    for (const id of ids) {
      const d = this.store.get(id);
      if (d) out[id] = { usedBytes: d.usedBytes, quotaBytes: d.quotaBytes, suspended: d.suspended, period: d.period };
    }
    return out;
  }

  list() {
    return this.store.devices.map((d) => ({
      id: d.id,
      protocol: d.protocol,
      ip: d.ip ?? null,
      label: d.label ?? null,
      usedBytes: d.usedBytes,
      quotaBytes: d.quotaBytes,
      suspended: d.suspended,
      createdAt: d.createdAt,
    }));
  }

  async status() {
    let wgUp = false;
    let peers = 0;
    try {
      peers = parseWgDump(await this.system.wgDump()).size;
      wgUp = true;
    } catch {
      wgUp = false;
    }
    const xrayActive = this.cfg.xrayEnabled ? await this.system.isActive(this.cfg.xrayService) : false;
    return {
      ok: wgUp && (!this.cfg.xrayEnabled || xrayActive),
      version: VERSION,
      nodeId: this.cfg.nodeId,
      uptimeSeconds: Math.round(os.uptime()),
      load: os.loadavg().map((n) => Math.round(n * 100) / 100),
      memory: { totalBytes: os.totalmem(), freeBytes: os.freemem() },
      wireguard: { up: wgUp, peers },
      xray: { enabled: this.cfg.xrayEnabled, active: xrayActive },
      devices: this.store.devices.length,
    };
  }

  /** Re-applies the state file to WireGuard and Xray (start-up and recovery). */
  syncAll() {
    return this.exclusive(async () => {
      const now = this.now();
      for (const d of this.store.devices) rollover(d, now);
      const wanted = new Map(this.store.devices.filter((d) => d.protocol === "wireguard" && !d.suspended).map((d) => [d.publicKey, d]));
      const present = parseWgDump(await this.system.wgDump());
      for (const key of present.keys()) if (!wanted.has(key)) await this.system.wgRemovePeer(key);
      for (const d of wanted.values()) {
        await this.system.wgSetPeer(d.publicKey, d.ip);
        d.lastCounter = (present.get(d.publicKey)?.rx ?? 0) + (present.get(d.publicKey)?.tx ?? 0);
      }
      if (this.cfg.xrayEnabled && (await this.applyXray())) await this.system.xrayRestart();
      this.store.save();
    });
  }

  /** Samples traffic counters, enforces quotas and handles monthly roll-over. */
  pollUsage() {
    return this.exclusive(async () => {
      const now = this.now();
      const wg = parseWgDump(await this.system.wgDump().catch(() => ""));
      const xray = this.cfg.xrayEnabled ? parseXrayStats(await this.system.xrayStats().catch(() => "")) : new Map();
      const toResume = [];
      const toSuspend = [];

      for (const d of this.store.devices) {
        const wasSuspended = d.suspended;
        if (rollover(d, now) && wasSuspended) {
          // A re-added WireGuard peer starts counting from zero again.
          if (d.protocol === "wireguard") d.lastCounter = 0;
          toResume.push(d);
          continue;
        }
        if (d.suspended) continue;
        if (d.protocol === "wireguard") {
          const c = wg.get(d.publicKey);
          if (c) accountCounters(d, c.rx, c.tx);
        } else {
          d.usedBytes += xray.get(d.id) ?? 0;
        }
        if (overQuota(d)) {
          d.suspended = true;
          toSuspend.push(d);
        }
      }

      for (const d of toSuspend) {
        this.log.info?.(`device ${d.id} reached its monthly quota; suspended until next month`);
        await this.deactivate(d).catch((e) => this.log.error?.(`suspend ${d.id}: ${e.message}`));
      }
      for (const d of toResume) {
        this.log.info?.(`device ${d.id} re-enabled for ${d.period}`);
        await this.activate(d).catch((e) => this.log.error?.(`resume ${d.id}: ${e.message}`));
      }
      this.store.save();
    });
  }
}

// ---------------------------------------------------------------------------------------------
// HTTP API
// ---------------------------------------------------------------------------------------------

const SECURITY_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

function send(res, status, data, extra = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...extra });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        reject(new HttpError(413, "body too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/**
 * @param {NodeService} service
 * @param {AgentConfig} cfg
 * @param {{ nonces?: NonceCache, now?: () => number, log?: Logger }} [opts]
 */
export function createRequestHandler(service, cfg, { nonces = new NonceCache(), now = () => Date.now(), log = console } = {}) {
  const failures = new Map(); // ip → { count, resetAt }
  const remoteIp = (req) =>
    // Only trust X-Forwarded-For when the socket peer is the local reverse proxy.
    ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress)
      ? String(req.headers["x-forwarded-for"] ?? "127.0.0.1").split(",")[0].trim()
      : req.socket.remoteAddress;

  return async (req, res) => {
    const url = new URL(req.url, "http://agent.local");
    try {
      if (url.pathname === "/healthz" && (req.method === "GET" || req.method === "HEAD")) {
        return send(res, 200, { ok: true, nodeId: cfg.nodeId, version: VERSION }, { "access-control-allow-origin": "*", "timing-allow-origin": "*" });
      }
      if (url.pathname === "/healthz" && req.method === "OPTIONS") {
        res.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, HEAD", "access-control-max-age": "86400" });
        return res.end();
      }

      const ip = remoteIp(req);
      const f = failures.get(ip);
      if (f && f.resetAt > now() && f.count >= 20) return send(res, 429, { error: "too many failed requests" }, { "retry-after": "60" });

      const body = req.method === "GET" || req.method === "HEAD" ? "" : await readBody(req);
      const verdict = verifySignature(cfg.secret, req.headers, req.method, req.url, body, nonces, now());
      if (!verdict.ok) {
        const cur = f && f.resetAt > now() ? f : { count: 0, resetAt: now() + 60_000 };
        cur.count += 1;
        failures.set(ip, cur);
        if (failures.size > 10_000) failures.clear();
        log.warn?.(`rejected request from ${ip}: ${verdict.reason}`);
        return send(res, 401, { error: "unauthorized" });
      }

      if (req.method === "GET" && url.pathname === "/v1/status") return send(res, 200, await service.status());

      if (req.method === "GET" && url.pathname === "/v1/devices") {
        const ids = (url.searchParams.get("ids") ?? "").split(",").filter(Boolean);
        if (ids.length > 200) throw new HttpError(400, "too many ids");
        return send(res, 200, { devices: ids.length ? service.usage(ids) : Object.fromEntries(service.list().map((d) => [d.id, d])) });
      }

      const m = /^\/v1\/devices\/([^/]+)$/.exec(url.pathname);
      if (m && req.method === "PUT") {
        let parsed;
        try {
          parsed = JSON.parse(body || "null");
        } catch {
          throw new HttpError(400, "malformed JSON");
        }
        return send(res, 200, { client: await service.provision(m[1], parsed) });
      }
      if (m && req.method === "DELETE") return send(res, 200, await service.revoke(m[1]));

      return send(res, 404, { error: "not found" });
    } catch (err) {
      if (err instanceof HttpError) return send(res, err.status, { error: err.message });
      log.error?.(`request failed: ${err.stack ?? err}`);
      return send(res, 500, { error: "internal error" });
    }
  };
}

// ---------------------------------------------------------------------------------------------
// CLI helpers
// ---------------------------------------------------------------------------------------------

export function formatBytes(n) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${i === 0 ? n : n.toFixed(2)} ${units[i]}`;
}

export function generateX25519() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("x25519");
  const b64 = (jwkField) => Buffer.from(jwkField, "base64url").toString("base64");
  return { privateKey: b64(privateKey.export({ format: "jwk" }).d), publicKey: b64(publicKey.export({ format: "jwk" }).x) };
}

export function buildWireGuardClientConfig({ name, privateKey, client }) {
  const host = client.endpointHost.includes(":") ? `[${client.endpointHost}]` : client.endpointHost;
  return [
    "[Interface]",
    `# Device: ${name.replace(/[\r\n]/g, " ")}`,
    `PrivateKey = ${privateKey}`,
    `Address = ${client.assignedIp}`,
    `DNS = ${client.dns.join(", ")}`,
    "MTU = 1280",
    "",
    "[Peer]",
    `PublicKey = ${client.serverPublicKey}`,
    `Endpoint = ${host}:${client.endpointPort}`,
    "AllowedIPs = 0.0.0.0/0, ::/0",
    "PersistentKeepalive = 25",
    "",
  ].join("\n");
}

export function buildVlessLink(client, name) {
  const q = new URLSearchParams({
    encryption: "none",
    flow: client.flow,
    security: "reality",
    sni: client.sni,
    fp: "chrome",
    pbk: client.publicKey,
    sid: client.shortId,
    type: "tcp",
    headerType: "none",
  });
  return `vless://${client.uuid}@${client.host}:${client.port}?${q}#${encodeURIComponent(name)}`;
}

async function localCall(cfg, method, p, body) {
  const raw = body === undefined ? "" : JSON.stringify(body);
  const headers = { ...signRequest(cfg.secret, method, p, raw), "content-type": "application/json" };
  const res = await fetch(`http://${cfg.listenHost}:${cfg.listenPort}${p}`, { method, headers, body: body === undefined ? undefined : raw });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

async function printQr(text) {
  const { spawn } = await import("node:child_process");
  await new Promise((resolve) => {
    const p = spawn("qrencode", ["-t", "ansiutf8", "-m", "2"], { stdio: ["pipe", "inherit", "inherit"] });
    p.on("error", () => {
      console.log("(install `qrencode` to print a QR code)");
      resolve();
    });
    p.on("close", resolve);
    p.stdin.on("error", () => {});
    p.stdin.end(text);
  });
}

const CLIENT_DIR = "/root/nebula-clients";

function saveClientFile(name, ext, content) {
  fs.mkdirSync(CLIENT_DIR, { recursive: true, mode: 0o700 });
  const file = path.join(CLIENT_DIR, `${name.replace(/[^A-Za-z0-9_.-]+/g, "-").slice(0, 40)}.${ext}`);
  fs.writeFileSync(file, content, { mode: 0o600 });
  return file;
}

async function register(cfg) {
  if (!cfg.controlPlaneUrl) throw new Error("CONTROL_PLANE_URL is not set");
  if (!cfg.agentPublicUrl) throw new Error("AGENT_PUBLIC_URL is not set");
  const body = JSON.stringify({
    id: cfg.nodeId,
    name: cfg.nodeName,
    city: cfg.nodeCity,
    countryCode: cfg.nodeCountryCode,
    agentUrl: cfg.agentPublicUrl,
    publicHost: cfg.publicHost,
    wgPort: cfg.wgPort,
    wgPublicKey: cfg.wgPublicKey,
    ...(cfg.xrayEnabled
      ? { vlessPort: cfg.vlessPort, realityPublicKey: cfg.realityPublicKey, realityShortId: cfg.realityShortId, realitySni: cfg.realitySni }
      : {}),
  });
  const p = "/api/nodes/register";
  const res = await fetch(`${cfg.controlPlaneUrl}${p}`, {
    method: "POST",
    headers: { ...signRequest(cfg.secret, "POST", p, body), "content-type": "application/json" },
    body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`control plane rejected registration: ${data.error ?? `HTTP ${res.status}`}`);
  return data;
}

const HELP = `nebula-node ${VERSION} — NebulaVPN node agent

Usage: nebula-node <command> [args]

  serve                    Run the agent API (used by systemd)
  status                   Show WireGuard/Xray health
  list                     List devices on this node with usage
  add-wg <name>            Create a WireGuard client (prints .conf + QR, saved to ${CLIENT_DIR})
  add-vless <name>         Create a VLESS+Reality client (prints link + QR)
  remove <device-id>       Revoke a device
  register                 Register/refresh this node with the control plane
  render-xray-config       Print the Xray config generated from the current state
  help                     Show this help
`;

export async function main(argv = process.argv.slice(2)) {
  const env = { ...loadEnvFile(process.env.NEBULA_AGENT_ENV || "/etc/nebula-agent/agent.env"), ...process.env };
  const cfg = loadConfig(env);
  const [cmd = "help", ...args] = argv;

  switch (cmd) {
    case "serve": {
      const errors = validateServeConfig(cfg);
      if (errors.length) throw new Error(`invalid configuration:\n - ${errors.join("\n - ")}`);
      const store = new StateStore(cfg.stateFile).load();
      const service = new NodeService({ cfg, store, system: makeSystem(cfg) });
      await service.syncAll();
      const server = http.createServer(createRequestHandler(service, cfg));
      server.requestTimeout = 15_000;
      server.headersTimeout = 10_000;
      server.keepAliveTimeout = 5_000;
      server.listen(cfg.listenPort, cfg.listenHost, () => console.log(`nebula-agent ${VERSION} listening on ${cfg.listenHost}:${cfg.listenPort}`));
      const timer = setInterval(() => service.pollUsage().catch((e) => console.error(`usage poll failed: ${e.message}`)), cfg.usagePollSeconds * 1000);
      const stop = () => {
        clearInterval(timer);
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 3000).unref();
      };
      process.on("SIGTERM", stop);
      process.on("SIGINT", stop);
      return;
    }
    case "render-xray-config": {
      const store = new StateStore(cfg.stateFile).load();
      process.stdout.write(`${JSON.stringify(renderXrayConfig(cfg, store.devices), null, 2)}\n`);
      return;
    }
    case "status":
      console.log(JSON.stringify(await localCall(cfg, "GET", "/v1/status"), null, 2));
      return;
    case "list": {
      const { devices } = await localCall(cfg, "GET", "/v1/devices");
      const rows = Object.values(devices);
      if (!rows.length) return console.log("no devices");
      for (const d of rows) {
        const quota = d.quotaBytes ? formatBytes(d.quotaBytes) : "unlimited";
        console.log(`${d.id}  ${d.protocol.padEnd(9)} ${(d.ip ?? "-").padEnd(16)} ${formatBytes(d.usedBytes)} / ${quota}${d.suspended ? "  SUSPENDED" : ""}`);
      }
      return;
    }
    case "add-wg": {
      const name = args.join(" ").trim() || "admin";
      const keys = generateX25519();
      const id = crypto.randomUUID();
      const { client } = await localCall(cfg, "PUT", `/v1/devices/${id}`, { protocol: "wireguard", publicKey: keys.publicKey, quotaBytes: 0 });
      const conf = buildWireGuardClientConfig({ name, privateKey: keys.privateKey, client });
      const file = saveClientFile(name, "conf", conf);
      console.log(conf);
      await printQr(conf);
      console.log(`\nDevice id: ${id}\nSaved to:  ${file}`);
      return;
    }
    case "add-vless": {
      const name = args.join(" ").trim() || "admin";
      const id = crypto.randomUUID();
      const { client } = await localCall(cfg, "PUT", `/v1/devices/${id}`, { protocol: "vless", uuid: crypto.randomUUID(), quotaBytes: 0 });
      const link = buildVlessLink(client, `Nebula ${cfg.nodeName} · ${name}`);
      const file = saveClientFile(name, "vless.txt", `${link}\n`);
      console.log(`${link}\n`);
      await printQr(link);
      console.log(`\nDevice id: ${id}\nSaved to:  ${file}`);
      return;
    }
    case "remove": {
      if (!args[0]) throw new Error("usage: nebula-node remove <device-id>");
      console.log(JSON.stringify(await localCall(cfg, "DELETE", `/v1/devices/${args[0]}`)));
      return;
    }
    case "register":
      console.log(JSON.stringify(await register(cfg)));
      return;
    case "help":
    case "--help":
    case "-h":
      process.stdout.write(HELP);
      return;
    default:
      process.stdout.write(HELP);
      process.exitCode = 2;
  }
}

const isMain = process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
  main().catch((err) => {
    console.error(`error: ${err.message}`);
    process.exit(1);
  });
}
