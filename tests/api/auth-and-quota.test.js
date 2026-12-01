import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { hashKey } from "../../src/config/apiKeys.js";
import { OcrBusyError } from "../../src/services/ocr.service.js";
import { KEY, closeAll, makeApp, scan, pngBuffer } from "./helpers.js";

after(closeAll);

describe("API key auth", () => {
  it("rejects a missing or wrong key before doing any work", async () => {
    const { app, calls } = await makeApp();
    assert.equal((await scan(app, { key: null })).statusCode, 401);
    assert.equal((await scan(app, { key: "nope" })).statusCode, 401);
    assert.equal(calls.length, 0);
  });

  it("accepts a valid key and reports the remaining quota in headers", async () => {
    const { app } = await makeApp();
    const res = await scan(app);

    assert.equal(res.statusCode, 200);
    assert.equal(res.json().text, "hello");
    assert.equal(res.headers["x-quota-hourly-limit"], "50");
    assert.equal(res.headers["x-quota-hourly-remaining"], "49");
    assert.equal(res.headers["x-quota-daily-remaining"], "299");
    assert.equal(res.headers["x-quota-monthly-remaining"], "2999");
  });

  it("never lets OCR responses (personal data) be cached", async () => {
    const { app } = await makeApp();
    const res = await scan(app);
    assert.equal(res.headers["cache-control"], "no-store");
    assert.equal(res.headers["x-content-type-options"], "nosniff");
  });

  it("still accepts legacy plaintext keys, and ignores disabled ones", async () => {
    const { app } = await makeApp({
      keys: [
        { platform: "legacy", key: KEY },
        { platform: "off", keyHash: hashKey("disabled-key"), disabled: true },
      ],
    });
    assert.equal((await scan(app)).statusCode, 200);
    assert.equal((await scan(app, { key: "disabled-key" })).statusCode, 401);
  });

  it("picks up new and revoked keys without a restart", async () => {
    const { app, keysPath } = await makeApp();
    const { writeFileSync } = await import("node:fs");
    assert.equal((await scan(app, { key: "late-key" })).statusCode, 401);

    await new Promise((resolve) => setTimeout(resolve, 20)); // make sure the mtime changes
    writeFileSync(keysPath, JSON.stringify({ keys: [{ platform: "late", keyHash: hashKey("late-key") }] }));

    assert.equal((await scan(app, { key: "late-key" })).statusCode, 200);
    assert.equal((await scan(app)).statusCode, 401); // the original key was removed
  });
});

describe("quotas", () => {
  it("returns 429 with Retry-After once the hourly quota is used up", async () => {
    const { app, calls } = await makeApp({ env: { QUOTA_HOURLY: "2" } });
    assert.equal((await scan(app)).statusCode, 200);
    assert.equal((await scan(app)).statusCode, 200);

    const res = await scan(app);
    assert.equal(res.statusCode, 429);
    assert.equal(res.json().window, "hourly");
    assert.equal(res.json().limit, 2);
    assert.ok(Number(res.headers["retry-after"]) > 0);
    assert.ok(Date.parse(res.json().resetAt) > Date.now());
    assert.equal(calls.length, 2); // the third request never reached the OCR engine
  });

  it("lets a key override the defaults, and null means unlimited", async () => {
    const { app } = await makeApp({
      keys: [{ platform: "vip", keyHash: hashKey(KEY), hourlyLimit: null, dailyLimit: null, monthlyLimit: null }],
    });
    for (let i = 0; i < 5; i++) assert.equal((await scan(app)).statusCode, 200);
    assert.equal((await scan(app)).headers["x-quota-hourly-limit"], undefined);
  });

  it("refunds the scan when OCR fails, so errors do not cost quota", async () => {
    const { app, quota } = await makeApp({
      recognize: async () => {
        throw new Error("boom");
      },
    });
    const res = await scan(app);
    assert.equal(res.statusCode, 500);
    assert.equal(res.json().error, "Failed to process image"); // no internal details leak
    assert.equal(quota.snapshot("test", { hourly: 50 }).hourly.remaining, 50);
  });

  it("answers 503 + Retry-After when the OCR queue is full, and refunds", async () => {
    const { app, quota } = await makeApp({
      recognize: async () => {
        throw new OcrBusyError();
      },
    });
    const res = await scan(app);
    assert.equal(res.statusCode, 503);
    assert.equal(res.headers["retry-after"], "5");
    assert.equal(quota.snapshot("test", { hourly: 50 }).hourly.remaining, 50);
  });
});

describe("bulk scanning", () => {
  const files = async (n) => {
    const parts = [];
    for (let i = 0; i < n; i++) parts.push({ name: "files", value: await pngBuffer(), filename: `f${i}.png` });
    return parts;
  };

  it("rejects the whole request when the quota cannot cover every file", async () => {
    const { app, calls } = await makeApp({ env: { QUOTA_HOURLY: "2" } });
    const res = await scan(app, { url: "/ocr/bulk", parts: await files(3) });
    assert.equal(res.statusCode, 429);
    assert.equal(calls.length, 0);
  });

  it("charges one scan per processed file and skips (and does not charge) bad images", async () => {
    const { app, quota } = await makeApp();
    const parts = [...(await files(2)), { name: "files", value: Buffer.from("not an image at all"), filename: "x.png" }];
    const res = await scan(app, { url: "/ocr/bulk", parts });

    assert.equal(res.statusCode, 200);
    assert.equal(res.json().total, 3);
    assert.equal(res.json().successful, 2);
    assert.match(res.json().results[2].error, /Unsupported file/);
    assert.equal(quota.snapshot("test", { hourly: 50 }).hourly.remaining, 48);
  });

  it("refuses more files than the configured maximum", async () => {
    const { app } = await makeApp({ config: { maxBulkFiles: 2 } });
    const res = await scan(app, { url: "/ocr/bulk", parts: await files(3) });
    assert.equal(res.statusCode, 413);
    assert.match(res.json().error, /Too many files/);

    // Far beyond the cap the parser aborts the upload; still a clean 413, not a 500.
    const flood = await scan(app, { url: "/ocr/bulk", parts: await files(6) });
    assert.equal(flood.statusCode, 413);
  });
});
