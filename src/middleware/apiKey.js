// Runs as an `onRequest` hook, i.e. before the multipart body is read: a request with a bad key
// or an exhausted quota is rejected without buffering its upload.

export function sendQuotaExceeded(reply, check) {
  const names = { hourly: "hour", daily: "day", monthly: "month" };
  return reply
    .code(429)
    .header("Retry-After", String(check.retryAfter))
    .send({
      error: `Quota exceeded: ${check.limit} scans per ${names[check.window]}`,
      window: check.window,
      limit: check.limit,
      resetAt: check.resetAt,
    });
}

// X-Quota-Hourly-Limit / X-Quota-Hourly-Remaining (and Daily, Monthly) for every window the key has.
export function setQuotaHeaders(reply, quota, id, limits) {
  const snapshot = quota.snapshot(id, limits);
  for (const [window, { limit, remaining }] of Object.entries(snapshot)) {
    const name = window[0].toUpperCase() + window.slice(1);
    reply.header(`X-Quota-${name}-Limit`, String(limit));
    reply.header(`X-Quota-${name}-Remaining`, String(remaining));
  }
}

export function createAuth({ apiKeys, quota }) {
  return async function requireApiKey(request, reply) {
    const entry = apiKeys.lookup(request.headers["x-api-key"]);

    if (!entry) {
      return reply.code(401).send({ error: "Invalid or missing API key" });
    }

    request.platform = entry.platform;
    request.keyLimits = entry.limits;

    // Cheap early check ("at least one scan left"); bulk re-checks for its exact file count.
    const check = quota.check(entry.platform, entry.limits, 1);
    if (!check.ok) return sendQuotaExceeded(reply, check);
  };
}
