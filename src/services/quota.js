import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// Per-key usage counters in fixed UTC windows (hour / day / month), persisted to a small JSON
// file so quotas survive restarts. Everything is synchronous in-memory work inside a single
// Node process, so there are no races between checking and consuming.

const WINDOWS = ["hourly", "daily", "monthly"];
const COUNTERS = {
  hourly: { stamp: "hour", count: "hourCount" },
  daily: { stamp: "day", count: "dayCount" },
  monthly: { stamp: "month", count: "monthCount" },
};

function stamps(date) {
  const iso = date.toISOString();
  return { hourly: iso.slice(0, 13), daily: iso.slice(0, 10), monthly: iso.slice(0, 7) };
}

function resetAt(window, date) {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth();
  const d = date.getUTCDate();
  const h = date.getUTCHours();
  if (window === "hourly") return new Date(Date.UTC(y, m, d, h + 1));
  if (window === "daily") return new Date(Date.UTC(y, m, d + 1));
  return new Date(Date.UTC(y, m + 1, 1));
}

export function createQuotaStore({ path, flushMs = 5000, now = () => new Date() } = {}) {
  const usage = new Map();
  let dirty = false;

  if (path && existsSync(path)) {
    try {
      const saved = JSON.parse(readFileSync(path, "utf-8"));
      const currentMonth = stamps(now()).monthly;
      // Anything from an earlier month is fully stale (all three windows have rolled over).
      for (const [id, u] of Object.entries(saved)) if (u.month === currentMonth) usage.set(id, u);
    } catch {
      // Corrupt usage file: start fresh rather than refusing to boot.
    }
  }

  // Counters for `id`, with any window that has rolled over reset to zero.
  function counters(id) {
    const current = stamps(now());
    let u = usage.get(id);
    if (!u) {
      u = {};
      usage.set(id, u);
    }
    for (const w of WINDOWS) {
      const { stamp, count } = COUNTERS[w];
      if (u[stamp] !== current[w]) {
        u[stamp] = current[w];
        u[count] = 0;
      }
    }
    return u;
  }

  // Counters from an earlier month are meaningless (every window has rolled over) and are personal
  // usage data, so they are dropped as soon as the month changes, not only at the next restart.
  function pruneStale() {
    const currentMonth = stamps(now()).monthly;
    for (const [id, u] of usage) {
      if (u.month !== currentMonth) {
        usage.delete(id);
        dirty = true;
      }
    }
  }

  function flush() {
    if (!path) return;
    pruneStale();
    if (!dirty) return;
    try {
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.tmp`;
      writeFileSync(tmp, JSON.stringify(Object.fromEntries(usage)));
      renameSync(tmp, path); // atomic: a crash never leaves a half-written file
      dirty = false;
    } catch {
      // Keep counting in memory; the next flush will retry.
    }
  }

  const timer = path ? setInterval(flush, flushMs) : null;
  timer?.unref();

  return {
    // Can `n` more scans be made? `limits` is { hourly, daily, monthly }, each a number or null.
    check(id, limits, n = 1) {
      const u = counters(id);
      for (const w of WINDOWS) {
        const limit = limits[w];
        if (limit === null || limit === undefined) continue;
        const remaining = limit - u[COUNTERS[w].count];
        if (remaining < n) {
          const at = resetAt(w, now());
          return {
            ok: false,
            window: w,
            limit,
            remaining: Math.max(0, remaining),
            resetAt: at.toISOString(),
            retryAfter: Math.max(1, Math.ceil((at - now()) / 1000)),
          };
        }
      }
      return { ok: true };
    },

    consume(id, n = 1) {
      const u = counters(id);
      for (const w of WINDOWS) u[COUNTERS[w].count] += n;
      dirty = true;
    },

    // Give scans back when the service failed (not when the caller sent a bad image).
    refund(id, n = 1) {
      const u = counters(id);
      for (const w of WINDOWS) u[COUNTERS[w].count] = Math.max(0, u[COUNTERS[w].count] - n);
      dirty = true;
    },

    // For response headers: limit/remaining for each window that has a limit.
    snapshot(id, limits) {
      const u = counters(id);
      const out = {};
      for (const w of WINDOWS) {
        const limit = limits[w];
        if (limit === null || limit === undefined) continue;
        out[w] = { limit, remaining: Math.max(0, limit - u[COUNTERS[w].count]) };
      }
      return out;
    },

    flush,
    close() {
      if (timer) clearInterval(timer);
      flush();
    },
  };
}
