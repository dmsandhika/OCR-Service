import crypto from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { hashKey } from "../config/apiKeys.js";

// Self-service accounts (one per GitHub user) and their single active API key.
// Persisted as one JSON file, written atomically on every change; changes are rare (sign-ups and
// key rotations), and everything else is served from memory. Single-process, like the quotas.
//
// Only the key's SHA-256 hash is stored. Quotas belong to the *account*, so rotating a key never
// resets usage. An account can be given its own limits or blocked by editing the file while the
// server is stopped ("hourlyLimit" / "dailyLimit" / "monthlyLimit" / "disabled": true).

const DAY_MS = 24 * 60 * 60 * 1000;

export function createAccountStore({ path, defaults, now = () => new Date() } = {}) {
  const accounts = new Map(); // githubId (string) -> account
  let byHash = new Map(); // key hash -> account

  if (path && existsSync(path)) {
    const saved = JSON.parse(readFileSync(path, "utf-8"));
    for (const [id, account] of Object.entries(saved.accounts || {})) accounts.set(id, account);
  }

  const reindex = () => {
    byHash = new Map();
    for (const account of accounts.values()) if (account.keyHash) byHash.set(account.keyHash, account);
  };
  reindex();

  function save() {
    if (!path) return;
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify({ accounts: Object.fromEntries(accounts) }, null, 2));
    renameSync(tmp, path);
  }

  const limitsFor = (account) => {
    const pick = (name) => (`${name}Limit` in account ? account[`${name}Limit`] : defaults[name]);
    return { hourly: pick("hourly"), daily: pick("daily"), monthly: pick("monthly") };
  };

  return {
    get(githubId) {
      return accounts.get(String(githubId)) || null;
    },

    upsert({ id, login, createdAt }) {
      const key = String(id);
      const existing = accounts.get(key);
      const account = existing || { githubId: id, createdAt: now().toISOString(), issuedAt: [] };
      account.login = login; // logins can be renamed; the numeric id is the identity
      account.githubCreatedAt = createdAt;
      accounts.set(key, account);
      save();
      return account;
    },

    // Creates or rotates the account's key. The plaintext is returned once and never stored.
    issueKey(githubId, { maxPerDay }) {
      const account = accounts.get(String(githubId));
      if (!account || account.disabled) return { ok: false, reason: "unavailable" };

      const cutoff = now().getTime() - DAY_MS;
      account.issuedAt = (account.issuedAt || []).filter((iso) => Date.parse(iso) > cutoff);
      if (account.issuedAt.length >= maxPerDay) {
        const retryAfter = Math.ceil((Date.parse(account.issuedAt[0]) + DAY_MS - now().getTime()) / 1000);
        return { ok: false, reason: "cooldown", retryAfter: Math.max(1, retryAfter) };
      }

      const key = `ocr_${crypto.randomBytes(24).toString("hex")}`;
      account.keyHash = hashKey(key);
      account.keyPrefix = key.slice(0, 8);
      account.keyCreatedAt = now().toISOString();
      account.issuedAt.push(account.keyCreatedAt);
      reindex();
      save();
      return { ok: true, key, prefix: account.keyPrefix };
    },

    revokeKey(githubId) {
      const account = accounts.get(String(githubId));
      if (!account?.keyHash) return false;
      delete account.keyHash;
      delete account.keyPrefix;
      delete account.keyCreatedAt;
      reindex();
      save();
      return true;
    },

    // Removes everything stored about the account (login, GitHub id, key hash, history). The
    // account's usage counters are not touched here: they only hold counts, expire at the end of
    // the month, and keeping them stops "delete and sign up again" from resetting the quota.
    deleteAccount(githubId) {
      const removed = accounts.delete(String(githubId));
      if (removed) {
        reindex();
        save();
      }
      return removed;
    },

    // For the API-key resolver: undefined for unknown keys and for disabled accounts.
    lookupKey(key) {
      if (typeof key !== "string" || !key) return undefined;
      const account = byHash.get(hashKey(key));
      if (!account || account.disabled) return undefined;
      return { platform: `gh:${account.githubId}`, limits: limitsFor(account) };
    },

    limitsFor,
    get size() {
      return byHash.size;
    },
  };
}
