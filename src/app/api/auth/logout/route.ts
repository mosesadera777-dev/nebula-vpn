import { endSession, getCurrentUser } from "@/lib/auth";
import { withDb } from "@/lib/db";
import { assertSameOrigin, handler, json, readJson } from "@/lib/http";

/** POST {} signs out this browser; POST {"everywhere":true} revokes every session for the account. */
export const POST = handler(async (req: Request) => {
  assertSameOrigin(req);
  let everywhere = false;
  if (req.headers.get("content-type")?.startsWith("application/json")) {
    const { data } = await readJson<{ everywhere?: unknown }>(req);
    everywhere = data?.everywhere === true;
  }
  if (everywhere) {
    await withDb(async (sql) => {
      const user = await getCurrentUser(sql);
      if (user) await sql`update users set token_version = token_version + 1 where id = ${user.userId}::uuid`;
    });
  }
  await endSession();
  return json({ ok: true });
});
