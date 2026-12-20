import { cookies } from "next/headers";
import type { Sql } from "./db";
import { isProduction, jwtSecret } from "./env";
import { HttpError } from "./http";
import { SESSION_COOKIE, SESSION_TTL_SECONDS, createSessionToken, readSessionToken, type SessionClaims } from "./session";

export interface CurrentUser {
  userId: string;
  email: string;
}

export async function startSession(claims: SessionClaims): Promise<void> {
  const token = await createSessionToken(claims, jwtSecret());
  const store = await cookies();
  store.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: isProduction(),
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
}

export async function endSession(): Promise<void> {
  const store = await cookies();
  store.set(SESSION_COOKIE, "", { httpOnly: true, sameSite: "lax", secure: isProduction(), path: "/", maxAge: 0 });
}

/** Returns the signed-in user, re-checking token_version so revoked sessions stop working. */
export async function getCurrentUser(sql: Sql): Promise<CurrentUser | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const claims = await readSessionToken(token, jwtSecret());
  if (!claims) return null;
  const rows = await sql<{ email: string; token_version: number }>`
    select email, token_version from users where id = ${claims.userId}::uuid limit 1
  `;
  const row = rows[0];
  if (!row || Number(row.token_version) !== claims.tv) return null;
  return { userId: claims.userId, email: row.email };
}

export async function requireUser(sql: Sql): Promise<CurrentUser> {
  const user = await getCurrentUser(sql);
  if (!user) throw new HttpError(401, "Please sign in first.");
  return user;
}
