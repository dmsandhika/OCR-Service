import { readFileSync } from "node:fs";
import { inspectImage } from "../services/image-guard.js";
import { OcrBusyError, OcrTimeoutError } from "../services/ocr.service.js";
import { verifyTurnstile } from "../services/captcha.js";
import { DOCUMENT_PARSERS } from "../parsers/index.js";

// The public landing page (served at "/") with a live demo. Static files are read once at startup.
// The demo endpoint is deliberately narrower than the API: no key, but strict limits, no
// landing_page scans (CPU heavy), and a captcha when configured.

const PUBLIC_DIR = new URL("../../public/", import.meta.url);
const ASSETS = {
  "/": { file: "index.html", type: "text/html; charset=utf-8", page: true },
  "/privacy": { file: "privacy.html", type: "text/html; charset=utf-8", page: true, template: true },
  "/demo.css": { file: "demo.css", type: "text/css; charset=utf-8" },
  "/demo.js": { file: "demo.js", type: "text/javascript; charset=utf-8" },
  "/demo-logic.js": { file: "demo-logic.js", type: "text/javascript; charset=utf-8" },
};

const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Fills in who runs the service and how to reach them. Values come from the environment and are
// escaped; with nothing configured the policy still reads correctly (generic name, issues link).
function renderPolicy(html, config) {
  const { operator, email, logRetentionDays } = config.privacy;
  const contact = email
    ? `<a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a>`
    : `<a href="${escapeHtml(config.demo.contactUrl)}" rel="noopener">${escapeHtml(config.demo.contactUrl)}</a>`;
  return html
    .replaceAll("{{OPERATOR}}", escapeHtml(operator || "pengelola layanan ini"))
    .replaceAll("{{CONTACT_HTML}}", contact)
    .replaceAll("{{LOG_DAYS}}", String(logRetentionDays));
}

const DEMO_TYPES = Object.keys(DOCUMENT_PARSERS).filter((type) => type !== "landing_page");
const DEMO_QUOTA_ID = "__demo__";

// Same-origin scripts only; Turnstile (if enabled) is the single external script/frame.
const CSP = [
  "default-src 'self'",
  "script-src 'self' https://challenges.cloudflare.com",
  "frame-src https://challenges.cloudflare.com",
  "style-src 'self'",
  "img-src 'self' blob: data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

export default async function demoRoutes(fastify, { recognize, quota, config, verifyCaptcha = verifyTurnstile }) {
  const demo = config.demo;

  if (!demo.enabled) {
    fastify.get("/", { schema: { hide: true } }, async (request, reply) => reply.redirect("/docs"));
    return;
  }

  const assets = Object.fromEntries(
    Object.entries(ASSETS).map(([url, { file, type, page, template }]) => {
      let body = readFileSync(new URL(file, PUBLIC_DIR));
      if (template) body = Buffer.from(renderPolicy(body.toString("utf-8"), config));
      return [url, { type, body, page }];
    })
  );

  for (const [url, asset] of Object.entries(assets)) {
    fastify.get(url, { schema: { hide: true } }, async (request, reply) => {
      reply.header("Content-Type", asset.type).header("Cache-Control", "public, max-age=300");
      if (asset.page) reply.header("Content-Security-Policy", CSP).header("X-Frame-Options", "DENY");
      return reply.send(asset.body);
    });
  }

  // What the page needs to know to render itself (kept out of the HTML so the CSP can stay strict).
  fastify.get("/demo/config", { schema: { hide: true } }, async () => ({
    types: DEMO_TYPES,
    maxFileMB: Math.round(config.maxFileBytes / 1024 / 1024),
    ipPerHour: demo.ipPerHour,
    quota: config.quotaDefaults,
    turnstileSiteKey: demo.turnstileSiteKey || null,
    contactUrl: demo.contactUrl,
    repoUrl: demo.repoUrl,
    selfService: Boolean(config.github.clientId && config.github.clientSecret),
  }));

  const ipLimiter = fastify.rateLimit({
    max: demo.ipPerHour,
    timeWindow: "1 hour",
    keyGenerator: (request) => `demo:${request.ip}`,
  });
  const globalLimits = { hourly: demo.globalHourly, daily: demo.globalDaily, monthly: null };

  fastify.post(
    "/demo/scan",
    { schema: { hide: true }, onRequest: [ipLimiter], config: { rateLimit: false } },
    async (request, reply) => {
      const file = request.body?.file;
      const type = request.body?.type?.value || "";

      if (!file || typeof file.toBuffer !== "function") {
        return reply.code(400).send({ error: "Pilih gambar terlebih dahulu" });
      }
      if (type && !DEMO_TYPES.includes(type)) {
        return reply.code(400).send({ error: "Jenis dokumen tidak tersedia di demo" });
      }

      if (demo.turnstileSecret) {
        const ok = await verifyCaptcha({
          secret: demo.turnstileSecret,
          token: request.body["cf-turnstile-response"]?.value,
          ip: request.ip,
        });
        if (!ok) return reply.code(400).send({ error: "Verifikasi captcha gagal, muat ulang halaman lalu coba lagi" });
      }

      const buffer = await file.toBuffer();
      const guard = await inspectImage(buffer, { maxPixels: config.maxPixels });
      if (!guard.ok) return reply.code(guard.status).send({ error: guard.error });

      // A cap shared by every visitor, so a crowd (or a botnet) cannot burn the server's CPU.
      const check = quota.check(DEMO_QUOTA_ID, globalLimits, 1);
      if (!check.ok) {
        return reply
          .code(429)
          .header("Retry-After", String(check.retryAfter))
          .send({ error: "Demo sedang ramai. Coba lagi nanti, atau pakai API key sendiri.", resetAt: check.resetAt });
      }

      quota.consume(DEMO_QUOTA_ID, 1);
      try {
        const result = await recognize(buffer, { documentType: type || undefined });
        request.log.info({ documentType: type || "text" }, "demo scan completed"); // never the content
        if (type) return reply.send({ ...result, type, fields: DOCUMENT_PARSERS[type](result.text) });
        return reply.send(result);
      } catch (err) {
        quota.refund(DEMO_QUOTA_ID, 1);
        if (err instanceof OcrBusyError) {
          return reply.code(503).header("Retry-After", "5").send({ error: "Server sedang sibuk, coba lagi sebentar" });
        }
        if (err instanceof OcrTimeoutError) return reply.code(504).send({ error: "Pemrosesan terlalu lama" });
        request.log.error(err, "demo scan failed");
        return reply.code(500).send({ error: "Gagal memproses gambar" });
      }
    }
  );
}
