import { nodeApiSecret } from "./env";
import { signRequest } from "./signing";

/** Signed HTTPS client for node agents (node-agent/nebula-agent.mjs). */

export class AgentError extends Error {
  constructor(
    message: string,
    public status: number | null,
  ) {
    super(message);
  }
}

export interface AgentStatus {
  ok: boolean;
  version: string;
  nodeId: string;
  uptimeSeconds: number;
  load: number[];
  memory: { totalBytes: number; freeBytes: number };
  wireguard: { up: boolean; peers: number };
  xray: { enabled: boolean; active: boolean };
  devices: number;
}

export interface AgentDeviceUsage {
  usedBytes: number;
  quotaBytes: number;
  suspended: boolean;
  period: string;
}

export interface WireGuardProvisioned {
  protocol: "wireguard";
  assignedIp: string;
  serverPublicKey: string;
  endpointHost: string;
  endpointPort: number;
}

export interface VlessProvisioned {
  protocol: "vless";
  uuid: string;
  host: string;
  port: number;
  sni: string;
  publicKey: string;
  shortId: string;
  flow: string;
}

export type Provisioned = WireGuardProvisioned | VlessProvisioned;

type Fetcher = typeof fetch;

export class AgentClient {
  constructor(
    private baseUrl: string,
    private secret = nodeApiSecret(),
    // Wrapped, not `= fetch`: the Workers runtime throws "Illegal invocation" when fetch is
    // called as a method of another object (this.fetcher(...)).
    private fetcher: Fetcher = (input, init) => fetch(input, init),
    private timeoutMs = 6000,
  ) {}

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const raw = body === undefined ? "" : JSON.stringify(body);
    const headers: Record<string, string> = {
      ...(await signRequest(this.secret, method, path, raw)),
      accept: "application/json",
    };
    if (body !== undefined) headers["content-type"] = "application/json";
    let res: Response;
    try {
      res = await this.fetcher(`${this.baseUrl.replace(/\/+$/, "")}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : raw,
        signal: AbortSignal.timeout(this.timeoutMs),
        // Never follow redirects (the signature covers one exact URL). "manual" works everywhere;
        // a 3xx then fails the res.ok check below. Workers only accept "error" behind a compat flag.
        redirect: "manual",
      });
    } catch (err) {
      const reason = err instanceof Error && err.name === "TimeoutError" ? "timed out" : "unreachable";
      console.warn(`node agent ${method} ${this.baseUrl}${path} failed:`, err instanceof Error ? err.message : err);
      throw new AgentError(`Node agent ${reason}`, null);
    }
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      /* non-JSON error page from a proxy */
    }
    if (!res.ok) {
      const msg = (data as { error?: string } | null)?.error ?? `HTTP ${res.status}`;
      throw new AgentError(`Node agent error: ${msg}`, res.status);
    }
    return data as T;
  }

  status() {
    return this.call<AgentStatus>("GET", "/v1/status");
  }

  provisionWireGuard(deviceId: string, publicKey: string, quotaBytes: number) {
    return this.call<{ client: WireGuardProvisioned }>("PUT", `/v1/devices/${deviceId}`, {
      protocol: "wireguard",
      publicKey,
      quotaBytes,
    }).then((r) => r.client);
  }

  provisionVless(deviceId: string, uuid: string, quotaBytes: number) {
    return this.call<{ client: VlessProvisioned }>("PUT", `/v1/devices/${deviceId}`, {
      protocol: "vless",
      uuid,
      quotaBytes,
    }).then((r) => r.client);
  }

  /** Returns true if removed, false if the node never had it. */
  async revoke(deviceId: string): Promise<boolean> {
    try {
      await this.call("DELETE", `/v1/devices/${deviceId}`);
      return true;
    } catch (err) {
      if (err instanceof AgentError && err.status === 404) return false;
      throw err;
    }
  }

  usage(deviceIds: string[]) {
    const q = encodeURIComponent(deviceIds.join(","));
    return this.call<{ devices: Record<string, AgentDeviceUsage> }>("GET", `/v1/devices?ids=${q}`).then((r) => r.devices);
  }
}
