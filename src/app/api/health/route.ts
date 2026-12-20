import { withDb } from "@/lib/db";
import { json } from "@/lib/http";

/** Control-plane liveness probe (for free uptime monitors). */
export async function GET() {
  try {
    await withDb((sql) => sql`select 1`);
    return json({ ok: true, db: "up" });
  } catch {
    return json({ ok: false, db: "down" }, 503);
  }
}
