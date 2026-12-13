import { NextResponse } from "next/server";
import { getSql } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";

const PLAN_CONFIG: Record<string, { name: string; maxDevices: number; days: number }> = {
  starter: { name: "Starter ($0.99/mo)", maxDevices: 2, days: 30 },
  multiregional: { name: "Multi-Regional ($4/mo)", maxDevices: 5, days: 30 },
  team: { name: "Team ($15/mo)", maxDevices: 15, days: 30 },
};

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Sign in or create a free account first to upgrade." }, { status: 401 });
  }

  const body = await req.json();
  const planId = String(body.planId || "").toLowerCase();
  const plan = PLAN_CONFIG[planId];

  if (!plan) {
    return NextResponse.json({ error: "Invalid plan selected." }, { status: 400 });
  }

  const sql = getSql();
  const updated = await sql`
    insert into public.subscriptions (user_id, plan_id, max_devices, status, expires_at)
    values (${user.userId}::uuid, ${planId}, ${plan.maxDevices}, 'active', now() + (${plan.days} || ' days')::interval)
    on conflict (user_id) do update
      set plan_id = excluded.plan_id,
          max_devices = excluded.max_devices,
          status = 'active',
          expires_at = excluded.expires_at
    returning plan_id, max_devices, status, expires_at
  `;

  return NextResponse.json({ subscription: updated[0], planName: plan.name });
}
