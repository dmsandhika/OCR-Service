import crypto from "node:crypto";
import { createSigner, parseCookies, serializeCookie } from "../services/session.js";

// "Sign in with GitHub" -> one API key per account.
//
//   GET  /auth/github            start the OAuth flow
//   GET  /auth/github/callback   GitHub sends the visitor back here
//   POST /auth/logout
//   GET  /account/me             who am I, key prefix, remaining quota (never the key itself)
//   POST /account/key            create / rotate the key (the plaintext is returned once)
//   DELETE /account/key          revoke it
//   DELETE /account              delete the account and everything stored about it
//
// The login is only used to learn the GitHub user id: the OAuth token is used for one /user call
// and revoked. Quotas belong to the account, so rotating a key never resets usage.

const SESSION_COOKIE = "ocr_session";
const STATE_COOKIE = "ocr_oauth";
const SESSION_SECONDS = 7 * 24 * 60 * 60;
const STATE_SECONDS = 10 * 60;
const hidden = { schema: { hide: true } };

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export default async function accountRoutes(fastify, { accounts, quota, config, github }) {
  const gh = config.github;
  const enabled = Boolean(gh.clientId && gh.clientSecret);

  // Lets the page decide whether to show the sign-in section at all.
  const publicStatus = { enabled: false };
  if (!enabled) {
    fastify.get("/account/me", hidden, async () => publicStatus);
    return;
  }

  let secret = gh.sessionSecret;
  if (!secret) {
    if (config.production) throw new Error("SESSION_SECRET is required when GitHub login is enabled");
    secret = crypto.randomBytes(32).toString("hex"); // dev: sessions simply end at restart
  }
  const signer = createSigner(secret);

  const originOf = (request) => gh.publicUrl || `${request.protocol}://${request.host}`;
  const isSecure = (request) => originOf(request).startsWith("https://");
  const nowSeconds = () => Math.floor(Date.now() / 1000);

  const currentAccount = (request) => {
    const session = signer.verify(parseCookies(request.headers.cookie)[SESSION_COOKIE]);
    const account = session && accounts.get(session.sub);
    return account && !account.disabled ? account : null;
  };

  // Cookies are SameSite=Lax, which already blocks cross-site POSTs; checking Origin as well
  // protects browsers that mishandle that and costs nothing.
  const sameOrigin = (request) => !request.headers.origin || request.headers.origin === originOf(request);

  const ipLimit = (name, max) =>
    fastify.rateLimit({ max, timeWindow: "1 hour", keyGenerator: (request) => `${name}:${request.ip}` });
  const authLimiter = ipLimit("auth", 30);
  const keyLimiter = ipLimit("acct", 20);
  const route = (limiter) => ({ schema: { hide: true }, onRequest: [limiter], config: { rateLimit: false } });

  fastify.get("/auth/github", route(authLimiter), async (request, reply) => {
    const state = crypto.randomBytes(16).toString("hex");
    const url = new URL("https://github.com/login/oauth/authorize");
    url.search = new URLSearchParams({
      client_id: gh.clientId,
      redirect_uri: `${originOf(request)}/auth/github/callback`,
      state,
    }).toString();

    reply.header(
      "Set-Cookie",
      serializeCookie(STATE_COOKIE, signer.sign({ state, exp: nowSeconds() + STATE_SECONDS }), {
        maxAge: STATE_SECONDS,
        secure: isSecure(request),
      })
    );
    return reply.redirect(url.toString());
  });

  fastify.get(
    "/auth/github/callback",
    {
      ...route(authLimiter),
      schema: {
        hide: true,
        querystring: {
          type: "object",
          properties: { code: { type: "string" }, state: { type: "string" }, error: { type: "string" } },
        },
      },
    },
    async (request, reply) => {
      const { code, state, error } = request.query;
      const secure = isSecure(request);
      const saved = signer.verify(parseCookies(request.headers.cookie)[STATE_COOKIE]);
      const clearState = serializeCookie(STATE_COOKIE, "", { maxAge: 0, secure });
      const fail = (reason) => reply.header("Set-Cookie", clearState).redirect(`/?auth=${reason}#akun`);

      // The state we set in the cookie must come back unchanged: it ties this callback to the
      // browser that started the flow (blocks login-CSRF).
      if (error || !code || !state || !saved || !safeEqual(saved.state, state)) return fail("state");

      let user;
      try {
        const token = await github.exchangeCode({
          clientId: gh.clientId,
          clientSecret: gh.clientSecret,
          code,
          redirectUri: `${originOf(request)}/auth/github/callback`,
        });
        user = await github.fetchUser({ token });
        await github.revokeToken({ clientId: gh.clientId, clientSecret: gh.clientSecret, token });
      } catch (err) {
        request.log.warn({ reason: err.message }, "GitHub login failed");
        return fail("github");
      }

      // Throwaway accounts are the obvious way to farm free keys.
      const ageDays = (Date.now() - Date.parse(user.createdAt)) / 86_400_000;
      if (!(ageDays >= gh.minAccountAgeDays)) return fail("too_new");

      const account = accounts.upsert(user);
      if (account.disabled) return fail("disabled");

      const session = signer.sign({ sub: String(account.githubId), exp: nowSeconds() + SESSION_SECONDS });
      return reply
        .header("Set-Cookie", [clearState, serializeCookie(SESSION_COOKIE, session, { maxAge: SESSION_SECONDS, secure })])
        .redirect("/#akun");
    }
  );

  fastify.post("/auth/logout", hidden, async (request, reply) => {
    if (!sameOrigin(request)) return reply.code(403).send({ error: "Origin tidak valid" });
    reply.header("Set-Cookie", serializeCookie(SESSION_COOKIE, "", { maxAge: 0, secure: isSecure(request) }));
    return { ok: true };
  });

  fastify.get("/account/me", hidden, async (request) => {
    const account = currentAccount(request);
    if (!account) return { enabled: true, loggedIn: false, minAccountAgeDays: gh.minAccountAgeDays };

    return {
      enabled: true,
      loggedIn: true,
      login: account.login,
      hasKey: Boolean(account.keyHash),
      keyPrefix: account.keyPrefix || null,
      keyCreatedAt: account.keyCreatedAt || null,
      quota: quota.snapshot(`gh:${account.githubId}`, accounts.limitsFor(account)),
    };
  });

  fastify.post("/account/key", route(keyLimiter), async (request, reply) => {
    const account = currentAccount(request);
    if (!account) return reply.code(401).send({ error: "Silakan masuk terlebih dahulu" });
    if (!sameOrigin(request)) return reply.code(403).send({ error: "Origin tidak valid" });

    const issued = accounts.issueKey(account.githubId, { maxPerDay: gh.regenPerDay });
    if (!issued.ok) {
      if (issued.reason === "cooldown") {
        return reply
          .code(429)
          .header("Retry-After", String(issued.retryAfter))
          .send({ error: `Batas pembuatan key tercapai (${gh.regenPerDay} per 24 jam). Coba lagi nanti.` });
      }
      return reply.code(403).send({ error: "Akun ini tidak dapat membuat key" });
    }
    return { key: issued.key, prefix: issued.prefix };
  });

  // Self-service erasure: everything stored about the account is deleted and the cookie cleared.
  fastify.delete("/account", route(keyLimiter), async (request, reply) => {
    const account = currentAccount(request);
    if (!account) return reply.code(401).send({ error: "Silakan masuk terlebih dahulu" });
    if (!sameOrigin(request)) return reply.code(403).send({ error: "Origin tidak valid" });

    accounts.deleteAccount(account.githubId);
    reply.header("Set-Cookie", serializeCookie(SESSION_COOKIE, "", { maxAge: 0, secure: isSecure(request) }));
    return { deleted: true };
  });

  fastify.delete("/account/key", route(keyLimiter), async (request, reply) => {
    const account = currentAccount(request);
    if (!account) return reply.code(401).send({ error: "Silakan masuk terlebih dahulu" });
    if (!sameOrigin(request)) return reply.code(403).send({ error: "Origin tidak valid" });
    return { revoked: accounts.revokeKey(account.githubId) };
  });
}
