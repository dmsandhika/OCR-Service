import { mkdirSync } from "node:fs";
import { createWorker } from "tesseract.js";
import sharp from "sharp";

// Where Tesseract gets its language data. By default tesseract.js downloads it on first use and
// caches it in `cachePath`. The npm client package instead points `langPath` at the traineddata
// bundled inside it (and turns the cache off), so it works offline and writes no files.
const settings = {
  cachePath: process.env.TESSDATA_CACHE_PATH || "./.cache/tesseract",
  langPath: undefined,
  cacheMethod: undefined,
};

export function configureOcr(options = {}) {
  Object.assign(settings, options);
}

// ID cards (photo + label/value columns on a tinted, patterned background) are read with their
// own language set and page-segmentation mode, on a preprocessed image. Only the language the card
// is actually printed in is loaded: extra languages make Tesseract "correct" words wrongly.
//
// tesseract.js defaults to PSM 6 (one uniform block), which mixes up the columns and the photo.
// PSM 4 (single column, variable sizes) keeps each printed line intact.
const DEFAULT_PROFILE = { langs: "eng+ind+msa" };
const PROFILES = {
  ktp: { langs: "ind", psm: "4", preprocess: "channel" },
  ic: { langs: "eng+msa", psm: "4", preprocess: "channel" },
  // Passports have a pale background (no pattern to filter out), several blocks and a bilingual
  // visual zone, so plain grayscale + automatic page segmentation (PSM 3) works best. The
  // machine-readable zone is too wide/fragile for that pass, so it is read separately.
  passport: { langs: "eng+ind", psm: "3", preprocess: "gray", mrz: true },
};

// MRZ lines only contain A-Z, 0-9 and "<". Restricting the alphabet stops Tesseract from
// reading the "<" filler as "=", "." or "S".
const MRZ_PROFILE = {
  langs: "eng",
  psm: "6",
  whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<",
};
const MRZ_STRIP_FRACTION = 0.25; // the MRZ sits at the very bottom of the data page

const profileFor = (documentType) => PROFILES[documentType] || DEFAULT_PROFILE;

const workers = new Map();

async function createConfiguredWorker({ langs, psm, whitelist }) {
  const workerOptions = { cachePath: settings.cachePath };
  if (settings.langPath) workerOptions.langPath = settings.langPath;
  if (settings.cacheMethod) workerOptions.cacheMethod = settings.cacheMethod;
  const worker = await createWorker(langs, 1, workerOptions);
  const params = {};
  if (psm) params.tessedit_pageseg_mode = psm;
  if (whitelist) params.tessedit_char_whitelist = whitelist;
  if (Object.keys(params).length) await worker.setParameters(params);
  return worker;
}

function getWorker(profile) {
  const key = `${profile.langs}|${profile.psm || ""}|${profile.whitelist || ""}`;
  if (!workers.has(key)) {
    if (settings.cacheMethod !== "none") mkdirSync(settings.cachePath, { recursive: true });
    workers.set(key, createConfiguredWorker(profile));
  }
  return workers.get(key);
}

// Cards are photographed small and on busy backgrounds (guilloche pattern, hologram).
// Normalising size and contrast helps Tesseract a lot.
async function preprocessIdCard(imageBuffer, mode = "channel") {
  try {
    const { width = 0 } = await sharp(imageBuffer).metadata();
    let pipeline = sharp(imageBuffer).rotate().removeAlpha();
    if (width && width < 1600) pipeline = pipeline.resize({ width: 1800 });
    else if (width > 3000) pipeline = pipeline.resize({ width: 3000 });

    // The card background is tinted (blue/green) and its guilloche pattern is darker than
    // the paper in the other channels. The brightest channel is the one where the paper and the
    // pattern are both light, so only the black text stays dark. This beats plain grayscale.
    const { channels } = mode === "channel" ? await sharp(imageBuffer).removeAlpha().stats() : { channels: [] };
    if (channels.length >= 3) {
      const brightest = channels.slice(0, 3).reduce((best, c, i, all) => (c.mean > all[best].mean ? i : best), 0);
      pipeline = pipeline.extractChannel(brightest);
    } else {
      pipeline = pipeline.grayscale();
    }

    return await pipeline.normalize().sharpen().png().toBuffer();
  } catch {
    return imageBuffer;
  }
}

function deduplicateOverlap(text) {
  const lines = text.split("\n");
  const result = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed && result.length > 0 && result[result.length - 1].trim() === trimmed) {
      continue;
    }
    result.push(lines[i]);
  }
  return result.join("\n").trim();
}

// Second pass for documents with a machine-readable zone: OCR only the bottom strip, with the
// MRZ alphabet. Returns "" if nothing usable was found.
async function recognizeMrz(imageBuffer) {
  try {
    // Apply EXIF orientation first (metadata() reports the unrotated size). PNG keeps the
    // intermediate lossless: a re-encoded JPEG would smear the thin MRZ glyphs.
    const rotated = await sharp(imageBuffer).rotate().png().toBuffer();
    const { width, height } = await sharp(rotated).metadata();
    const stripHeight = Math.round(height * MRZ_STRIP_FRACTION);
    const strip = await sharp(rotated)
      .removeAlpha()
      .extract({ left: 0, top: height - stripHeight, width, height: stripHeight })
      .resize({ width: 2400 })
      .grayscale()
      .normalize()
      .png()
      .toBuffer();

    const worker = await getWorker(MRZ_PROFILE);
    const {
      data: { text },
    } = await worker.recognize(strip);
    return text.trim();
  } catch {
    return "";
  }
}

// Tesseract jobs run one at a time per worker, so a burst of requests simply queues up. Without
// a cap that queue grows without bound (and every caller waits behind it), so admission is
// limited and each job has a deadline.
export class OcrBusyError extends Error {
  constructor() {
    super("OCR queue is full");
    this.name = "OcrBusyError";
  }
}

export class OcrTimeoutError extends Error {
  constructor(ms) {
    super(`OCR did not finish within ${ms} ms`);
    this.name = "OcrTimeoutError";
  }
}

let inFlight = 0;

const maxQueue = () => Number(process.env.MAX_QUEUE || 10);
const timeoutMs = () => Number(process.env.OCR_TIMEOUT_MS || 30000);

async function runWithDeadline(task, ms) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new OcrTimeoutError(ms)), ms);
  });
  try {
    return await Promise.race([task, deadline]);
  } catch (err) {
    if (err instanceof OcrTimeoutError) {
      // The stuck job cannot be cancelled from outside; dropping the workers stops it and the
      // next request starts fresh ones. Jobs queued behind it fail and are refunded by the caller.
      task.catch(() => {});
      await shutdownWorker().catch(() => {});
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function recognizeText(imageBuffer, { documentType } = {}) {
  if (inFlight >= maxQueue()) throw new OcrBusyError();
  inFlight++;
  try {
    return await runWithDeadline(recognizeDocument(imageBuffer, documentType), timeoutMs());
  } finally {
    inFlight--;
  }
}

async function recognizeDocument(imageBuffer, documentType) {
  const profile = profileFor(documentType);
  const result = await recognizeMain(imageBuffer, profile);

  if (profile.mrz) {
    const mrz = await recognizeMrz(imageBuffer);
    if (mrz) result.text = `${result.text}\n\n${mrz}`.trim();
  }
  return result;
}

async function recognizeMain(imageBuffer, profile) {
  const worker = await getWorker(profile);
  if (profile.preprocess) imageBuffer = await preprocessIdCard(imageBuffer, profile.preprocess);

  let metadata = null;
  try {
    metadata = await sharp(imageBuffer).metadata();
  } catch {
    metadata = null;
  }

  const SLICE_HEIGHT = 2000;
  const OVERLAP = 150;

  // Auto-slice tall images (such as full landing page screenshots) to preserve memory and accuracy
  if (
    metadata &&
    metadata.height &&
    metadata.width &&
    metadata.height > SLICE_HEIGHT * 1.25 &&
    metadata.height > metadata.width * 1.2
  ) {
    const totalHeight = metadata.height;
    const slices = [];
    let top = 0;

    while (top < totalHeight) {
      const height = Math.min(SLICE_HEIGHT, totalHeight - top);
      const sliceBuffer = await sharp(imageBuffer)
        .extract({ left: 0, top, width: metadata.width, height })
        .toBuffer();
      slices.push(sliceBuffer);

      if (top + height >= totalHeight) break;
      top += height - OVERLAP;
    }

    const texts = [];
    let totalConfidence = 0;

    for (const slice of slices) {
      const {
        data: { text, confidence },
      } = await worker.recognize(slice);
      if (text) {
        texts.push(text.trim());
      }
      totalConfidence += confidence;
    }

    const confidence = slices.length > 0 ? Math.round(totalConfidence / slices.length) : 0;
    return {
      text: deduplicateOverlap(texts.join("\n\n")),
      confidence,
    };
  }

  const {
    data: { text, confidence },
  } = await worker.recognize(imageBuffer);
  return { text: text.trim(), confidence };
}

export async function shutdownWorker() {
  const pending = [...workers.values()];
  workers.clear();
  for (const workerPromise of pending) {
    const worker = await workerPromise;
    await worker.terminate();
  }
}
