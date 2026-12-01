import { existsSync, readFileSync, statSync } from "node:fs";
import crypto from "node:crypto";

export const hashKey = (key) => crypto.createHash("sha256").update(String(key)).digest("hex");

const NO_LIMITS = { hourly: null, daily: null, monthly: null };

// API keys live in a JSON file:
//   { "keys": [ { "platform": "web-app", "keyHash": "<sha256>", "dailyLimit": 500 }, ... ] }
//
// - Keys are stored as SHA-256 hashes (`keyHash`), so a leaked file does not leak usable keys.
//   Legacy entries with a plaintext `key` still work.
// - The file is re-read when it changes (checked at most every `recheckMs`), so keys can be
//   added, revoked (`"disabled": true` or delete the entry) or re-limited without a restart.
// - `hourlyLimit` / `dailyLimit` / `monthlyLimit` override the defaults; `null` means unlimited.
export function createApiKeyStore({
  path = process.env.API_KEYS_PATH || "./config/api-keys.json",
  defaults = NO_LIMITS,
  recheckMs = 2000,
  production = process.env.NODE_ENV === "production",
} = {}) {
  let byHash = new Map();
  let mtime = -1;
  let lastCheck = 0;
  let generatedKey = null;

  const limitsFor = (entry) => {
    const pick = (name) => (`${name}Limit` in entry ? entry[`${name}Limit`] : defaults[name]);
    return { hourly: pick("hourly"), daily: pick("daily"), monthly: pick("monthly") };
  };

  function load() {
    if (!existsSync(path)) {
      // Development convenience only: never hand out a key in production.
      if (!production && !generatedKey) generatedKey = crypto.randomBytes(24).toString("hex");
      byHash = generatedKey
        ? new Map([[hashKey(generatedKey), { platform: "temporary-dev", limits: NO_LIMITS }]])
        : new Map();
      mtime = -1;
      return;
    }

    const { keys = [] } = JSON.parse(readFileSync(path, "utf-8"));
    const next = new Map();
    for (const entry of keys) {
      if (entry.disabled) continue;
      const hash = entry.keyHash || (entry.key ? hashKey(entry.key) : null);
      if (hash) next.set(hash, { platform: entry.platform, limits: limitsFor(entry) });
    }
    byHash = next;
    mtime = statSync(path).mtimeMs;
  }

  function reloadIfChanged() {
    const now = Date.now();
    if (now - lastCheck < recheckMs) return;
    lastCheck = now;
    try {
      const current = existsSync(path) ? statSync(path).mtimeMs : -1;
      if (current !== mtime) load();
    } catch {
      // A half-written or invalid file must not lock everyone out: keep the last good keys.
    }
  }

  load(); // fail fast on a malformed file at startup

  return {
    lookup(key) {
      reloadIfChanged();
      if (typeof key !== "string" || !key) return undefined;
      return byHash.get(hashKey(key));
    },
    get generatedKey() {
      return generatedKey;
    },
    get size() {
      return byHash.size;
    },
  };
}

// One lookup over every source of keys: the admin file (`generate-key`) first, then self-service
// accounts. The auth middleware only ever talks to this.
export function createKeyResolver(adminKeys, accounts = null) {
  return {
    lookup: (key) => adminKeys.lookup(key) || accounts?.lookupKey(key),
    get generatedKey() {
      return adminKeys.generatedKey;
    },
    get size() {
      return adminKeys.size + (accounts?.size ?? 0);
    },
  };
}
