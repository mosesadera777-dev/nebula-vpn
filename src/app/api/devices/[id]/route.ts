import { requireUser } from "@/lib/auth";
import { withDb } from "@/lib/db";
import { revokeDevice } from "@/lib/devices";
import { HttpError, assertSameOrigin, enforce, handler, json } from "@/lib/http";
import { RULES, rateLimit } from "@/lib/rate-limit";
import { isUuid } from "@/lib/validation";

export const DELETE = handler(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  assertSameOrigin(req);
  const { id } = await ctx.params;
  if (!isUuid(id)) throw new HttpError(400, "Invalid device id.");
  return withDb(async (sql) => {
    const user = await requireUser(sql);
    enforce(await rateLimit(sql, RULES.deviceWrite, user.userId));
    await revokeDevice(sql, user.userId, id);
    return json({ ok: true });
  });
});
