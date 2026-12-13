import { NextResponse } from "next/server";
import { getSql } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";

async function syncVpsPeer(agentUrl: string | null, method: "POST" | "DELETE", payload: Record<string, string>) {
  if (!agentUrl || !process.env.AGENT_SECRET) return;
  try {
    await fetch(`${agentUrl.replace(/\/$/, "")}/peers`, {
      method,
      headers: {
        "Content-Type": "application/json",
        "x-agent-secret": process.env.AGENT_SECRET,
      },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    console.error("VPS agent sync warning:", err);
  }
}

export async function GET() {
  const sql = getSql();
  const nodes = await sql`
    select id, city, country, flag, endpoint, server_public_key as "serverPublicKey", latency_ms as "latencyMs", protocol
    from public.vpn_nodes
    where is_active = true
    order by latency_ms asc
  `;

  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ nodes, peers: [] });

  const peers = await sql`
    select p.id, p.device_name as "deviceName", p.public_key as "publicKey", p.assigned_ip as "assignedIp",
           p.created_at as "createdAt", p.node_id as "nodeId"
    from public.vpn_peers p
    where p.user_id = ${user.userId}::uuid and p.is_active = true
    order by p.created_at desc
  `;

  return NextResponse.json({ nodes, peers });
}

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Sign in to register a VPN device." }, { status: 401 });

  const body = await req.json();
  const deviceName = String(body.deviceName || "").trim();
  const publicKey = String(body.publicKey || "").trim();
  const nodeId = String(body.nodeId || "").trim();

  if (!deviceName || !publicKey || !nodeId) {
    return NextResponse.json({ error: "Missing deviceName, publicKey, or nodeId." }, { status: 400 });
  }

  const sql = getSql();
  const subs = await sql`
    select max_devices, status, expires_at from public.subscriptions where user_id = ${user.userId}::uuid limit 1
  `;
  const sub = subs[0];
  if (!sub || sub.status !== "active" || new Date(sub.expires_at) <= new Date()) {
    return NextResponse.json({ error: "Your 24h trial or plan has expired. Upgrade below to add devices." }, { status: 403 });
  }

  const existingPeers = await sql`
    select id from public.vpn_peers where user_id = ${user.userId}::uuid and is_active = true
  `;
  if (existingPeers.length >= sub.max_devices) {
    return NextResponse.json({ error: `Device limit reached (${sub.max_devices} max on your current plan).` }, { status: 403 });
  }

  const nodeRows = await sql`select agent_url from public.vpn_nodes where id = ${nodeId} limit 1`;
  const countRows = await sql`select count(*)::int as cnt from public.vpn_peers`;
  const assignedIp = `10.8.0.${(countRows[0]?.cnt || 0) + 2}/32`;

  const inserted = await sql`
    insert into public.vpn_peers (user_id, node_id, device_name, public_key, assigned_ip)
    values (${user.userId}::uuid, ${nodeId}, ${deviceName}, ${publicKey}, ${assignedIp})
    returning id, device_name as "deviceName", public_key as "publicKey", assigned_ip as "assignedIp", created_at as "createdAt", node_id as "nodeId"
  `;

  await syncVpsPeer(nodeRows[0]?.agent_url || null, "POST", { publicKey, assignedIp });

  return NextResponse.json({ peer: inserted[0] });
}

export async function DELETE(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");
  if (!id) return NextResponse.json({ error: "Missing peer id" }, { status: 400 });

  const sql = getSql();
  const rows = await sql`
    select p.public_key, n.agent_url
    from public.vpn_peers p
    join public.vpn_nodes n on n.id = p.node_id
    where p.id = ${id}::uuid and p.user_id = ${user.userId}::uuid
    limit 1
  `;

  if (rows[0]) {
    await syncVpsPeer(rows[0].agent_url, "DELETE", { publicKey: rows[0].public_key });
  }

  await sql`delete from public.vpn_peers where id = ${id}::uuid and user_id = ${user.userId}::uuid`;
  return NextResponse.json({ ok: true });
}
