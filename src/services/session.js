import crypto from "node:crypto";

// Stateless signed cookies (HMAC-SHA256): no session table, and sessions survive restarts as long
// as SESSION_SECRET stays the same. Payloads are JSON with an optional `exp` (unix seconds).

export function createSigner(secret) {
  const mac = (body) => crypto.createHmac("sha256", secret).update(body).digest("base64url");

  return {
    sign(payload) {
      const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
      return `${body}.${mac(body)}`;
    },
    verify(token) {
      if (typeof token !== "string") return null;
      const [body, signature, extra] = token.split(".");
      if (!body || !signature || extra !== undefined) return null;

      const expected = Buffer.from(mac(body));
      const given = Buffer.from(signature);
      if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;

      try {
        const payload = JSON.parse(Buffer.from(body, "base64url").toString());
        if (payload.exp && Date.now() / 1000 > payload.exp) return null;
        return payload;
      } catch {
        return null;
      }
    },
  };
}

export function parseCookies(header = "") {
  const cookies = {};
  for (const part of header.split(";")) {
    const at = part.indexOf("=");
    if (at === -1) continue;
    const name = part.slice(0, at).trim();
    if (name) cookies[name] = decodeURIComponent(part.slice(at + 1).trim());
  }
  return cookies;
}

export function serializeCookie(name, value, { maxAge, secure = false, sameSite = "Lax" } = {}) {
  const attrs = [`${name}=${encodeURIComponent(value)}`, "Path=/", "HttpOnly", `SameSite=${sameSite}`];
  if (maxAge !== undefined) attrs.push(`Max-Age=${maxAge}`);
  if (secure) attrs.push("Secure");
  return attrs.join("; ");
}
