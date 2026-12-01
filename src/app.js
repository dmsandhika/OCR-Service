import Fastify from "fastify";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import multipart from "@fastify/multipart";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import ocrRoutes from "./routes/ocr.route.js";
import demoRoutes from "./routes/demo.route.js";
import { loadConfig } from "./config/limits.js";
import { createApiKeyStore } from "./config/apiKeys.js";
import { createQuotaStore } from "./services/quota.js";
import { recognizeText } from "./services/ocr.service.js";

// Builds the Fastify app without listening, so tests can drive it with `inject()` and a stubbed
// `recognize` (no Tesseract needed).
export async function buildApp({
  logger = true,
  config = loadConfig(),
  recognize = recognizeText,
  apiKeys = createApiKeyStore({ defaults: config.quotaDefaults, production: config.production }),
  quota = createQuotaStore({ path: config.usagePath }),
  verifyCaptcha,
} = {}) {
  const fastify = Fastify({
    logger,
    trustProxy: config.trustProxy,
    ajv: { plugins: [multipart.ajvFilePlugin] },
  });

  fastify.decorate("apiKeys", apiKeys);
  fastify.addHook("onClose", async () => quota.close());

  await fastify.register(cors, {
    origin: config.corsOrigin,
    methods: ["GET", "POST", "OPTIONS"],
  });

  // Global per-IP limit (health, docs). The OCR routes override it with a per-API-key limit.
  await fastify.register(rateLimit, {
    max: config.rateLimitIp,
    timeWindow: "1 minute",
    errorResponseBuilder: (request, context) => ({
      statusCode: 429,
      error: `Rate limit exceeded: retry in ${context.after}`,
    }),
  });

  await fastify.register(multipart, {
    attachFieldsToBody: true,
    limits: {
      fileSize: config.maxFileBytes,
      // One more than allowed, so "too many files" gets a clear 413 from the route instead of the
      // parser aborting the upload mid-stream.
      files: config.maxBulkFiles + 1,
      fields: 10,
    },
  });

  fastify.addHook("onSend", async (request, reply) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "no-referrer");
    if (request.protocol === "https") {
      reply.header("Strict-Transport-Security", "max-age=15552000; includeSubDomains");
    }
    // OCR responses contain personal data (ID numbers, names, addresses): never cache them.
    if (request.url.startsWith("/ocr") || request.url === "/demo/scan") {
      reply.header("Cache-Control", "no-store");
      reply.header("X-Frame-Options", "DENY");
    }
  });

  fastify.setErrorHandler((err, request, reply) => {
    if (err.code === "ERR_STREAM_PREMATURE_CLOSE") {
      // The multipart parser stops reading when a limit is exceeded far enough past the cap.
      return reply.code(413).send({
        error: `Upload rejected: at most ${config.maxBulkFiles} files of ${Math.round(config.maxFileBytes / 1024 / 1024)} MB each`,
      });
    }
    const status = err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 500;

    if (status >= 500) {
      request.log.error(err);
      return reply.code(status).send({ error: "Internal server error" });
    }

    let message = typeof err.error === "string" ? err.error : err.message;
    if (err.code === "FST_REQ_FILE_TOO_LARGE") {
      message = `File exceeds ${Math.round(config.maxFileBytes / 1024 / 1024)} MB limit`;
    } else if (err.code === "FST_FILES_LIMIT") {
      message = `Too many files (max ${config.maxBulkFiles})`;
    }
    return reply.code(status).send({ error: message });
  });

  await fastify.register(swagger, {
    openapi: {
      info: {
        title: "OCR Service API",
        description: "OCR service powered by Tesseract.js, usable across multiple platforms.",
        version: "1.0.0",
      },
      components: {
        securitySchemes: {
          apiKey: { type: "apiKey", name: "x-api-key", in: "header" },
        },
      },
    },
  });
  await fastify.register(swaggerUi, { routePrefix: "/docs" });

  await fastify.register(ocrRoutes, { recognize, apiKeys, quota, config });
  await fastify.register(demoRoutes, { recognize, quota, config, verifyCaptcha });

  fastify.get(
    "/health",
    { schema: { tags: ["Health"], summary: "Health check" } },
    async () => ({ status: "ok" })
  );

  return fastify;
}
