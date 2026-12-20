import { withDb } from "@/lib/db";
import { nodeApiSecret } from "@/lib/env";
import { HttpError, clientIp, enforce, handler, json, readJson } from "@/lib/http";
import { upsertNode } from "@/lib/nodes";
import { RULES, rateLimit } from "@/lib/rate-limit";
import { verifyRequest } from "@/lib/signing";
import { parseNodeRegistration } from "@/lib/validation";

/**
 * Called by `nebula-node register` on a freshly set-up server.
 * Authenticated with an HMAC signature over the body using NODE_API_SECRET.
 */
export const POST = handler(async (req: Request) => {
  const { data, raw } = await readJson(req, 4096);
  const url = new URL(req.url);
  const verdict = await verifyRequest(nodeApiSecret(), req.headers, "POST", url.pathname + url.search, raw);
  return withDb(async (sql) => {
    enforce(await rateLimit(sql, RULES.nodeRegister, clientIp(req)));
    if (!verdict.ok) throw new HttpError(401, "Invalid node signature.");
    // Nonces are single-use. The row is keyed on the signed timestamp, so a replay of the same
    // signed request always conflicts (and rows outlive the 5-minute signature window).
    const fresh = await sql`
      insert into rate_limits (key, window_start, count)
      values (${`nonce:${verdict.nonce}`}, ${new Date(verdict.timestamp * 1000).toISOString()}, 1)
      on conflict do nothing returning key
    `;
    if (fresh.length === 0) throw new HttpError(401, "Replayed request.");
    const parsed = parseNodeRegistration(data);
    if (!parsed.ok) throw new HttpError(400, parsed.error);
    await upsertNode(sql, parsed.value);
    return json({ ok: true, id: parsed.value.id });
  });
});
