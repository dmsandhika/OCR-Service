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
export async function makeApp({ env = {}, config = {}, keys, recognize, verifyCaptcha } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ocr-api-"));
  const keysPath = join(dir, "api-keys.json");
  writeFileSync(keysPath, JSON.stringify({ keys: keys || [{ platform: "test", keyHash: hashKey(KEY) }] }));

  const cfg = { ...loadConfig({ RATE_LIMIT_KEY_MAX: "1000", RATE_LIMIT_MAX: "1000", ...env }), ...config };
  const calls = [];
  const stub = recognize || (async (buffer, options) => {
    calls.push(options);
    return { text: options.documentType === "ktp" ? "NIK : 3171012304950001" : "hello", confidence: 90 };
  });
  const wrapped = recognize ? async (...args) => { calls.push(args[1]); return recognize(...args); } : stub;

  const quota = createQuotaStore({ path: join(dir, "usage.json"), flushMs: 1e9 });
  const apiKeys = createApiKeyStore({ path: keysPath, defaults: cfg.quotaDefaults, recheckMs: 0, production: true });
  const app = await buildApp({ logger: false, config: cfg, recognize: wrapped, apiKeys, quota, verifyCaptcha });
  apps.push(app);
  return { app, quota, calls, dir, keysPath };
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
