import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { closeAll, makeApp, scan, pngBuffer } from "./helpers.js";

after(closeAll);

describe("upload validation", () => {
  it("rejects files that are not images, whatever their Content-Type claims", async () => {
    const { app, calls } = await makeApp();
    const res = await scan(app, { parts: [{ name: "file", value: Buffer.from("<html>hi</html>"), filename: "a.png" }] });
    assert.equal(res.statusCode, 415);
    assert.equal(calls.length, 0);
  });

  it("rejects a corrupt image that only has a valid header", async () => {
    const { app } = await makeApp();
    const header = (await pngBuffer()).subarray(0, 30);
    const res = await scan(app, { parts: [{ name: "file", value: header, filename: "a.png" }] });
    assert.equal(res.statusCode, 400);
  });

  it("rejects images with too many pixels (image bombs)", async () => {
    const { app, calls } = await makeApp({ config: { maxPixels: 1000 } });
    const res = await scan(app, { parts: [{ name: "file", value: await pngBuffer(100, 100), filename: "a.png" }] });
    assert.equal(res.statusCode, 413);
    assert.match(res.json().error, /too large/i);
    assert.equal(calls.length, 0);
  });

  it("rejects files over the size limit", async () => {
    const { app } = await makeApp({ config: { maxFileBytes: 50 } });
    const res = await scan(app);
    assert.equal(res.statusCode, 413);
    assert.match(res.json().error, /exceeds/);
  });
});

describe("rate limiting", () => {
  it("limits per API key, independently of the quota", async () => {
    const { app } = await makeApp({ env: { RATE_LIMIT_KEY_MAX: "2" } });
    assert.equal((await scan(app)).statusCode, 200);
    assert.equal((await scan(app)).statusCode, 200);
    const res = await scan(app);
    assert.equal(res.statusCode, 429);
    assert.ok(res.headers["retry-after"]);
  });

  it("throttles key guessing per IP", async () => {
    const { app } = await makeApp({ env: { RATE_LIMIT_KEY_MAX: "2" } });
    assert.equal((await scan(app, { key: "guess1" })).statusCode, 401);
    assert.equal((await scan(app, { key: "guess2" })).statusCode, 401);
    assert.equal((await scan(app, { key: "guess3" })).statusCode, 429);
  });

  it("uses the forwarded client IP only when the proxy is trusted", async () => {
    const forwarded = (n) => ({ "x-forwarded-for": `10.0.0.${n}` });

    // Untrusted: the header is ignored, so both "clients" share one bucket.
    const open = await makeApp({ env: { RATE_LIMIT_KEY_MAX: "1" } });
    await scan(open.app, { key: "g1", extraHeaders: forwarded(1) });
    assert.equal((await scan(open.app, { key: "g2", extraHeaders: forwarded(2) })).statusCode, 429);

    // Trusted: each forwarded IP gets its own bucket.
    const behind = await makeApp({ env: { RATE_LIMIT_KEY_MAX: "1", TRUST_PROXY: "true" } });
    await scan(behind.app, { key: "g1", extraHeaders: forwarded(1) });
    assert.equal((await scan(behind.app, { key: "g2", extraHeaders: forwarded(2) })).statusCode, 401);
  });
});

describe("CORS", () => {
  const preflight = (app, origin) =>
    app.inject({
      method: "OPTIONS",
      url: "/ocr",
      headers: { origin, "access-control-request-method": "POST" },
    });

  it("is closed when no origin is allowed (production default)", async () => {
    const { app } = await makeApp({ config: { corsOrigin: false } });
    assert.equal((await preflight(app, "https://evil.example")).headers["access-control-allow-origin"], undefined);
  });

  it("only allows the configured origins", async () => {
    const { app } = await makeApp({ config: { corsOrigin: ["https://app.example"] } });
    assert.equal(
      (await preflight(app, "https://app.example")).headers["access-control-allow-origin"],
      "https://app.example"
    );
    assert.equal((await preflight(app, "https://evil.example")).headers["access-control-allow-origin"], undefined);
  });
});
