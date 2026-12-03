// Copies everything the published package needs from outside its own folder, so the tarball is
// self-contained: the OCR engine and parsers from the server (the single source of truth) and the
// Tesseract language data. Runs on `pretest` and `prepack`.
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = join(here, "..");
const serverSrc = join(pkgRoot, "..", "..", "src");

// OCR engine + parsers
const engine = join(pkgRoot, "src", "engine");
rmSync(engine, { recursive: true, force: true });
mkdirSync(engine, { recursive: true });
cpSync(join(serverSrc, "parsers"), join(engine, "parsers"), { recursive: true });
cpSync(join(serverSrc, "services", "ocr.service.js"), join(engine, "ocr.service.js"));

// Language data: the same variant tesseract.js downloads by default (4.0.0_best_int, ~5 MB total)
const tessdata = join(pkgRoot, "tessdata");
rmSync(tessdata, { recursive: true, force: true });
mkdirSync(tessdata, { recursive: true });
for (const lang of ["eng", "ind", "msa"]) {
  const from = join(pkgRoot, "node_modules", "@tesseract.js-data", lang, "4.0.0_best_int", `${lang}.traineddata.gz`);
  if (!existsSync(from)) throw new Error(`Missing ${from}. Run \`npm install\` first.`);
  cpSync(from, join(tessdata, `${lang}.traineddata.gz`));
}
console.log("synced OCR engine, parsers and language data");
