import { startSession } from "@/lib/auth";
import { withDb } from "@/lib/db";
import { limits } from "@/lib/env";
import { HttpError, assertSameOrigin, clientIp, enforce, handler, json, readJson } from "@/lib/http";
import { DUMMY_HASH, hashPassword, needsRehash, verifyPassword } from "@/lib/password";
import { RULES, rateLimit } from "@/lib/rate-limit";
import { parseEmail } from "@/lib/validation";

export const POST = handler(async (req: Request) => {
  assertSameOrigin(req);
  const { data } = await readJson<Record<string, unknown>>(req);
  const email = parseEmail(data.email);
  const password = typeof data.password === "string" ? data.password : "";
  if (!email.ok || password.length === 0 || password.length > 256) {
    throw new HttpError(400, "Enter your email and password.");
  }

  return withDb(async (sql) => {
    enforce(await rateLimit(sql, RULES.loginIp, clientIp(req)));
    enforce(await rateLimit(sql, RULES.loginEmail, email.value));

    const rows = await sql<{ id: string; email: string; password_hash: string; token_version: number }>`
      select id, email, password_hash, token_version from users where lower(email) = ${email.value} limit 1
    `;
    const user = rows[0];
    // Always run one hash so response time does not reveal whether the email exists.
    const valid = await verifyPassword(password, user?.password_hash ?? DUMMY_HASH);
    if (!user || !valid) throw new HttpError(401, "Incorrect email or password.");

    const iterations = limits.passwordIterations();
    if (needsRehash(user.password_hash, iterations)) {
      const upgraded = await hashPassword(password, iterations);
      await sql`update users set password_hash = ${upgraded} where id = ${user.id}::uuid`;
    }
    await sql`update users set last_login_at = now() where id = ${user.id}::uuid`;
    await startSession({ userId: user.id, email: user.email, tv: Number(user.token_version) });
    return json({ user: { userId: user.id, email: user.email } });
  });
});
