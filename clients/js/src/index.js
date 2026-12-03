/**
 * Error class thrown when the OCR Service returns an error.
 */
export class OcrError extends Error {
  /**
   * @param {string} message 
   * @param {number} statusCode 
   * @param {any} [responseBody]
   */
  constructor(message, statusCode, responseBody) {
    super(message);
    this.name = "OcrError";
    this.statusCode = statusCode;
    this.responseBody = responseBody;
  }
}

/**
 * OCR client. Two modes:
 *
 * - Local (default): `new OcrClient()`. OCR runs inside your own Node process using the engine and
 *   language data installed with this package. No server, no API key, works offline.
 * - Remote: `new OcrClient({ baseUrl, apiKey })`. Sends images to a hosted OCR Service.
 */
export class OcrClient {
  /**
   * @param {Object} options
   * @param {string} [options.baseUrl] URL of a hosted OCR Service. Omit it to run OCR locally.
   * @param {string} [options.apiKey] API key for the hosted service (sent via x-api-key). Required with `baseUrl`.
   * @param {typeof fetch} [options.fetch] Custom fetch implementation (remote mode only)
   */
  constructor({ baseUrl, apiKey, fetch: customFetch } = {}) {
    this.mode = baseUrl || apiKey ? "remote" : "local";
    if (this.mode === "local") return;

    if (!baseUrl) {
      throw new Error("OcrClient requires 'baseUrl' when 'apiKey' is set (omit both to run OCR locally)");
    }
    if (!apiKey) {
      throw new Error("OcrClient requires 'apiKey' when 'baseUrl' is set (omit both to run OCR locally)");
    }

    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.apiKey = apiKey;
    this.fetch = customFetch || globalThis.fetch;

    if (!this.fetch) {
      throw new Error("No global 'fetch' found. Please provide a custom fetch implementation.");
    }
  }

  /**
   * Check service health.
   * @returns {Promise<{ status: string }>}
   */
  async health() {
    if (this.mode === "local") return { status: "ok", mode: "local" };
    const res = await this.fetch(`${this.baseUrl}/health`);
    if (!res.ok) {
      throw new OcrError(`Health check failed with status ${res.status}`, res.status);
    }
    return res.json();
  }

  /**
   * Scan and extract text and structured fields from an image file.
   * 
   * @param {Blob | File | Buffer | Uint8Array} file File data or buffer to scan
   * @param {Object} [options]
   * @param {'ktp' | 'ic' | 'passport' | 'struk'} [options.type] Document type parser
   * @param {string} [options.filename='image.jpg'] Filename for multipart upload
   * @returns {Promise<{ text: string, confidence: number, type?: string, fields?: Record<string, any> }>}
   */
  async scan(file, options = {}) {
    if (this.mode === "local") {
      const { scanLocal } = await import("./local.js");
      return scanLocal(await toBuffer(file), options.type);
    }

    const formData = new FormData();

    let blob;
    if (typeof Blob !== "undefined" && file instanceof Blob) {
      blob = file;
    } else if (file instanceof Uint8Array || (typeof Buffer !== "undefined" && Buffer.isBuffer(file))) {
      blob = new Blob([file], { type: "image/jpeg" });
    } else {
      blob = file;
    }

    formData.append("file", blob, options.filename || "image.jpg");

    if (options.type) {
      formData.append("type", options.type);
    }

    const response = await this.fetch(`${this.baseUrl}/ocr`, {
      method: "POST",
      headers: {
        "x-api-key": this.apiKey,
      },
      body: formData,
    });

    const data = await response.json().catch(() => null);

    if (!response.ok) {
      const errorMsg = data?.error || `OCR request failed with status ${response.status}`;
      throw new OcrError(errorMsg, response.status, data);
    }

    return data;
  }

  /**
   * Scan multiple images in bulk with controlled concurrency.
   *
   * @param {Array<Blob | File | Buffer | Uint8Array>} files Array of files to scan
   * @param {Object} [options]
   * @param {'ktp' | 'ic' | 'passport' | 'struk' | 'landing_page'} [options.type] Document type parser
   * @param {number} [options.concurrency=2] Number of concurrent requests
   * @returns {Promise<Array<{ text: string, confidence: number, type?: string, fields?: Record<string, any>, error?: string }>>}
   */
  async scanBulk(files, options = {}) {
    if (!Array.isArray(files) || files.length === 0) {
      return [];
    }

    const concurrency = Math.max(1, options.concurrency || 2);
    const results = new Array(files.length);
    let index = 0;

    const worker = async () => {
      while (index < files.length) {
        const currentIndex = index++;
        const file = files[currentIndex];
        try {
          results[currentIndex] = await this.scan(file, options);
        } catch (err) {
          results[currentIndex] = {
            error: err.message,
            statusCode: err.statusCode || 500,
          };
        }
      }
    };

    const workers = Array.from({ length: Math.min(concurrency, files.length) }, () => worker());
    await Promise.all(workers);

    return results;
  }

  /**
   * Free the OCR workers started in local mode. Call it when you are done so the process can exit.
   * Does nothing in remote mode.
   * @returns {Promise<void>}
   */
  async close() {
    if (this.mode !== "local") return;
    const { closeLocal } = await import("./local.js");
    await closeLocal();
  }
}

// Local mode hands the engine a Buffer: accept what remote mode accepts, plus a file path.
async function toBuffer(file) {
  if (typeof file === "string") {
    const { readFile } = await import("node:fs/promises");
    return readFile(file);
  }
  if (typeof Buffer !== "undefined" && Buffer.isBuffer(file)) return file;
  if (file instanceof Uint8Array) return Buffer.from(file);
  if (file && typeof file.arrayBuffer === "function") return Buffer.from(await file.arrayBuffer());
  throw new TypeError("scan() expects a file path, Buffer, Uint8Array, Blob or File");
}
