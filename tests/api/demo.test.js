import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { OcrBusyError } from "../../src/services/ocr.service.js";
import { closeAll, makeApp, scan, pngBuffer } from "./helpers.js";

after(closeAll);

const demoScan = (app, { parts, extraHeaders } = {}) => scan(app, { key: null, url: "/demo/scan", parts, extraHeaders });
const withType = async (type, token) => {
  const parts = [{ name: "file", value: await pngBuffer(), filename: "ktp.png" }];
  if (type) parts.push({ name: "type", value: type });
  if (token) parts.push({ name: "cf-turnstile-response", value: token });
  return parts;
};

describe("landing page", () => {
  it("serves the page with a strict Content-Security-Policy and no inline code", async () => {
    const { app } = await makeApp();
    const res = await app.inject({ method: "GET", url: "/" });

    assert.equal(res.statusCode, 200);
    assert.match(res.headers["content-type"], /text\/html/);
    assert.match(res.headers["content-security-policy"], /script-src 'self' https:\/\/challenges\.cloudflare\.com/);
    assert.match(res.headers["content-security-policy"], /frame-ancestors 'none'/);
    assert.equal(res.headers["x-frame-options"], "DENY");
    assert.match(res.body, /<title>OCR Service/);
    assert.match(res.body, /src="\/demo\.js"/);

    // The CSP forbids inline scripts/styles, so the markup must not rely on them.
    assert.doesNotMatch(res.body, /<script(?![^>]*\bsrc=)/);
    assert.doesNotMatch(res.body, /\sstyle=/);
    assert.doesNotMatch(res.body, /\son[a-z]+=/i);
  });

  it("serves its assets with the right content types", async () => {
    const { app } = await makeApp();
    for (const [url, type] of [
      ["/demo.css", /text\/css/],
      ["/demo.js", /text\/javascript/],
      ["/demo-logic.js", /text\/javascript/],
    ]) {
      const res = await app.inject({ method: "GET", url });
      assert.equal(res.statusCode, 200, url);
      assert.match(res.headers["content-type"], type, url);
    }
  });

  it("tells the page what it needs via /demo/config, without leaking the captcha secret", async () => {
    const { app } = await makeApp({ env: { TURNSTILE_SITE_KEY: "site-123", TURNSTILE_SECRET: "secret-456" } });
    const body = (await app.inject({ method: "GET", url: "/demo/config" })).body;
    const config = JSON.parse(body);

    assert.equal(config.turnstileSiteKey, "site-123");
    assert.ok(!config.types.includes("landing_page"));
    assert.equal(config.maxFileMB, 8);
    assert.doesNotMatch(body, /secret-456/);
  });

  it("can be turned off, leaving only the API", async () => {
    const { app } = await makeApp({ env: { DEMO_ENABLED: "false" } });
    const root = await app.inject({ method: "GET", url: "/" });
    assert.equal(root.statusCode, 302);
    assert.equal(root.headers.location, "/docs");
    assert.equal((await demoScan(app)).statusCode, 404);
  });
});

describe("privacy policy", () => {
  it("is served with the same strict CSP and has no unreplaced placeholders", async () => {
    const { app } = await makeApp();
    const res = await app.inject({ method: "GET", url: "/privacy" });

    assert.equal(res.statusCode, 200);
    assert.match(res.headers["content-type"], /text\/html/);
    assert.match(res.headers["content-security-policy"], /script-src 'self'/);
    assert.match(res.body, /Kebijakan Privasi/);
    assert.doesNotMatch(res.body, /\{\{/);
    assert.doesNotMatch(res.body, /<script/); // static page: nothing to execute
    assert.doesNotMatch(res.body, /\sstyle=/);
  });

  it("names the operator and contact from the configuration, escaping them", async () => {
    const { app } = await makeApp({
      env: { OPERATOR_NAME: "PT Contoh <b>Maju</b>", PRIVACY_EMAIL: "privasi@contoh.id", LOG_RETENTION_DAYS: "14" },
    });
    const body = (await app.inject({ method: "GET", url: "/privacy" })).body;

    assert.match(body, /PT Contoh &lt;b&gt;Maju&lt;\/b&gt;/); // no HTML injection through env values
    assert.doesNotMatch(body, /<b>Maju/);
    assert.match(body, /href="mailto:privasi@contoh\.id"/);
    assert.match(body, /paling lama <strong>14 hari<\/strong>/);
  });

  it("falls back to the issues page when no email is configured", async () => {
    const { app } = await makeApp();
    const body = (await app.inject({ method: "GET", url: "/privacy" })).body;
    assert.match(body, /pengelola layanan ini/);
    assert.match(body, /github\.com\/dmsandhika\/OCR-Service\/issues/);
  });

  it("is linked from the landing page, which asks for consent before scanning", async () => {
    const { app } = await makeApp();
    const page = (await app.inject({ method: "GET", url: "/" })).body;
    assert.match(page, /href="\/privacy"/);
    assert.match(page, /id="consent" type="checkbox"/);
    assert.match(page, /id="account-delete"/);
  });

  it("states only what the service really does (guards the claims against drift)", async () => {
    const { app } = await makeApp();
    const body = (await app.inject({ method: "GET", url: "/privacy" })).body;
    for (const claim of ["tidak disimpan", "no-store", "ocr_session", "ocr_oauth", "SHA-256", "Turnstile", "Hapus akun saya"]) {
      assert.ok(body.includes(claim), `policy should mention: ${claim}`);
    }
  });
});

describe("demo scan", () => {
  it("works without an API key and returns structured fields", async () => {
    const { app, quota } = await makeApp();
    const res = await demoScan(app, { parts: await withType("ktp") });

    assert.equal(res.statusCode, 200);
    assert.equal(res.json().fields.nik, "3171012304950001");
    assert.equal(res.headers["cache-control"], "no-store");
    assert.equal(quota.snapshot("test", { hourly: 50 }).hourly.remaining, 50); // API quota untouched
  });

  it("refuses landing_page scans, missing files and non-images", async () => {
    const { app, calls } = await makeApp();
    assert.equal((await demoScan(app, { parts: await withType("landing_page") })).statusCode, 400);
    assert.equal((await demoScan(app, { parts: [{ name: "type", value: "ktp" }] })).statusCode, 400);
    const fake = [{ name: "file", value: Buffer.from("<html></html>"), filename: "a.png" }];
    assert.equal((await demoScan(app, { parts: fake })).statusCode, 415);
    assert.equal(calls.length, 0);
  });

  it("limits each visitor (IP) per hour", async () => {
    const { app } = await makeApp({ env: { DEMO_IP_PER_HOUR: "2" } });
    assert.equal((await demoScan(app)).statusCode, 200);
    assert.equal((await demoScan(app)).statusCode, 200);
    const res = await demoScan(app);
    assert.equal(res.statusCode, 429);
    assert.ok(res.headers["retry-after"]);
  });

  it("has a global cap shared by all visitors, and refunds it when OCR fails", async () => {
    const shared = await makeApp({ env: { DEMO_GLOBAL_HOURLY: "1" } });
    assert.equal((await demoScan(shared.app)).statusCode, 200);
    const full = await demoScan(shared.app);
    assert.equal(full.statusCode, 429);
    assert.match(full.json().error, /ramai/);

    const failing = await makeApp({
      env: { DEMO_GLOBAL_HOURLY: "1" },
      recognize: async () => {
        throw new OcrBusyError();
      },
    });
    assert.equal((await demoScan(failing.app)).statusCode, 503);
    assert.equal((await demoScan(failing.app)).statusCode, 503); // not 429: the failed attempt was refunded
  });
});

describe("captcha", () => {
  const env = { TURNSTILE_SITE_KEY: "site", TURNSTILE_SECRET: "secret" };

  it("requires a valid token once a secret is configured", async () => {
    const seen = [];
    const { app } = await makeApp({
      env,
      verifyCaptcha: async (args) => {
        seen.push(args);
        return args.token === "good-token";
      },
    });

    assert.equal((await demoScan(app, { parts: await withType("ktp") })).statusCode, 400);
    assert.equal((await demoScan(app, { parts: await withType("ktp", "bad-token") })).statusCode, 400);
    const ok = await demoScan(app, { parts: await withType("ktp", "good-token") });
    assert.equal(ok.statusCode, 200);
    assert.equal(seen.at(-1).secret, "secret");
    assert.equal(seen.at(-1).token, "good-token");
  });

  it("is skipped when no secret is configured (local development)", async () => {
    const { app } = await makeApp({
      verifyCaptcha: async () => {
        throw new Error("should not be called");
      },
    });
    assert.equal((await demoScan(app)).statusCode, 200);
  });
});
