import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import crypto from "node:crypto";
import { hashKey } from "../src/config/apiKeys.js";

const CONFIG_PATH = process.env.API_KEYS_PATH || "./config/api-keys.json";

const USAGE = `Usage: npm run generate-key -- <platform-name> [--hourly N] [--daily N] [--monthly N]

  Limits are scans per UTC hour / day / month. Use "unlimited" to remove one.
  Anything you leave out uses the server default (QUOTA_HOURLY / QUOTA_DAILY / QUOTA_MONTHLY).`;

const args = process.argv.slice(2);
const platform = args.find((a) => !a.startsWith("--"));

if (!platform) {
  console.error(USAGE);
  process.exit(1);
}

const entry = { platform };
for (const window of ["hourly", "daily", "monthly"]) {
  const at = args.indexOf(`--${window}`);
  if (at === -1) continue;
  const raw = args[at + 1];
  if (raw === "unlimited") entry[`${window}Limit`] = null;
  else if (/^\d+$/.test(raw ?? "")) entry[`${window}Limit`] = Number(raw);
  else {
    console.error(`--${window} needs a number or "unlimited"\n\n${USAGE}`);
    process.exit(1);
  }
}

const config = existsSync(CONFIG_PATH) ? JSON.parse(readFileSync(CONFIG_PATH, "utf-8")) : { keys: [] };

if (config.keys.some((existing) => existing.platform === platform)) {
  console.error(`Platform "${platform}" already has a key in ${CONFIG_PATH}`);
  process.exit(1);
}

const key = `ocr_${crypto.randomBytes(24).toString("hex")}`;
// Only the hash is stored: the key itself cannot be recovered later, so it is shown once.
config.keys.push({ ...entry, keyHash: hashKey(key) });

mkdirSync(dirname(CONFIG_PATH), { recursive: true });
writeFileSync(CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`);

console.log(`Added key for "${platform}" to ${CONFIG_PATH}.`);
console.log("Copy it now — only its hash is stored, so it cannot be shown again:\n");
console.log(key);
console.log("\nThe running server picks the change up automatically (no restart needed).");
