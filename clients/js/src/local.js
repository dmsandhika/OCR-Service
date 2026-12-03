import { fileURLToPath } from "node:url";

// Local mode: OCR runs inside the caller's own process. The engine (tesseract.js + sharp) is a
// regular npm dependency and the language data ships inside this package, so nothing is
// downloaded and no server is needed.
const TESSDATA_DIR = fileURLToPath(new URL("../tessdata", import.meta.url));

let enginePromise;

async function loadEngine() {
  const [{ configureOcr, recognizeText, shutdownWorker }, { DOCUMENT_PARSERS }] = await Promise.all([
    import("./engine/ocr.service.js"),
    import("./engine/parsers/index.js"),
  ]);
  configureOcr({ langPath: TESSDATA_DIR, cacheMethod: "none" });
  return { recognizeText, shutdownWorker, DOCUMENT_PARSERS };
}

function getEngine() {
  enginePromise ||= loadEngine();
  return enginePromise;
}

export async function scanLocal(buffer, type) {
  const { recognizeText, DOCUMENT_PARSERS } = await getEngine();
  if (type && !DOCUMENT_PARSERS[type]) {
    throw new Error(`Unsupported document type '${type}'. Use one of: ${Object.keys(DOCUMENT_PARSERS).join(", ")}`);
  }
  const result = await recognizeText(buffer, { documentType: type });
  if (!type) return result;
  return { ...result, type, fields: DOCUMENT_PARSERS[type](result.text) };
}

export async function closeLocal() {
  if (!enginePromise) return;
  const { shutdownWorker } = await enginePromise;
  enginePromise = undefined;
  await shutdownWorker();
}
