import { OcrBusyError, OcrTimeoutError } from "../services/ocr.service.js";
import { createAuth, sendQuotaExceeded, setQuotaHeaders } from "../middleware/apiKey.js";
import { inspectImage } from "../services/image-guard.js";
import { DOCUMENT_PARSERS } from "../parsers/index.js";

// Shared error responses. 429 carries which quota window was hit and when it resets.
const errorBody = { type: "object", properties: { error: { type: "string" } } };
const limitResponses = {
  413: { description: "File too large, too many files, or image dimensions too big", ...errorBody },
  429: {
    description: "Rate limit or quota exceeded (see `Retry-After` and `resetAt`)",
    type: "object",
    properties: {
      error: { type: "string" },
      window: { type: "string", enum: ["hourly", "daily", "monthly"] },
      limit: { type: "number" },
      resetAt: { type: "string" },
    },
  },
  503: { description: "Server busy: OCR queue is full, retry shortly", ...errorBody },
  504: { description: "OCR timed out", ...errorBody },
};

const ocrSchema = {
  summary: "Extract text from an image",
  description:
    "Upload an image (PNG, JPEG, WEBP, BMP, or TIFF; max 8MB and 40 megapixels) and receive the extracted text using Tesseract OCR. Optional structured field extraction (`ktp`, `ic`, `passport`, `struk`, `landing_page`). Each successful scan counts against the API key quota (default 50/hour, 300/day, 3000/month); remaining quota is returned in `X-Quota-*` headers.",
  tags: ["OCR"],
  security: [{ apiKey: [] }],
  consumes: ["multipart/form-data"],
  body: {
    type: "object",
    properties: {
      file: { isFile: true, description: "Image file to run OCR on" },
      type: {
        type: "object",
        description: "Document type, for structured field extraction. Omit for plain text extraction.",
        properties: {
          value: { type: "string", enum: Object.keys(DOCUMENT_PARSERS) },
        },
      },
    },
    required: ["file"],
  },
  response: {
    200: {
      description: "Text extracted successfully",
      type: "object",
      properties: {
        text: { type: "string", description: "Extracted text" },
        confidence: { type: "number", description: "OCR confidence score (0-100)" },
        type: { type: "string", description: "Document type, if provided" },
        fields: {
          type: "object",
          additionalProperties: true,
          description: "Structured fields parsed from the text, if type was provided",
        },
      },
    },
    400: {
      description: "No file provided, or unsupported document type",
      type: "object",
      properties: { error: { type: "string" } },
    },
    401: {
      description: "Invalid or missing API key",
      type: "object",
      properties: { error: { type: "string" } },
    },
    413: {
      description: "File exceeds size limit",
      type: "object",
      properties: { error: { type: "string" } },
    },
    415: {
      description: "Unsupported file type",
      type: "object",
      properties: { error: { type: "string" } },
    },
    500: {
      description: "OCR processing failed",
      type: "object",
      properties: { error: { type: "string" } },
    },
    ...limitResponses,
  },
};

const bulkOcrSchema = {
  summary: "Extract text from multiple images in bulk",
  description:
    "Upload up to 5 images (max 8MB each) and extract text, with optional structured field extraction. Every image counts as one scan against the API key quota; if the quota cannot cover all of them, the whole request is rejected with 429.",
  tags: ["OCR"],
  security: [{ apiKey: [] }],
  consumes: ["multipart/form-data"],
  body: {
    type: "object",
    properties: {
      // Several parts with the same field name arrive as an array (a single one is coerced into one).
      files: { type: "array", items: { isFile: true }, description: "Image file(s) to process in bulk" },
      type: {
        type: "object",
        description: "Document type, for structured field extraction (`ktp`, `ic`, `passport`, `struk`, `landing_page`).",
        properties: {
          value: { type: "string", enum: Object.keys(DOCUMENT_PARSERS) },
        },
      },
    },
    required: ["files"],
  },
  response: {
    200: {
      description: "Bulk extraction completed",
      type: "object",
      properties: {
        total: { type: "number", description: "Total files received" },
        successful: { type: "number", description: "Successfully processed files" },
        results: {
          type: "array",
          items: {
            type: "object",
            properties: {
              filename: { type: "string" },
              text: { type: "string" },
              confidence: { type: "number" },
              type: { type: "string" },
              fields: { type: "object", additionalProperties: true },
              error: { type: "string" },
            },
          },
        },
      },
    },
    400: {
      description: "Invalid request parameters or missing files",
      type: "object",
      properties: { error: { type: "string" } },
    },
    401: {
      description: "Invalid or missing API key",
      type: "object",
      properties: { error: { type: "string" } },
    },
    500: {
      description: "Server error during processing",
      type: "object",
      properties: { error: { type: "string" } },
    },
    ...limitResponses,
  },
};

// @fastify/multipart's attachFieldsToBody wraps every non-file field as
// { value, fieldname, ... } before validation, so the real body schema for
// `type` above has to describe that wrapper shape. That shape renders as a
// raw JSON textarea in Swagger UI instead of a dropdown, so this transform
// swaps in a clean display-only schema for /docs; it does not affect the
// schema Fastify actually validates requests against.
function swaggerTransform({ schema, url }) {
  return {
    url,
    schema: {
      ...schema,
      body: {
        ...schema.body,
        properties: {
          ...schema.body.properties,
          type: {
            type: "string",
            enum: Object.keys(DOCUMENT_PARSERS),
            description: "Document type, for structured field extraction. Omit for plain text extraction.",
          },
        },
      },
    },
  };
}

function sendOcrError(reply, request, err) {
  if (err instanceof OcrBusyError) {
    return reply.code(503).header("Retry-After", "5").send({ error: "Server busy, please retry shortly" });
  }
  if (err instanceof OcrTimeoutError) {
    return reply.code(504).send({ error: "OCR timed out" });
  }
  request.log.error(err, "OCR processing failed");
  return reply.code(500).send({ error: "Failed to process image" });
}

export default async function ocrRoutes(fastify, { recognize, apiKeys, quota, config }) {
  // The multipart `isFile` ajv keyword rewrites the schema object it compiles, so every app
  // instance needs its own copy of the (module-level) schemas.
  // Rate limit per API key (valid keys) or per IP (everything else, so guessing keys is throttled).
  // Auth runs in onRequest too, so rejected requests never get their upload parsed.
  // `rateLimit: false` turns off the global per-IP limit for these routes; the hook below replaces
  // it. It is listed before auth so that failed attempts (wrong key) are counted as well.
  const routeConfig = { swaggerTransform, rateLimit: false };
  const limiter = fastify.rateLimit({
    max: config.rateLimitKey,
    timeWindow: "1 minute",
    keyGenerator: (request) => {
      const entry = apiKeys.lookup(request.headers["x-api-key"]);
      return entry ? `key:${entry.platform}` : `ip:${request.ip}`;
    },
  });
  const onRequest = [limiter, createAuth({ apiKeys, quota })];

  fastify.post(
    "/ocr",
    { schema: structuredClone(ocrSchema), onRequest, config: routeConfig },
    async (request, reply) => {
      const file = request.body.file;
      const documentType = request.body.type?.value;

      const buffer = await file.toBuffer();
      const guard = await inspectImage(buffer, { maxPixels: config.maxPixels });
      if (!guard.ok) return reply.code(guard.status).send({ error: guard.error });

      const id = request.platform;
      const check = quota.check(id, request.keyLimits, 1);
      if (!check.ok) return sendQuotaExceeded(reply, check);

      quota.consume(id, 1);
      try {
        const result = await recognize(buffer, { documentType });
        request.log.info({ platform: id, documentType }, "OCR request completed");
        setQuotaHeaders(reply, quota, id, request.keyLimits);

        if (documentType) {
          const fields = DOCUMENT_PARSERS[documentType](result.text);
          return reply.send({ ...result, type: documentType, fields });
        }
        return reply.send(result);
      } catch (err) {
        quota.refund(id, 1); // the caller got nothing, so it should not cost them a scan
        return sendOcrError(reply, request, err);
      }
    }
  );

  fastify.post(
    "/ocr/bulk",
    { schema: structuredClone(bulkOcrSchema), onRequest, config: routeConfig },
    async (request, reply) => {
      const rawFiles = request.body.files || request.body.file;
      const documentType = typeof request.body.type === "object" ? request.body.type?.value : request.body.type;

      if (!rawFiles) {
        return reply.code(400).send({ error: "No files provided in 'files' or 'file'" });
      }

      if (documentType && !DOCUMENT_PARSERS[documentType]) {
        return reply.code(400).send({ error: `Unsupported document type: ${documentType}` });
      }

      const files = Array.isArray(rawFiles) ? rawFiles : [rawFiles];
      if (files.length > config.maxBulkFiles) {
        return reply.code(413).send({ error: `Too many files (max ${config.maxBulkFiles})` });
      }

      const id = request.platform;
      const check = quota.check(id, request.keyLimits, files.length);
      if (!check.ok) return sendQuotaExceeded(reply, check);

      const results = [];
      let successful = 0;

      for (const item of files) {
        const filename = item.filename || "image.jpg";

        const buffer = await item.toBuffer();
        const guard = await inspectImage(buffer, { maxPixels: config.maxPixels });
        if (!guard.ok) {
          results.push({ filename, error: guard.error });
          continue;
        }

        quota.consume(id, 1);
        try {
          const res = await recognize(buffer, { documentType });
          let itemResult = { filename, ...res };
          if (documentType) {
            const fields = DOCUMENT_PARSERS[documentType](res.text);
            itemResult = { ...itemResult, type: documentType, fields };
          }
          results.push(itemResult);
          successful++;
        } catch (err) {
          quota.refund(id, 1);
          const busy = err instanceof OcrBusyError;
          const timedOut = err instanceof OcrTimeoutError;
          if (!busy && !timedOut) request.log.error(err, "OCR processing failed");
          results.push({
            filename,
            error: busy ? "Server busy, please retry" : timedOut ? "OCR timed out" : "Failed to process image",
          });
        }
      }

      setQuotaHeaders(reply, quota, id, request.keyLimits);
      return reply.send({ total: files.length, successful, results });
    }
  );
}
