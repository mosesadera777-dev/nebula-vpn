import { SignJWT, jwtVerify } from "jose";

export const SESSION_COOKIE = "nebula_session";
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 14;

export interface SessionClaims {
  userId: string;
  email: string;
  /** users.token_version at issue time; bumping it revokes all sessions. */
  tv: number;
}

export async function createSessionToken(claims: SessionClaims, secret: Uint8Array): Promise<string> {
  return new SignJWT({ email: claims.email, tv: claims.tv })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(claims.userId)
    .setIssuer("nebula-vpn")
    .setAudience("nebula-vpn:web")
    .setIssuedAt()
    .setExpirationTime(`${SESSION_TTL_SECONDS}s`)
    .sign(secret);
}

export async function readSessionToken(token: string, secret: Uint8Array): Promise<SessionClaims | null> {
  try {
    const { payload } = await jwtVerify(token, secret, {
      algorithms: ["HS256"],
      issuer: "nebula-vpn",
      audience: "nebula-vpn:web",
    });
    if (typeof payload.sub !== "string" || typeof payload.email !== "string" || typeof payload.tv !== "number") {
      return null;
    }
    return { userId: payload.sub, email: payload.email, tv: payload.tv };
  } catch {
    return null;
  }
}
