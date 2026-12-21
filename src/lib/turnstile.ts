import { turnstileSecret } from "./env";

/**
 * Optional Cloudflare Turnstile (free) bot check for sign-ups.
 * Disabled unless TURNSTILE_SECRET_KEY is set.
 */
export async function verifyTurnstile(token: unknown, ip: string): Promise<boolean> {
  const secret = turnstileSecret();
  if (!secret) return true;
  if (typeof token !== "string" || token.length === 0 || token.length > 4096) return false;
  const form = new FormData();
  form.set("secret", secret);
  form.set("response", token);
  if (ip !== "unknown") form.set("remoteip", ip);
  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(5000),
    });
    const data = (await res.json()) as { success?: boolean };
    return data.success === true;
  } catch {
    return false;
  }
}
