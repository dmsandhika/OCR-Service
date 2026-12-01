// All operational limits in one place, read from environment variables.
// Defaults are sized for a small public instance (see README "Running it publicly").

const int = (value, fallback) => {
  const n = Number(value);
  return value !== undefined && value !== "" && Number.isFinite(n) ? n : fallback;
};

// "0", "none" and "unlimited" mean "no limit" (null); unset means "use the default".
function quotaValue(value, fallback) {
  if (value === undefined || value === "") return fallback;
  if (/^(0|none|unlimited)$/i.test(String(value).trim())) return null;
  return int(value, fallback);
}

// Express-style: "true", a hop count ("1"), or a comma-separated list of proxy IPs/CIDRs.
function parseTrustProxy(value) {
  if (value === undefined || value === "" || value === "false") return false;
  if (value === "true") return true;
  if (/^\d+$/.test(value)) return Number(value);
  return value.split(",").map((s) => s.trim()).filter(Boolean);
}

// CORS_ORIGINS=https://a.com,https://b.com  (or "*"). Unset: open in development, closed in
// production -- server-to-server callers (the npm/PHP clients) do not need CORS at all.
function parseCorsOrigin(value, nodeEnv) {
  if (value === undefined || value === "") return nodeEnv === "production" ? false : true;
  if (value.trim() === "*") return true;
  return value.split(",").map((s) => s.trim()).filter(Boolean);
}

export function loadConfig(env = process.env) {
  return {
    maxFileBytes: int(env.MAX_FILE_MB, 8) * 1024 * 1024,
    maxBulkFiles: int(env.MAX_BULK_FILES, 5),
    maxPixels: int(env.MAX_IMAGE_MEGAPIXELS, 40) * 1_000_000,

    // Per-IP limit for everything except the OCR routes (health, docs).
    rateLimitIp: int(env.RATE_LIMIT_MAX, 120),
    // Per-API-key limit for the OCR routes, per minute.
    rateLimitKey: int(env.RATE_LIMIT_KEY_MAX, 10),

    // Scans allowed per API key, in fixed UTC windows. A key can override each one.
    quotaDefaults: {
      hourly: quotaValue(env.QUOTA_HOURLY, 50),
      daily: quotaValue(env.QUOTA_DAILY, 300),
      monthly: quotaValue(env.QUOTA_MONTHLY, 3000),
    },
    usagePath: env.USAGE_PATH || "./data/usage.json",

    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    corsOrigin: parseCorsOrigin(env.CORS_ORIGINS, env.NODE_ENV),
    production: env.NODE_ENV === "production",

    // Public landing page + "try it" demo, which needs no API key. It is protected by its own
    // per-IP limit, a global cap shared by all visitors, and (optionally) a Cloudflare Turnstile
    // captcha. DEMO_ENABLED=false serves only the API.
    demo: {
      enabled: env.DEMO_ENABLED !== "false",
      ipPerHour: int(env.DEMO_IP_PER_HOUR, 10),
      globalHourly: int(env.DEMO_GLOBAL_HOURLY, 60),
      globalDaily: int(env.DEMO_GLOBAL_DAILY, 500),
      turnstileSiteKey: env.TURNSTILE_SITE_KEY || "",
      turnstileSecret: env.TURNSTILE_SECRET || "",
      contactUrl: env.CONTACT_URL || "https://github.com/dmsandhika/OCR-Service/issues",
      repoUrl: env.REPO_URL || "https://github.com/dmsandhika/OCR-Service",
    },
  };
}
