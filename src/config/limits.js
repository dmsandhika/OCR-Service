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

    // Shown on /privacy. Set these before going public: the policy names who runs the service and
    // how to reach them.
    privacy: {
      operator: env.OPERATOR_NAME || "",
      email: env.PRIVACY_EMAIL || "",
      logRetentionDays: int(env.LOG_RETENTION_DAYS, 30),
    },

    // Self-service API keys: "Sign in with GitHub" -> one key per account. Needs a GitHub OAuth App
    // (client id + secret). Without them the feature is off and keys are issued with `generate-key`.
    github: {
      clientId: env.GITHUB_CLIENT_ID || "",
      clientSecret: env.GITHUB_CLIENT_SECRET || "",
      // Throwaway accounts are the obvious way to farm free keys: require a minimum account age.
      minAccountAgeDays: int(env.GITHUB_MIN_ACCOUNT_AGE_DAYS, 7),
      // Signs the login cookie. Required in production so sessions survive restarts.
      sessionSecret: env.SESSION_SECRET || "",
      // Public https origin of this service; must match the OAuth App's callback URL host.
      publicUrl: (env.PUBLIC_URL || "").replace(/\/+$/, ""),
      accountsPath: env.ACCOUNTS_PATH || "./data/accounts.json",
      // How often one account may (re)generate its key per 24h (limits quota-reset tricks too:
      // the quota belongs to the account, not to the key).
      regenPerDay: int(env.KEY_REGEN_PER_DAY, 3),
    },
  };
}
