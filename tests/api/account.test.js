import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { GITHUB_ENV, closeAll, makeApp, scan, signIn, stubGithub, KEY } from "./helpers.js";

after(closeAll);

const withGithub = (options = {}) => makeApp({ env: { ...GITHUB_ENV, ...options.env }, github: stubGithub(options.user), ...options.rest });
const me = async (app, cookie) => (await app.inject({ method: "GET", url: "/account/me", headers: cookie ? { cookie } : {} })).json();
const issue = (app, cookie, headers = {}) => app.inject({ method: "POST", url: "/account/key", headers: { cookie, ...headers } });

describe("GitHub login", () => {
  it("is off unless an OAuth app is configured", async () => {
    const { app } = await makeApp();
    assert.deepEqual((await app.inject({ method: "GET", url: "/account/me" })).json(), { enabled: false });
    assert.equal((await app.inject({ method: "GET", url: "/auth/github" })).statusCode, 404);
  });

  it("sends the visitor to GitHub with a state that is also bound to their browser", async () => {
    const { app } = await withGithub();
    const res = await app.inject({ method: "GET", url: "/auth/github" });
    const url = new URL(res.headers.location);

    assert.equal(res.statusCode, 302);
    assert.equal(url.origin + url.pathname, "https://github.com/login/oauth/authorize");
    assert.equal(url.searchParams.get("client_id"), "cid");
    assert.equal(url.searchParams.get("redirect_uri"), "https://ocr.example.com/auth/github/callback");
    assert.ok(url.searchParams.get("state").length >= 16);

    const cookie = res.cookies.find((c) => c.name === "ocr_oauth");
    assert.equal(cookie.httpOnly, true);
    assert.equal(cookie.secure, true);
  });

  it("signs the visitor in, revokes the GitHub token, and sets a hardened session cookie", async () => {
    const github = stubGithub();
    const { app } = await makeApp({ env: GITHUB_ENV, github });
    const { callback, cookie } = await signIn(app);

    assert.equal(callback.statusCode, 302);
    assert.equal(callback.headers.location, "/#akun");
    const session = callback.cookies.find((c) => c.name === "ocr_session");
    assert.equal(session.httpOnly, true);
    assert.equal(session.sameSite, "Lax");
    assert.equal(session.secure, true);

    assert.equal(github.calls.exchanged[0].code, "abc");
    assert.equal(github.calls.exchanged[0].redirectUri, "https://ocr.example.com/auth/github/callback");
    assert.equal(github.calls.revoked, 1); // the token is never kept

    const status = await me(app, cookie);
    assert.deepEqual([status.loggedIn, status.login, status.hasKey], [true, "octocat", false]);
  });

  it("rejects a callback whose state does not match (login CSRF), or that has no state cookie", async () => {
    const { app } = await withGithub();
    const { stateCookie } = await signIn(app);

    const wrong = await app.inject({
      method: "GET",
      url: "/auth/github/callback?code=abc&state=forged",
      headers: { cookie: `ocr_oauth=${stateCookie.value}` },
    });
    assert.equal(wrong.headers.location, "/?auth=state#akun");
    assert.equal(wrong.cookies.find((c) => c.name === "ocr_session"), undefined);

    const none = await app.inject({ method: "GET", url: "/auth/github/callback?code=abc&state=whatever" });
    assert.equal(none.headers.location, "/?auth=state#akun");
  });

  it("reports GitHub failures and brand-new accounts without signing anyone in", async () => {
    const down = await makeApp({ env: GITHUB_ENV, github: stubGithub({ fail: true }) });
    const failed = await signIn(down.app);
    assert.equal(failed.callback.headers.location, "/?auth=github#akun");
    assert.equal(failed.cookie, null);

    const yesterday = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const fresh = await makeApp({ env: GITHUB_ENV, github: stubGithub({ createdAt: yesterday }) });
    const tooNew = await signIn(fresh.app);
    assert.equal(tooNew.callback.headers.location, "/?auth=too_new#akun");
    assert.equal(tooNew.cookie, null);
  });

  it("ignores a tampered session cookie", async () => {
    const { app } = await withGithub();
    const { cookie } = await signIn(app);
    const forged = `${cookie.slice(0, -2)}xx`;

    assert.equal((await me(app, forged)).loggedIn, false);
    assert.equal((await issue(app, forged)).statusCode, 401);
  });

  it("logs out", async () => {
    const { app } = await withGithub();
    const { cookie } = await signIn(app);
    const res = await app.inject({ method: "POST", url: "/auth/logout", headers: { cookie } });
    assert.equal(res.cookies.find((c) => c.name === "ocr_session").maxAge, 0);
  });
});

describe("self-service API keys", () => {
  it("creates a key that works on the API, and stores only its hash", async () => {
    const { app, accountsPath } = await withGithub();
    const { cookie } = await signIn(app);

    const created = await issue(app, cookie);
    assert.equal(created.statusCode, 200);
    const { key, prefix } = created.json();
    assert.match(key, /^ocr_[0-9a-f]{48}$/);
    assert.equal(prefix, key.slice(0, 8));
    assert.equal(created.headers["cache-control"], "no-store");

    const res = await scan(app, { key });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["x-quota-hourly-limit"], "50");

    assert.doesNotMatch(readFileSync(accountsPath, "utf-8"), new RegExp(key)); // hash only

    const status = await me(app, cookie);
    assert.equal(status.hasKey, true);
    assert.equal(status.keyPrefix, prefix);
    assert.equal(status.quota.hourly.remaining, 49);
  });

  it("rotates the key: the old one dies, and usage is not reset", async () => {
    const { app } = await withGithub();
    const { cookie } = await signIn(app);
    const first = (await issue(app, cookie)).json().key;
    await scan(app, { key: first });

    const second = (await issue(app, cookie)).json().key;
    assert.notEqual(first, second);
    assert.equal((await scan(app, { key: first })).statusCode, 401);
    assert.equal((await scan(app, { key: second })).statusCode, 200);
    assert.equal((await me(app, cookie)).quota.hourly.remaining, 48); // 2 scans so far, across both keys
  });

  it("limits how often a key can be regenerated", async () => {
    const { app } = await withGithub({ env: { KEY_REGEN_PER_DAY: "2" } });
    const { cookie } = await signIn(app);
    assert.equal((await issue(app, cookie)).statusCode, 200);
    assert.equal((await issue(app, cookie)).statusCode, 200);

    const blocked = await issue(app, cookie);
    assert.equal(blocked.statusCode, 429);
    assert.ok(Number(blocked.headers["retry-after"]) > 0);
  });

  it("revokes the key", async () => {
    const { app } = await withGithub();
    const { cookie } = await signIn(app);
    const { key } = (await issue(app, cookie)).json();

    const res = await app.inject({ method: "DELETE", url: "/account/key", headers: { cookie } });
    assert.deepEqual(res.json(), { revoked: true });
    assert.equal((await scan(app, { key })).statusCode, 401);
    assert.equal((await me(app, cookie)).hasKey, false);
  });

  it("refuses key management without a session or from another origin", async () => {
    const { app } = await withGithub();
    const { cookie } = await signIn(app);

    assert.equal((await issue(app, "")).statusCode, 401);
    assert.equal((await issue(app, cookie, { origin: "https://evil.example" })).statusCode, 403);
    assert.equal((await issue(app, cookie, { origin: "https://ocr.example.com" })).statusCode, 200);
  });

  it("lets users delete their account: key dies, cookie is cleared, data is gone, quota is not reset", async () => {
    const { app, accountsPath } = await withGithub();
    const { cookie } = await signIn(app);
    const { key } = (await issue(app, cookie)).json();
    await scan(app, { key }); // 1 scan used

    const res = await app.inject({ method: "DELETE", url: "/account", headers: { cookie } });
    assert.deepEqual(res.json(), { deleted: true });
    assert.equal(res.cookies.find((c) => c.name === "ocr_session").maxAge, 0);
    assert.equal((await scan(app, { key })).statusCode, 401);
    assert.equal((await me(app, cookie)).loggedIn, false); // even the old cookie no longer works
    assert.doesNotMatch(readFileSync(accountsPath, "utf-8"), /octocat|4242/);

    // Signing up again must not hand out a fresh quota.
    const again = await signIn(app);
    const fresh = (await issue(app, again.cookie)).json().key;
    assert.equal((await scan(app, { key: fresh })).headers["x-quota-hourly-remaining"], "48");
  });

  it("refuses deletion without a session or from another origin", async () => {
    const { app } = await withGithub();
    const { cookie } = await signIn(app);
    assert.equal((await app.inject({ method: "DELETE", url: "/account" })).statusCode, 401);
    const cross = await app.inject({ method: "DELETE", url: "/account", headers: { cookie, origin: "https://evil.example" } });
    assert.equal(cross.statusCode, 403);
    assert.equal((await me(app, cookie)).loggedIn, true);
  });

  it("keeps admin-issued keys working next to self-service ones", async () => {
    const { app } = await withGithub();
    assert.equal((await scan(app, { key: KEY })).statusCode, 200);
  });

  it("survives a restart, and a blocked account loses its key", async () => {
    const first = await withGithub();
    const { cookie } = await signIn(first.app);
    const { key } = (await issue(first.app, cookie)).json();
    await first.app.close();

    const second = await makeApp({ env: GITHUB_ENV, github: stubGithub(), accountsPath: first.accountsPath });
    assert.equal((await scan(second.app, { key })).statusCode, 200);

    // Block the account by editing the file (the documented way), then restart again.
    const file = JSON.parse(readFileSync(first.accountsPath, "utf-8"));
    file.accounts["4242"].disabled = true;
    writeFileSync(first.accountsPath, JSON.stringify(file));
    await second.app.close();

    const third = await makeApp({ env: GITHUB_ENV, github: stubGithub(), accountsPath: first.accountsPath });
    assert.equal((await scan(third.app, { key })).statusCode, 401);
    assert.equal((await signIn(third.app)).callback.headers.location, "/?auth=disabled#akun");
  });

  it("gives an account its own limits when set in the accounts file", async () => {
    const first = await withGithub();
    await signIn(first.app);
    const file = JSON.parse(readFileSync(first.accountsPath, "utf-8"));
    file.accounts["4242"].hourlyLimit = 5;
    writeFileSync(first.accountsPath, JSON.stringify(file));
    await first.app.close();

    const second = await makeApp({ env: GITHUB_ENV, github: stubGithub(), accountsPath: first.accountsPath });
    const { cookie } = await signIn(second.app);
    const { key } = (await issue(second.app, cookie)).json();
    assert.equal((await scan(second.app, { key })).headers["x-quota-hourly-limit"], "5");
  });
});
