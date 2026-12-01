import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../../src/config/limits.js";

// Guards against configuration drifting out of the docs: every environment variable the code
// reads must be documented in .env.example, and (unless the container fixes it) passed through
// docker-compose.yml. Otherwise a setting in .env silently does nothing under Docker.

const root = new URL("../../", import.meta.url).pathname;

function sourceFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sourceFiles(path) : path.endsWith(".js") ? [path] : [];
  });
}

const used = new Set();
for (const file of [...sourceFiles(join(root, "src")), ...sourceFiles(join(root, "scripts"))]) {
  for (const [, name] of readFileSync(file, "utf-8").matchAll(/(?:process\.env|\benv)\.([A-Z][A-Z0-9_]+)/g)) used.add(name);
}

// Fixed inside the container image / compose file, so they are deliberately not passed through.
const FIXED_IN_CONTAINER = new Set(["NODE_ENV", "API_KEYS_PATH", "TESSDATA_CACHE_PATH", "USAGE_PATH", "ACCOUNTS_PATH", "PORT"]);

describe("configuration docs", () => {
  const example = readFileSync(join(root, ".env.example"), "utf-8");
  const compose = readFileSync(join(root, "docker-compose.yml"), "utf-8");

  it("finds the variables the code reads (sanity check of this test)", () => {
    assert.ok(used.size > 25);
    assert.ok(used.has("QUOTA_HOURLY") && used.has("SESSION_SECRET"));
  });

  it("documents every variable in .env.example", () => {
    const missing = [...used].filter((name) => !new RegExp(`^#?\\s*${name}=`, "m").test(example));
    assert.deepEqual(missing, [], `add to .env.example: ${missing.join(", ")}`);
  });

  it("passes every tunable variable through docker-compose.yml", () => {
    const missing = [...used].filter((name) => !FIXED_IN_CONTAINER.has(name) && !compose.includes(`${name}=`));
    assert.deepEqual(missing, [], `add to docker-compose.yml environment: ${missing.join(", ")}`);
  });

  it("keeps the defaults shown in .env.example equal to the real defaults", () => {
    const shown = (name) => example.match(new RegExp(`^#?\\s*${name}=(.*)$`, "m"))?.[1].trim();
    const config = loadConfig({});

    assert.equal(Number(shown("QUOTA_HOURLY")), config.quotaDefaults.hourly);
    assert.equal(Number(shown("QUOTA_DAILY")), config.quotaDefaults.daily);
    assert.equal(Number(shown("QUOTA_MONTHLY")), config.quotaDefaults.monthly);
    assert.equal(Number(shown("MAX_FILE_MB")) * 1024 * 1024, config.maxFileBytes);
    assert.equal(Number(shown("MAX_BULK_FILES")), config.maxBulkFiles);
    assert.equal(Number(shown("MAX_IMAGE_MEGAPIXELS")) * 1e6, config.maxPixels);
    assert.equal(Number(shown("RATE_LIMIT_KEY_MAX")), config.rateLimitKey);
    assert.equal(Number(shown("RATE_LIMIT_MAX")), config.rateLimitIp);
    assert.equal(Number(shown("DEMO_IP_PER_HOUR")), config.demo.ipPerHour);
    assert.equal(Number(shown("DEMO_GLOBAL_HOURLY")), config.demo.globalHourly);
    assert.equal(Number(shown("DEMO_GLOBAL_DAILY")), config.demo.globalDaily);
    assert.equal(Number(shown("GITHUB_MIN_ACCOUNT_AGE_DAYS")), config.github.minAccountAgeDays);
    assert.equal(Number(shown("KEY_REGEN_PER_DAY")), config.github.regenPerDay);
    assert.equal(Number(shown("LOG_RETENTION_DAYS")), config.privacy.logRetentionDays);
    assert.equal(shown("CONTACT_URL"), config.demo.contactUrl);
    assert.equal(shown("REPO_URL"), config.demo.repoUrl);
    assert.equal(shown("USAGE_PATH"), config.usagePath);
    assert.equal(shown("ACCOUNTS_PATH"), config.github.accountsPath);
  });
});
