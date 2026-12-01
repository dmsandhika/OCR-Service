import { mkdirSync } from "node:fs";
import { createWorker } from "tesseract.js";
import sharp from "sharp";

const CACHE_PATH = process.env.TESSDATA_CACHE_PATH || "./.cache/tesseract";

// ID cards (photo + label/value columns on a tinted, patterned background) are read with their
// own language set and page-segmentation mode, on a preprocessed image. Only the language the card
// is actually printed in is loaded: extra languages make Tesseract "correct" words wrongly.
//
// tesseract.js defaults to PSM 6 (one uniform block), which mixes up the columns and the photo.
// PSM 4 (single column, variable sizes) keeps each printed line intact.
const DEFAULT_PROFILE = { langs: "eng+ind+msa" };
const PROFILES = {
  ktp: { langs: "ind", psm: "4", preprocess: true },
  ic: { langs: "eng+msa", psm: "4", preprocess: true },
};

const profileFor = (documentType) => PROFILES[documentType] || DEFAULT_PROFILE;

const workers = new Map();

async function createConfiguredWorker({ langs, psm }) {
  const worker = await createWorker(langs, 1, { cachePath: CACHE_PATH });
  if (psm) await worker.setParameters({ tessedit_pageseg_mode: psm });
  return worker;
}

function getWorker(profile) {
  const key = `${profile.langs}|${profile.psm || ""}`;
  if (!workers.has(key)) {
    mkdirSync(CACHE_PATH, { recursive: true });
    workers.set(key, createConfiguredWorker(profile));
  }
  return workers.get(key);
}

// Cards are photographed small and on busy backgrounds (guilloche pattern, hologram).
// Normalising size and contrast helps Tesseract a lot.
async function preprocessIdCard(imageBuffer) {
  try {
    const { width = 0 } = await sharp(imageBuffer).metadata();
    let pipeline = sharp(imageBuffer).rotate().removeAlpha();
    if (width && width < 1600) pipeline = pipeline.resize({ width: 1800 });
    else if (width > 3000) pipeline = pipeline.resize({ width: 3000 });

    // The card background is tinted (blue/green) and its guilloche pattern is darker than
    // the paper in the other channels. The brightest channel is the one where the paper and the
    // pattern are both light, so only the black text stays dark. This beats plain grayscale.
    const { channels } = await sharp(imageBuffer).removeAlpha().stats();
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

export async function recognizeText(imageBuffer, { documentType } = {}) {
  const profile = profileFor(documentType);
  const worker = await getWorker(profile);
  if (profile.preprocess) imageBuffer = await preprocessIdCard(imageBuffer);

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
