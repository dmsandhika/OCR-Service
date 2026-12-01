import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createQuotaStore } from "../../src/services/quota.js";
import { sniffImageType } from "../../src/services/image-guard.js";
import { loadConfig } from "../../src/config/limits.js";
import { pngBuffer } from "./helpers.js";

const at = (iso) => () => new Date(iso);

describe("quota store", () => {
  const limits = { hourly: 2, daily: 3, monthly: 100 };

  it("resets each window when its period rolls over", () => {
    let clock = "2026-12-01T10:30:00Z";
    const quota = createQuotaStore({ now: () => new Date(clock) });

    quota.consume("k", 2);
    const blocked = quota.check("k", limits, 1);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.window, "hourly");
    assert.equal(blocked.resetAt, "2026-12-01T11:00:00.000Z");
    assert.equal(blocked.retryAfter, 30 * 60);

    clock = "2026-12-01T11:00:00Z"; // next hour: hourly resets, daily keeps counting
    assert.equal(quota.check("k", limits, 1).ok, true);
    quota.consume("k", 1);
    const daily = quota.check("k", limits, 1);
    assert.equal(daily.window, "daily");
    assert.equal(daily.resetAt, "2026-12-02T00:00:00.000Z");

    clock = "2027-01-01T00:00:00Z"; // new year, new month
    assert.equal(quota.check("k", limits, 1).ok, true);
    quota.close();
  });

  it("refunds without going below zero", () => {
    const quota = createQuotaStore({ now: at("2026-12-01T10:00:00Z") });
    quota.consume("k", 1);
    quota.refund("k", 5);
    assert.equal(quota.snapshot("k", limits).hourly.remaining, 2);
    quota.close();
  });

  it("keeps its counts across restarts and drops last month's entries", () => {
    const path = join(mkdtempSync(join(tmpdir(), "ocr-usage-")), "usage.json");
    const first = createQuotaStore({ path, now: at("2026-12-01T10:00:00Z") });
    first.consume("k", 2);
    first.close(); // flushes to disk

    const second = createQuotaStore({ path, now: at("2026-12-01T10:05:00Z") });
    assert.equal(second.check("k", limits, 1).ok, false);
    second.close();

    const nextMonth = createQuotaStore({ path, now: at("2027-01-05T00:00:00Z") });
    assert.equal(nextMonth.check("k", limits, 1).ok, true);
    nextMonth.close();
  });

  it("drops last month's counters while running (not just at restart), and saves that", () => {
    const path = join(mkdtempSync(join(tmpdir(), "ocr-usage-")), "usage.json");
    let clock = "2026-12-31T23:00:00Z";
    const quota = createQuotaStore({ path, now: () => new Date(clock) });
    quota.consume("gh:7", 1);
    quota.flush();
    assert.match(readFileSync(path, "utf-8"), /gh:7/);

    clock = "2027-01-01T00:00:05Z"; // new month, same process, user did not come back
    quota.flush();
    assert.doesNotMatch(readFileSync(path, "utf-8"), /gh:7/);
    quota.close();
  });

  it("survives a corrupt usage file", () => {
    const path = join(mkdtempSync(join(tmpdir(), "ocr-usage-")), "usage.json");
    writeFileSync(path, "{not json");
    const quota = createQuotaStore({ path });
    assert.equal(quota.check("k", limits, 1).ok, true);
    quota.close();
  });
});

describe("image type sniffing", () => {
  it("recognises images by their bytes", async () => {
    assert.equal(sniffImageType(await pngBuffer()), "png");
    assert.equal(sniffImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])), "jpeg");
    assert.equal(sniffImageType(Buffer.from("RIFF\0\0\0\0WEBPVP8 ")), "webp");
    assert.equal(sniffImageType(Buffer.from("<html><body>hello</body></html>")), null);
    assert.equal(sniffImageType(Buffer.alloc(0)), null);
  });
});

describe("configuration", () => {
  it("has safe defaults for a public instance", () => {
    const config = loadConfig({});
    assert.equal(config.maxFileBytes, 8 * 1024 * 1024);
    assert.equal(config.maxBulkFiles, 5);
    assert.deepEqual(config.quotaDefaults, { hourly: 50, daily: 300, monthly: 3000 });
    assert.equal(config.trustProxy, false);
    assert.equal(config.corsOrigin, true); // development
    assert.equal(loadConfig({ NODE_ENV: "production" }).corsOrigin, false);
  });

  it("parses overrides", () => {
    const config = loadConfig({
      QUOTA_HOURLY: "10",
      QUOTA_DAILY: "unlimited",
      TRUST_PROXY: "1",
      CORS_ORIGINS: "https://a.example, https://b.example",
    });
    assert.equal(config.quotaDefaults.hourly, 10);
    assert.equal(config.quotaDefaults.daily, null);
    assert.equal(config.trustProxy, 1);
    assert.deepEqual(config.corsOrigin, ["https://a.example", "https://b.example"]);
  });
});

describe("signed cookies", () => {
  it("round-trips a payload and rejects tampering, other secrets and expired tokens", async () => {
    const { createSigner, parseCookies, serializeCookie } = await import("../../src/services/session.js");
    const signer = createSigner("secret-a");

    const token = signer.sign({ sub: "42" });
    assert.equal(signer.verify(token).sub, "42");
    assert.equal(signer.verify(`${token}x`), null);
    assert.equal(signer.verify(token.replace(/^[^.]+/, "e30")), null); // swapped body, old signature
    assert.equal(createSigner("secret-b").verify(token), null);
    assert.equal(signer.verify(signer.sign({ sub: "1", exp: Math.floor(Date.now() / 1000) - 5 })), null);
    assert.equal(signer.verify(undefined), null);

    assert.deepEqual(parseCookies("a=1; ocr_session=x%20y; broken"), { a: "1", ocr_session: "x y" });
    assert.match(serializeCookie("n", "v", { maxAge: 60, secure: true }), /HttpOnly; SameSite=Lax; Max-Age=60; Secure$/);
  });
});

describe("account store", () => {
  it("issues a key whose plaintext is not kept, honours the daily rotation limit, and frees the slot after 24h", async () => {
    const { createAccountStore } = await import("../../src/services/accounts.js");
    let clock = new Date("2026-12-01T10:00:00Z");
    const store = createAccountStore({ defaults: { hourly: 50, daily: 300, monthly: 3000 }, now: () => clock });
    store.upsert({ id: 7, login: "ada", createdAt: "2019-01-01T00:00:00Z" });

    const first = store.issueKey(7, { maxPerDay: 2 });
    assert.match(first.key, /^ocr_/);
    assert.equal(store.lookupKey(first.key).platform, "gh:7");
    assert.deepEqual(store.lookupKey(first.key).limits, { hourly: 50, daily: 300, monthly: 3000 });
    assert.equal(JSON.stringify(store.get(7)).includes(first.key), false);

    assert.equal(store.issueKey(7, { maxPerDay: 2 }).ok, true);
    const blocked = store.issueKey(7, { maxPerDay: 2 });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.retryAfter, 24 * 3600);

    clock = new Date("2026-12-02T10:00:01Z");
    assert.equal(store.issueKey(7, { maxPerDay: 2 }).ok, true);
    assert.equal(store.lookupKey(first.key), undefined); // rotated away
  });
});
