/**
 * End-to-end test of the control plane against a real PostgreSQL database and a real
 * node agent HTTP server (with WireGuard/Xray replaced by an in-memory fake).
 * Runs only when TEST_DATABASE_URL is set, e.g.
 *   TEST_DATABASE_URL=postgres://nebula:nebula@localhost:5432/nebula_test npm test
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NodeService, StateStore, createRequestHandler, loadConfig, signRequest } from "../node-agent/nebula-agent.mjs";
import { bytesToHex } from "@/lib/encoding";
import { generateWireGuardKeypair } from "@/lib/wireguard";
import { FakeSystem } from "./helpers/fake-system";

const DB_URL = process.env.TEST_DATABASE_URL;
const ORIGIN = "http://localhost:3000";
const SECRET = "integration-node-secret-".padEnd(48, "z");

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
    set: (name: string, value: string, opts?: { maxAge?: number }) => {
      if (opts?.maxAge === 0 || value === "") jar.delete(name);
      else jar.set(name, value);
    },
    delete: (name: string) => jar.delete(name),
  }),
}));

function req(method: string, p: string, body?: unknown, headers: Record<string, string> = {}) {
  return new Request(`${ORIGIN}${p}`, {
    method,
    headers: { origin: ORIGIN, ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe.skipIf(!DB_URL)("control plane integration", () => {
  let sql: postgres.Sql;
  let agentServer: http.Server;
  let agentUrl: string;
  let system: FakeSystem;
  let routes: {
    signup: typeof import("@/app/api/auth/signup/route");
    login: typeof import("@/app/api/auth/login/route");
    logout: typeof import("@/app/api/auth/logout/route");
    session: typeof import("@/app/api/session/route");
    nodes: typeof import("@/app/api/nodes/route");
    register: typeof import("@/app/api/nodes/register/route");
    devices: typeof import("@/app/api/devices/route");
    device: typeof import("@/app/api/devices/[id]/route");
  };

  beforeAll(async () => {
    sql = postgres(DB_URL!, { max: 2, onnotice: () => {} });
    await sql.unsafe("drop schema public cascade; create schema public;");
    // A database created by the previous version of the app (legacy schema + legacy hash format).
    await sql.unsafe(`
      create extension if not exists pgcrypto;
      create table users (id uuid primary key default gen_random_uuid(), email text unique not null, password_hash text not null, created_at timestamptz default now());
      create table subscriptions (user_id uuid primary key references users(id), plan_id text, max_devices int, status text, expires_at timestamptz);
    `);
    const salt = new Uint8Array(16).fill(1);
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("legacy-password"), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: 100_000, hash: "SHA-256" }, key, 256);
    await sql`insert into users (email, password_hash) values ('legacy@example.com', ${`pbkdf2:${bytesToHex(salt)}:${bytesToHex(new Uint8Array(bits))}`})`;

    for (let i = 0; i < 2; i++) {
      execFileSync("node", ["scripts/migrate.mjs"], { env: { ...process.env, DATABASE_URL: DB_URL }, stdio: "pipe" });
    }

    Object.assign(process.env, {
      DATABASE_URL: DB_URL,
      JWT_SECRET: "j".repeat(48),
      NODE_API_SECRET: SECRET,
      PASSWORD_HASH_ITERATIONS: "10000",
      MAX_DEVICES_PER_USER: "2",
      DEVICE_MONTHLY_QUOTA_GB: "50",
    });

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nebula-int-"));
    system = new FakeSystem();
    const quiet = { info() {}, warn() {}, error() {} };
    const cfg = {
      ...loadConfig({}),
      secret: SECRET,
      nodeId: "fra-1",
      publicHost: "203.0.113.7",
      wgPublicKey: generateWireGuardKeypair().publicKey,
      realityPrivateKey: "aGSYmMTnn-ZZYEhAKrkPOyIOqTVN3uk2y7DGmLv0ZGg",
      realityPublicKey: "Z84J2IelR9ch3k8VtlVhhs5ycBUlXA7wHBWcBrjqnAw",
      realityShortId: "6ba85179e30d4fc2",
      stateFile: path.join(dir, "state.json"),
    };
    const service = new NodeService({ cfg, store: new StateStore(cfg.stateFile), system, log: quiet });
    agentServer = http.createServer(createRequestHandler(service, cfg, { log: quiet }));
    await new Promise<void>((r) => agentServer.listen(0, "127.0.0.1", r));
    agentUrl = `http://127.0.0.1:${(agentServer.address() as AddressInfo).port}`;
    (globalThis as { __wgKey?: string }).__wgKey = cfg.wgPublicKey;

    routes = {
      signup: await import("@/app/api/auth/signup/route"),
      login: await import("@/app/api/auth/login/route"),
      logout: await import("@/app/api/auth/logout/route"),
      session: await import("@/app/api/session/route"),
      nodes: await import("@/app/api/nodes/route"),
      register: await import("@/app/api/nodes/register/route"),
      devices: await import("@/app/api/devices/route"),
      device: await import("@/app/api/devices/[id]/route"),
    };
  });

  afterAll(async () => {
    await new Promise<void>((r) => agentServer?.close(() => r()));
    await sql?.end();
  });

  it("migrations are idempotent and upgrade the legacy schema", async () => {
    const tables = (await sql`select table_name from information_schema.tables where table_schema = 'public'`).map((r) => r.table_name);
    expect(tables).toEqual(expect.arrayContaining(["users", "nodes", "devices", "rate_limits", "schema_migrations"]));
    const cols = (await sql`select column_name from information_schema.columns where table_name = 'users'`).map((r) => r.column_name);
    expect(cols).toEqual(expect.arrayContaining(["token_version", "last_login_at"]));
  });

  it("registers a node only with a valid signature", async () => {
    const body = {
      id: "fra-1",
      name: "Frankfurt 1",
      city: "Frankfurt",
      countryCode: "DE",
      agentUrl: "https://203-0-113-7.sslip.io:8443",
      publicHost: "203.0.113.7",
      wgPort: 51820,
      wgPublicKey: (globalThis as { __wgKey?: string }).__wgKey,
      vlessPort: 443,
      realityPublicKey: "Z84J2IelR9ch3k8VtlVhhs5ycBUlXA7wHBWcBrjqnAw",
      realityShortId: "6ba85179e30d4fc2",
      realitySni: "www.microsoft.com",
    };
    const raw = JSON.stringify(body);
    const unsigned = await routes.register.POST(new Request(`${ORIGIN}/api/nodes/register`, { method: "POST", headers: { "content-type": "application/json" }, body: raw }));
    expect(unsigned.status).toBe(401);

    const headers = signRequest(SECRET, "POST", "/api/nodes/register", raw);
    const ok = await routes.register.POST(
      new Request(`${ORIGIN}/api/nodes/register`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: raw }),
    );
    expect(ok.status).toBe(200);
    const replay = await routes.register.POST(
      new Request(`${ORIGIN}/api/nodes/register`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: raw }),
    );
    expect(replay.status).toBe(401);

    // Production nodes must use HTTPS (DB check constraint). The test agent is plain HTTP on
    // localhost, so lift the constraint for this test database only.
    await sql`alter table nodes drop constraint nodes_agent_url_check`;
    await sql`update nodes set agent_url = ${agentUrl} where id = 'fra-1'`;
  });

  it("lists nodes with live health", async () => {
    const res = await routes.nodes.GET(req("GET", "/api/nodes"));
    const { nodes } = await res.json();
    expect(nodes).toHaveLength(1);
    expect(nodes[0]).toMatchObject({ id: "fra-1", online: true, protocols: ["wireguard", "vless"], pingUrl: `${agentUrl}/healthz` });
    expect(JSON.stringify(nodes)).not.toContain("wg_public_key");
  });

  it("signs up, blocks duplicates and cross-site requests", async () => {
    expect((await routes.signup.POST(req("POST", "/api/auth/signup", { email: "a@example.com", password: "short" }))).status).toBe(400);
    const res = await routes.signup.POST(req("POST", "/api/auth/signup", { email: "Alice@Example.com", password: "a-strong-password" }));
    expect(res.status).toBe(201);
    expect(jar.get("nebula_session")).toBeTruthy();
    const dup = await routes.signup.POST(req("POST", "/api/auth/signup", { email: "alice@example.com", password: "a-strong-password" }));
    expect(dup.status).toBe(409);
    const csrf = await routes.signup.POST(req("POST", "/api/auth/signup", { email: "b@example.com", password: "a-strong-password" }, { origin: "https://evil.example" }));
    expect(csrf.status).toBe(403);
  });

  it("logs in, including legacy accounts whose hash is upgraded", async () => {
    jar.clear();
    expect((await routes.login.POST(req("POST", "/api/auth/login", { email: "alice@example.com", password: "wrong-password" }))).status).toBe(401);
    expect((await routes.login.POST(req("POST", "/api/auth/login", { email: "nobody@example.com", password: "whatever-pass" }))).status).toBe(401);
    expect((await routes.login.POST(req("POST", "/api/auth/login", { email: "legacy@example.com", password: "legacy-password" }))).status).toBe(200);
    const [legacy] = await sql`select password_hash from users where email = 'legacy@example.com'`;
    expect(legacy.password_hash).toMatch(/^pbkdf2-sha256\$10000\$/);

    const res = await routes.login.POST(req("POST", "/api/auth/login", { email: "ALICE@example.com", password: "a-strong-password" }));
    expect(res.status).toBe(200);
    const session = await (await routes.session.GET()).json();
    expect(session).toMatchObject({ user: { email: "alice@example.com" }, limits: { maxDevices: 2, deviceQuotaBytes: 50 * 1024 ** 3 } });
  });

  it("provisions WireGuard and VLESS devices end-to-end and enforces the device limit", async () => {
    const { publicKey } = generateWireGuardKeypair();
    const wgRes = await routes.devices.POST(req("POST", "/api/devices", { name: "Pixel 9", nodeId: "fra-1", protocol: "wireguard", publicKey }));
    expect(wgRes.status).toBe(201);
    const { device: wg } = await wgRes.json();
    expect(wg.wireguard).toMatchObject({ publicKey, address: "10.66.0.2/32", endpointHost: "203.0.113.7", endpointPort: 51820 });
    expect(system.peers.get(publicKey)?.ip).toBe("10.66.0.2/32");

    const vRes = await routes.devices.POST(req("POST", "/api/devices", { name: "Laptop", nodeId: "fra-1", protocol: "vless" }));
    expect(vRes.status).toBe(201);
    const { device: vless } = await vRes.json();
    expect(vless.vless.link).toMatch(/^vless:\/\/[0-9a-f-]{36}@203\.0\.113\.7:443\?/);
    expect(system.xrayClients.has(vless.id)).toBe(true);

    const third = await routes.devices.POST(req("POST", "/api/devices", { name: "Tablet", nodeId: "fra-1", protocol: "vless" }));
    expect(third.status).toBe(403);

    const list = await (await routes.devices.GET()).json();
    expect(list.devices).toHaveLength(2);
    expect(list.devices.find((d: { id: string }) => d.id === wg.id).usage).toMatchObject({ usedBytes: 0, quotaBytes: 50 * 1024 ** 3 });

    const del = await routes.device.DELETE(req("DELETE", `/api/devices/${wg.id}`), { params: Promise.resolve({ id: wg.id }) });
    expect(del.status).toBe(200);
    expect(system.peers.has(publicKey)).toBe(false);
    const other = await routes.device.DELETE(req("DELETE", `/api/devices/${crypto.randomUUID()}`), { params: Promise.resolve({ id: crypto.randomUUID() }) });
    expect(other.status).toBe(404);
  });

  it("rolls back the database row when the node is unreachable", async () => {
    await sql`update nodes set agent_url = 'http://127.0.0.1:1' where id = 'fra-1'`;
    const res = await routes.devices.POST(req("POST", "/api/devices", { name: "Offline", nodeId: "fra-1", protocol: "vless" }));
    expect(res.status).toBe(502);
    const [{ count }] = await sql`select count(*)::int as count from devices where name = 'Offline'`;
    expect(count).toBe(0);
    await sql`update nodes set agent_url = ${agentUrl} where id = 'fra-1'`;
  });

  it("does not let one user touch another user's devices", async () => {
    const [{ id }] = await sql`select id from devices limit 1`;
    jar.clear();
    await routes.signup.POST(req("POST", "/api/auth/signup", { email: "mallory@example.com", password: "a-strong-password" }));
    const res = await routes.device.DELETE(req("DELETE", `/api/devices/${id}`), { params: Promise.resolve({ id }) });
    expect(res.status).toBe(404);
    expect((await (await routes.devices.GET()).json()).devices).toHaveLength(0);
  });

  it("'sign out everywhere' revokes existing sessions", async () => {
    const stolen = jar.get("nebula_session")!;
    expect((await routes.logout.POST(req("POST", "/api/auth/logout", { everywhere: true }))).status).toBe(200);
    jar.set("nebula_session", stolen);
    expect((await (await routes.session.GET()).json()).user).toBeNull();
    expect((await routes.devices.GET()).status).toBe(401);
  });

  it("rate-limits repeated login attempts per email", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 10; i++) {
      const r = await routes.login.POST(req("POST", "/api/auth/login", { email: "target@example.com", password: "guess-number-" + i }, { "cf-connecting-ip": `198.51.100.${i}` }));
      statuses.push(r.status);
    }
    expect(statuses.slice(0, 8).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(8)).toEqual([429, 429]);
  });
});
