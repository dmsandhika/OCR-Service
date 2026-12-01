import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config/limits.js";
import { createApiKeyStore, hashKey } from "../../src/config/apiKeys.js";
import { createQuotaStore } from "../../src/services/quota.js";

export const KEY = "ocr_test_key_123";
const apps = [];

export const closeAll = () => Promise.all(apps.splice(0).map((app) => app.close()));

export const pngBuffer = (width = 20, height = 20) =>
  sharp({ create: { width, height, channels: 3, background: "#ffffff" } }).png().toBuffer();

// Serialises fields/files to a multipart body using Node's own FormData.
export async function form(parts) {
  const data = new FormData();
  for (const { name, value, filename } of parts) {
    if (Buffer.isBuffer(value)) data.append(name, new Blob([value], { type: "image/png" }), filename || "scan.png");
    else data.append(name, value);
  }
  const response = new Response(data);
  return {
    payload: Buffer.from(await response.arrayBuffer()),
    headers: { "content-type": response.headers.get("content-type") },
  };
}

// An app wired to a stub OCR function and throwaway key/usage files in a temp dir.
export async function makeApp({ env = {}, config = {}, keys, recognize, verifyCaptcha, github, accountsPath } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ocr-api-"));
  const keysPath = join(dir, "api-keys.json");
  writeFileSync(keysPath, JSON.stringify({ keys: keys || [{ platform: "test", keyHash: hashKey(KEY) }] }));

  const base = loadConfig({ RATE_LIMIT_KEY_MAX: "1000", RATE_LIMIT_MAX: "1000", ...env });
  const cfg = {
    ...base,
    ...config,
    github: { ...base.github, accountsPath: accountsPath || join(dir, "accounts.json"), ...config.github },
  };
  const calls = [];
  const stub = recognize || (async (buffer, options) => {
    calls.push(options);
    return { text: options.documentType === "ktp" ? "NIK : 3171012304950001" : "hello", confidence: 90 };
  });
  const wrapped = recognize ? async (...args) => { calls.push(args[1]); return recognize(...args); } : stub;

  const quota = createQuotaStore({ path: join(dir, "usage.json"), flushMs: 1e9 });
  const apiKeys = createApiKeyStore({ path: keysPath, defaults: cfg.quotaDefaults, recheckMs: 0, production: true });
  const app = await buildApp({ logger: false, config: cfg, recognize: wrapped, apiKeys, quota, verifyCaptcha, github });
  apps.push(app);
  return { app, quota, calls, dir, keysPath, accountsPath: cfg.github.accountsPath };
}

export async function scan(app, { key = KEY, parts, url = "/ocr", extraHeaders = {} } = {}) {
  const body = await form(parts || [{ name: "file", value: await pngBuffer() }]);
  return app.inject({
    method: "POST",
    url,
    headers: { ...(key ? { "x-api-key": key } : {}), ...body.headers, ...extraHeaders },
    payload: body.payload,
  });
}

export const GITHUB_ENV = {
  GITHUB_CLIENT_ID: "cid",
  GITHUB_CLIENT_SECRET: "csecret",
  SESSION_SECRET: "test-session-secret",
  PUBLIC_URL: "https://ocr.example.com",
};

// A GitHub stand-in: no network, records what the server asked of it.
export function stubGithub({ id = 4242, login = "octocat", createdAt = "2020-01-01T00:00:00Z", fail = false } = {}) {
  const calls = { exchanged: [], revoked: 0 };
  return {
    calls,
    exchangeCode: async (args) => {
      calls.exchanged.push(args);
      if (fail) throw new Error("github is down");
      return "gh-token";
    },
    fetchUser: async () => ({ id, login, createdAt }),
    revokeToken: async () => {
      calls.revoked++;
    },
  };
}

// Runs the whole OAuth round trip against the stub and returns the session cookie header value.
export async function signIn(app) {
  const start = await app.inject({ method: "GET", url: "/auth/github" });
  const state = new URL(start.headers.location).searchParams.get("state");
  const stateCookie = start.cookies.find((c) => c.name === "ocr_oauth");
  const callback = await app.inject({
    method: "GET",
    url: `/auth/github/callback?code=abc&state=${state}`,
    headers: { cookie: `ocr_oauth=${stateCookie.value}` },
  });
  const session = callback.cookies.find((c) => c.name === "ocr_session");
  return { start, callback, state, stateCookie, cookie: session ? `ocr_session=${session.value}` : null };
}

export const asUser = (cookie, extra = {}) => ({ cookie, ...extra });
