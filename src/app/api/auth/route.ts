import { NextResponse } from "next/server";
import { getSql } from "@/lib/db";
import { createSessionToken, setSessionCookie, clearSessionCookie, getCurrentUser } from "@/lib/auth";

async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" },
    keyMaterial,
    256
  );
  const saltHex = Array.from(salt).map((b) => b.toString(16).padStart(2, "0")).join("");
  const hashHex = Array.from(new Uint8Array(bits)).map((b) => b.toString(16).padStart(2, "0")).join("");
  return `pbkdf2:${saltHex}:${hashHex}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (!stored.startsWith("pbkdf2:")) return false;
  const [, saltHex, expectedHex] = stored.split(":");
  const salt = new Uint8Array(saltHex.match(/.{1,2}/g)!.map((byte) => parseInt(byte, 16)));
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" },
    keyMaterial,
    256
  );
  const actualHex = Array.from(new Uint8Array(bits)).map((b) => b.toString(16).padStart(2, "0")).join("");
  return actualHex === expectedHex;
}

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ user: null, subscription: null });

    const sql = getSql();
    const subs = await sql`
      select plan_id, max_devices, status, expires_at
      from public.subscriptions
      where user_id = ${user.userId}::uuid
      limit 1
    `;
    return NextResponse.json({ user, subscription: subs[0] || null });
  } catch (err) {
    console.error("GET /api/auth error:", err);
    return NextResponse.json({ user: null, subscription: null });
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const action = body.action;

    if (action === "logout") {
      await clearSessionCookie();
      return NextResponse.json({ ok: true });
    }

    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");

    if (!email.includes("@") || password.length < 6) {
      return NextResponse.json({ error: "Enter a valid email and a password (min 6 chars)." }, { status: 400 });
    }

    const sql = getSql();

    if (action === "signup") {
      const existing = await sql`select id from public.users where email = ${email} limit 1`;
      if (existing.length > 0) {
        return NextResponse.json({ error: "An account with this email already exists." }, { status: 409 });
      }

      const hash = await hashPassword(password);
      const inserted = await sql`
        insert into public.users (email, password_hash)
        values (${email}, ${hash})
        returning id, email
      `;
      const newUser = inserted[0];

      const subs = await sql`
        insert into public.subscriptions (user_id, plan_id, max_devices, status, expires_at)
        values (${newUser.id}::uuid, 'trial_24h', 1, 'active', now() + interval '24 hours')
        returning plan_id, max_devices, status, expires_at
      `;

      const token = await createSessionToken({ userId: newUser.id, email: newUser.email });
      await setSessionCookie(token);

      return NextResponse.json({ user: { userId: newUser.id, email: newUser.email }, subscription: subs[0] });
    }

    const rows = await sql`
      select id, email, password_hash from public.users where email = ${email} limit 1
    `;
    const found = rows[0];
    if (!found || !(await verifyPassword(password, found.password_hash))) {
      return NextResponse.json({ error: "Invalid email or password." }, { status: 401 });
    }

    const subs = await sql`
      select plan_id, max_devices, status, expires_at
      from public.subscriptions
      where user_id = ${found.id}::uuid
      limit 1
    `;

    const token = await createSessionToken({ userId: found.id, email: found.email });
    await setSessionCookie(token);

    return NextResponse.json({ user: { userId: found.id, email: found.email }, subscription: subs[0] || null });
  } catch (err) {
    console.error("POST /api/auth error:", err);
    return NextResponse.json({ error: "Server error during authentication." }, { status: 500 });
  }
}
