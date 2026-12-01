import "dotenv/config";
import { buildApp } from "./app.js";
import { shutdownWorker } from "./services/ocr.service.js";

const fastify = await buildApp();

if (fastify.apiKeys.generatedKey) {
  fastify.log.warn(
    `No config/api-keys.json found — generated a temporary key for this run only: ${fastify.apiKeys.generatedKey}`
  );
} else if (fastify.apiKeys.size === 0) {
  fastify.log.error(
    "No API keys loaded: every OCR request will be rejected. Create one with `npm run generate-key -- <platform>`."
  );
}

const port = process.env.PORT || 3000;

async function start() {
  try {
    await fastify.listen({ port, host: "0.0.0.0" });
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
}

async function shutdown() {
  await shutdownWorker();
  await fastify.close(); // also flushes quota usage to disk
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

start();
