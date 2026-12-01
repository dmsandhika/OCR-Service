import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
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
