// Cloudflare Turnstile verification for the public demo. Without a secret key the captcha is
// simply off (local development); with one, every demo scan needs a valid token.

const VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export async function verifyTurnstile({ secret, token, ip, fetchImpl = globalThis.fetch }) {
  if (!token || typeof token !== "string") return false;
  try {
    const body = new URLSearchParams({ secret, response: token });
    if (ip) body.set("remoteip", ip);
    const res = await fetchImpl(VERIFY_URL, { method: "POST", body, signal: AbortSignal.timeout(5000) });
    const data = await res.json();
    return data.success === true;
  } catch {
    // If the verification service cannot be reached, fail closed: the demo is optional.
    return false;
  }
}
