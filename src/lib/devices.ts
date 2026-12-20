import { AgentClient, AgentError, type AgentDeviceUsage } from "./agent-client";
import type { Sql } from "./db";
import { HttpError } from "./http";
import { getActiveNode, listActiveNodes, type NodeRow } from "./nodes";
import type { Protocol } from "./validation";
import { buildVlessLink } from "./vless";

export interface DeviceRow {
  id: string;
  user_id: string;
  node_id: string;
  name: string;
  protocol: Protocol;
  status: "pending" | "active";
  wg_public_key: string | null;
  assigned_ip: string | null;
  vless_uuid: string | null;
  quota_bytes: string | number;
  created_at: string | Date;
}

export interface DeviceView {
  id: string;
  name: string;
  nodeId: string;
  nodeName: string;
  protocol: Protocol;
  createdAt: string;
  quotaBytes: number;
  usage: AgentDeviceUsage | null;
  wireguard?: { publicKey: string; address: string; serverPublicKey: string; endpointHost: string; endpointPort: number };
  vless?: { link: string };
}

export const GB = 1024 ** 3;

export function toDeviceView(d: DeviceRow, node: NodeRow | undefined, usage: AgentDeviceUsage | null = null): DeviceView {
  const view: DeviceView = {
    id: d.id,
    name: d.name,
    nodeId: d.node_id,
    nodeName: node ? node.name : d.node_id,
    protocol: d.protocol,
    createdAt: new Date(d.created_at).toISOString(),
    quotaBytes: Number(d.quota_bytes),
    usage,
  };
  if (d.protocol === "wireguard" && d.wg_public_key && d.assigned_ip && node) {
    view.wireguard = {
      publicKey: d.wg_public_key,
      address: d.assigned_ip,
      serverPublicKey: node.wg_public_key,
      endpointHost: node.public_host,
      endpointPort: node.wg_port,
    };
  }
  if (d.protocol === "vless" && d.vless_uuid && node?.reality_public_key && node.vless_port) {
    view.vless = {
      link: buildVlessLink({
        uuid: d.vless_uuid,
        host: node.public_host,
        port: node.vless_port,
        sni: node.reality_sni ?? "",
        publicKey: node.reality_public_key,
        shortId: node.reality_short_id ?? "",
        name: `Nebula ${node.name} · ${d.name}`,
      }),
    };
  }
  return view;
}

type ClientFactory = (n: NodeRow) => AgentClient;
const defaultClient: ClientFactory = (n) => new AgentClient(n.agent_url);

export async function listDevices(sql: Sql, userId: string, withUsage = true, clientFor = defaultClient): Promise<DeviceView[]> {
  // Clear provisioning attempts that never completed (e.g. the Worker was killed mid-request).
  await sql`delete from devices where user_id = ${userId}::uuid and status = 'pending' and created_at < now() - interval '10 minutes'`;
  const [rows, nodes] = await Promise.all([
    sql<DeviceRow>`select * from devices where user_id = ${userId}::uuid and status = 'active' order by created_at desc`,
    listActiveNodes(sql),
  ]);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const usage = new Map<string, AgentDeviceUsage>();
  if (withUsage && rows.length > 0) {
    const perNode = new Map<string, string[]>();
    for (const r of rows) perNode.set(r.node_id, [...(perNode.get(r.node_id) ?? []), r.id]);
    await Promise.all(
      [...perNode].map(async ([nodeId, ids]) => {
        const node = byId.get(nodeId);
        if (!node) return;
        try {
          const result = await clientFor(node).usage(ids);
          for (const [id, u] of Object.entries(result)) usage.set(id, u);
        } catch {
          /* usage is best-effort; the node may be offline */
        }
      }),
    );
  }
  return rows.map((r) => toDeviceView(r, byId.get(r.node_id), usage.get(r.id) ?? null));
}

export interface CreateDeviceInput {
  userId: string;
  nodeId: string;
  name: string;
  protocol: Protocol;
  wgPublicKey?: string;
  maxDevices: number;
  quotaBytes: number;
}

export async function createDevice(sql: Sql, input: CreateDeviceInput, clientFor = defaultClient): Promise<DeviceView> {
  const node = await getActiveNode(sql, input.nodeId);
  if (!node) throw new HttpError(404, "That server is not available.");
  if (input.protocol === "vless" && !(node.reality_public_key && node.vless_port)) {
    throw new HttpError(400, "This server does not offer VLESS + Reality.");
  }
  if (input.protocol === "wireguard" && !input.wgPublicKey) throw new HttpError(400, "Missing WireGuard public key.");

  const vlessUuid = input.protocol === "vless" ? crypto.randomUUID() : null;
  const wgKey = input.protocol === "wireguard" ? input.wgPublicKey! : null;

  let inserted: DeviceRow[];
  try {
    inserted = await sql<DeviceRow>`
      insert into devices (user_id, node_id, name, protocol, status, wg_public_key, vless_uuid, quota_bytes)
      select ${input.userId}::uuid, ${node.id}, ${input.name}, ${input.protocol}, 'pending', ${wgKey}, ${vlessUuid}::uuid, ${input.quotaBytes}
      where (select count(*) from devices where user_id = ${input.userId}::uuid) < ${input.maxDevices}
      returning *
    `;
  } catch (err) {
    if ((err as { code?: string }).code === "23505") throw new HttpError(409, "That key is already registered.");
    throw err;
  }
  const row = inserted[0];
  if (!row) throw new HttpError(403, `You can have up to ${input.maxDevices} devices. Remove one to add another.`);

  const agent = clientFor(node);
  try {
    if (row.protocol === "wireguard") {
      const client = await agent.provisionWireGuard(row.id, wgKey!, input.quotaBytes);
      const updated = await sql<DeviceRow>`
        update devices set status = 'active', assigned_ip = ${client.assignedIp} where id = ${row.id}::uuid returning *
      `;
      return toDeviceView(updated[0], node);
    }
    await agent.provisionVless(row.id, vlessUuid!, input.quotaBytes);
    const updated = await sql<DeviceRow>`update devices set status = 'active' where id = ${row.id}::uuid returning *`;
    return toDeviceView(updated[0], node);
  } catch (err) {
    await agent.revoke(row.id).catch(() => {});
    await sql`delete from devices where id = ${row.id}::uuid`;
    if (err instanceof AgentError) {
      throw new HttpError(502, "The VPN server could not be reached. Try again or pick another server.");
    }
    throw err;
  }
}

export async function revokeDevice(sql: Sql, userId: string, deviceId: string, clientFor = defaultClient): Promise<void> {
  const rows = await sql<DeviceRow>`select * from devices where id = ${deviceId}::uuid and user_id = ${userId}::uuid limit 1`;
  const device = rows[0];
  if (!device) throw new HttpError(404, "Device not found.");
  const node = await getActiveNode(sql, device.node_id);
  if (node) {
    try {
      await clientFor(node).revoke(device.id);
    } catch {
      throw new HttpError(502, "The VPN server could not be reached, so the key is still active there. Try again shortly.");
    }
  }
  // A deactivated node no longer serves anyone, so dropping the row is safe.
  await sql`delete from devices where id = ${deviceId}::uuid and user_id = ${userId}::uuid`;
}
