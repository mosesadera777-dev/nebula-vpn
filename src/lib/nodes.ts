import { AgentClient, type AgentStatus } from "./agent-client";
import type { Sql } from "./db";
import type { NodeRegistration } from "./validation";

export interface NodeRow {
  id: string;
  name: string;
  city: string;
  country_code: string;
  agent_url: string;
  public_host: string;
  wg_port: number;
  wg_public_key: string;
  vless_port: number | null;
  reality_public_key: string | null;
  reality_short_id: string | null;
  reality_sni: string | null;
  is_active: boolean;
  last_health_at: string | Date | null;
  last_health_ok: boolean | null;
  last_latency_ms: number | null;
  last_status: AgentStatus | null;
}

/** What the browser is allowed to see about a node. */
export interface PublicNode {
  id: string;
  name: string;
  city: string;
  countryCode: string;
  protocols: ("wireguard" | "vless")[];
  online: boolean | null;
  latencyMs: number | null;
  checkedAt: string | null;
  load: number | null;
  /** Public, unauthenticated endpoint the browser pings to measure its own latency. */
  pingUrl: string;
}

export const HEALTH_TTL_MS = 60_000;

export function toPublicNode(n: NodeRow): PublicNode {
  const checked = n.last_health_at ? new Date(n.last_health_at) : null;
  return {
    id: n.id,
    name: n.name,
    city: n.city,
    countryCode: n.country_code,
    protocols: n.reality_public_key && n.vless_port ? ["wireguard", "vless"] : ["wireguard"],
    online: n.last_health_ok,
    latencyMs: n.last_latency_ms,
    checkedAt: checked ? checked.toISOString() : null,
    load: n.last_status?.load?.[0] ?? null,
    pingUrl: `${n.agent_url}/healthz`,
  };
}

export async function listActiveNodes(sql: Sql): Promise<NodeRow[]> {
  return sql<NodeRow>`select * from nodes where is_active = true order by country_code, city, id`;
}

export async function getActiveNode(sql: Sql, id: string): Promise<NodeRow | null> {
  const rows = await sql<NodeRow>`select * from nodes where id = ${id} and is_active = true limit 1`;
  return rows[0] ?? null;
}

export function isStale(n: NodeRow, now = Date.now()): boolean {
  return !n.last_health_at || now - new Date(n.last_health_at).getTime() > HEALTH_TTL_MS;
}

/** Re-checks nodes whose cached health is older than HEALTH_TTL_MS, in parallel. */
export async function refreshStaleHealth(
  sql: Sql,
  nodes: NodeRow[],
  clientFor: (n: NodeRow) => AgentClient = (n) => new AgentClient(n.agent_url, undefined, undefined, 3500),
): Promise<NodeRow[]> {
  return Promise.all(
    nodes.map(async (n) => {
      if (!isStale(n)) return n;
      const started = Date.now();
      let status: AgentStatus | null = null;
      try {
        status = await clientFor(n).status();
      } catch (err) {
        console.warn(`health check for node ${n.id} failed:`, err instanceof Error ? err.message : err);
        status = null;
      }
      const ok = Boolean(status?.ok);
      const latency = ok ? Date.now() - started : null;
      const checkedAt = new Date().toISOString();
      await sql`
        update nodes set last_health_at = ${checkedAt}, last_health_ok = ${ok},
          last_latency_ms = ${latency}, last_status = ${status ? JSON.stringify(status) : null}::jsonb
        where id = ${n.id}
      `;
      return { ...n, last_health_at: checkedAt, last_health_ok: ok, last_latency_ms: latency, last_status: status };
    }),
  );
}

export async function upsertNode(sql: Sql, r: NodeRegistration): Promise<void> {
  await sql`
    insert into nodes (id, name, city, country_code, agent_url, public_host, wg_port, wg_public_key,
                       vless_port, reality_public_key, reality_short_id, reality_sni, is_active, updated_at)
    values (${r.id}, ${r.name}, ${r.city}, ${r.countryCode}, ${r.agentUrl}, ${r.publicHost}, ${r.wgPort},
            ${r.wgPublicKey}, ${r.vlessPort}, ${r.realityPublicKey}, ${r.realityShortId}, ${r.realitySni}, true, now())
    on conflict (id) do update set
      name = excluded.name, city = excluded.city, country_code = excluded.country_code,
      agent_url = excluded.agent_url, public_host = excluded.public_host, wg_port = excluded.wg_port,
      wg_public_key = excluded.wg_public_key, vless_port = excluded.vless_port,
      reality_public_key = excluded.reality_public_key, reality_short_id = excluded.reality_short_id,
      reality_sni = excluded.reality_sni, is_active = true, last_health_at = null, updated_at = now()
  `;
}
