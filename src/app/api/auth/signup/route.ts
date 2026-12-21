import { startSession } from "@/lib/auth";
import { withDb } from "@/lib/db";
import { limits, signupsEnabled } from "@/lib/env";
import { HttpError, assertSameOrigin, clientIp, enforce, handler, json, readJson } from "@/lib/http";
import { hashPassword } from "@/lib/password";
import { RULES, rateLimit } from "@/lib/rate-limit";
import { verifyTurnstile } from "@/lib/turnstile";
import { parseEmail, parsePassword } from "@/lib/validation";

export const POST = handler(async (req: Request) => {
  assertSameOrigin(req);
  if (!signupsEnabled()) throw new HttpError(403, "Sign-ups are currently closed.");
  const { data } = await readJson<Record<string, unknown>>(req);
  const email = parseEmail(data.email);
  if (!email.ok) throw new HttpError(400, email.error);
  const password = parsePassword(data.password);
  if (!password.ok) throw new HttpError(400, password.error);
  const ip = clientIp(req);

  return withDb(async (sql) => {
    enforce(await rateLimit(sql, RULES.signupIp, ip));
    if (!(await verifyTurnstile(data.turnstileToken, ip))) throw new HttpError(400, "Bot check failed. Please retry.");

    const hash = await hashPassword(password.value, limits.passwordIterations());
    const rows = await sql<{ id: string; email: string; token_version: number }>`
      insert into users (email, password_hash) values (${email.value}, ${hash})
      on conflict do nothing
      returning id, email, token_version
    `;
    const user = rows[0];
    if (!user) throw new HttpError(409, "An account with this email already exists. Try signing in.");
    await startSession({ userId: user.id, email: user.email, tv: Number(user.token_version) });
    return json({ user: { userId: user.id, email: user.email } }, 201);
  });
});
