import sharp from "sharp";

// Decide from the file's own bytes (not the client-declared Content-Type) whether it is an
// image we accept, and refuse "image bombs": small files that decode to enormous bitmaps.

export function sniffImageType(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf.toString("latin1", 1, 4) === "PNG") return "png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  if (buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") return "webp";
  if (buf[0] === 0x42 && buf[1] === 0x4d) return "bmp";
  const tiff = buf.toString("latin1", 0, 4);
  if (tiff === "II*\0" || tiff === "MM\0*") return "tiff";
  return null;
}

function bmpPixels(buf) {
  if (buf.length < 26) return null;
  return Math.abs(buf.readInt32LE(18)) * Math.abs(buf.readInt32LE(22));
}

// Returns { ok: true } or { ok: false, status, error }.
export async function inspectImage(buf, { maxPixels }) {
  const type = sniffImageType(buf);
  if (!type) {
    return { ok: false, status: 415, error: "Unsupported file: expected a PNG, JPEG, WEBP, BMP or TIFF image" };
  }

  let pixels;
  if (type === "bmp") {
    pixels = bmpPixels(buf);
  } else {
    try {
      const { width, height } = await sharp(buf).metadata();
      pixels = width * height;
    } catch {
      return { ok: false, status: 400, error: "Corrupt or unreadable image" };
    }
  }

  if (!pixels || !Number.isFinite(pixels)) {
    return { ok: false, status: 400, error: "Corrupt or unreadable image" };
  }
  if (pixels > maxPixels) {
    const mp = (n) => Math.round(n / 1_000_000);
    return { ok: false, status: 413, error: `Image too large: ${mp(pixels)} megapixels (max ${mp(maxPixels)})` };
  }
  return { ok: true, type };
}
