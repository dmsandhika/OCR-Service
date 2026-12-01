// Minimal GitHub OAuth (web flow) client. We only need to learn *who* the visitor is, once:
// the access token is used for a single /user call and then revoked, never stored.

const UA = "ocr-service";

export async function exchangeCode({ clientId, clientSecret, code, redirectUri, fetchImpl = globalThis.fetch }) {
  const res = await fetchImpl("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": UA },
    body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri }),
    signal: AbortSignal.timeout(8000),
  });
  const data = await res.json();
  if (!data.access_token) throw new Error(`GitHub token exchange failed: ${data.error || res.status}`);
  return data.access_token;
}

export async function fetchUser({ token, fetchImpl = globalThis.fetch }) {
  const res = await fetchImpl("https://api.github.com/user", {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": UA },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`GitHub /user failed: ${res.status}`);
  const user = await res.json();
  return { id: user.id, login: user.login, createdAt: user.created_at };
}

// Best effort: failing to revoke must never block a login.
export async function revokeToken({ clientId, clientSecret, token, fetchImpl = globalThis.fetch }) {
  try {
    await fetchImpl(`https://api.github.com/applications/${clientId}/token`, {
      method: "DELETE",
      headers: {
        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
        Accept: "application/vnd.github+json",
        "User-Agent": UA,
      },
      body: JSON.stringify({ access_token: token }),
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // ignore
  }
}

export const githubClient = { exchangeCode, fetchUser, revokeToken };
