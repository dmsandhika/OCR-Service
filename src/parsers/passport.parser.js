import { lettersOnly, levenshtein } from "./text-utils.js";

// A passport is read from two places: the machine-readable zone (MRZ, two lines at the bottom,
// protected by check digits) and the visual zone (printed labels + values). The MRZ is preferred
// when its check digits pass; otherwise (damaged OCR, or specimen/sample documents with filler
// data) the visual zone wins.

// ---------------------------------------------------------------- MRZ

const TO_DIGIT = { O: "0", Q: "0", D: "0", I: "1", L: "1", S: "5", B: "8", Z: "2", G: "6" };
const TO_LETTER = { 0: "O", 1: "I", 5: "S", 8: "B", 2: "Z" };

const toDigits = (s) => s.replace(/[A-Z]/g, (c) => TO_DIGIT[c] ?? c);
const toLetters = (s) => s.replace(/\d/g, (d) => TO_LETTER[d] ?? d);

function cleanMrzLine(line) {
  return line.toUpperCase().replace(/\s/g, "").replace(/[^A-Z0-9<]/g, "");
}

function checkDigitOk(value, check) {
  const weights = [7, 3, 1];
  let sum = 0;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    const n = c === "<" ? 0 : /\d/.test(c) ? Number(c) : c.charCodeAt(0) - 55;
    sum += n * weights[i % 3];
  }
  return String(sum % 10) === (check === "<" ? "0" : check);
}

function isoDate(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  const pad = (n) => String(n).padStart(2, "0");
  return `${year}-${pad(month)}-${pad(day)}`;
}

function parseMrzDate(yymmdd, { birth }) {
  if (!/^\d{6}$/.test(yymmdd)) return null;
  const yy = Number(yymmdd.slice(0, 2));
  // A birth date cannot be in the future; an expiry date is always this century.
  const year = birth && 2000 + yy > new Date().getFullYear() ? 1900 + yy : 2000 + yy;
  return isoDate(year, Number(yymmdd.slice(2, 4)), Number(yymmdd.slice(4, 6)));
}

function parseMrz(text) {
  const lines = text
    .split(/\r?\n/)
    .map((line) => cleanMrzLine(line.trim()))
    .filter((line) => line.length >= 28);

  // Line 1 always contains the "<<" surname/given-name separator; visual-zone lines never do.
  const index = lines.findIndex((line) => /^[A-Z0-9][A-Z<]/.test(line) && line.includes("<<"));
  if (index === -1) return null;

  const line1 = lines[index];
  const line2 = lines[index + 1];
  const mrz = {};

  if (line2 && line2.length >= 28) {
    mrz.passportNumber = line2.slice(0, 9).replace(/</g, "");
    mrz.nationality = toLetters(line2.slice(10, 13)).replace(/</g, "");

    const dob = toDigits(line2.slice(13, 19));
    const expiry = toDigits(line2.slice(21, 27));
    mrz.dateOfBirth = parseMrzDate(dob, { birth: true });
    mrz.expiryDate = parseMrzDate(expiry, { birth: false });
    if (/[MFX]/.test(line2[20])) mrz.sex = line2[20];

    mrz.numberOk = checkDigitOk(line2.slice(0, 9), toDigits(line2[9]));
    mrz.dobOk = checkDigitOk(dob, toDigits(line2[19]));
    mrz.expiryOk = checkDigitOk(expiry, toDigits(line2[27]));
    mrz.hasLine2 = true;
  }

  // Line 1 is "P<" + 3-letter issuing state + names, but OCR often drops or garbles the first
  // characters. The issuing state is normally the nationality from line 2, so use it as an anchor
  // to find where the names start.
  let stateAt = 2;
  let anchored = false;
  if (mrz.nationality?.length === 3) {
    let best = { distance: Infinity, at: 2 };
    for (const at of [2, 1, 3]) {
      const distance = levenshtein(line1.slice(at, at + 3), mrz.nationality);
      if (distance < best.distance) best = { distance, at };
    }
    if (best.distance <= 1) {
      stateAt = best.at;
      anchored = true;
    }
  }
  mrz.countryCode = anchored ? mrz.nationality : toLetters(line1.slice(stateAt, stateAt + 3)).replace(/</g, "");

  // 3+ consecutive "<" is the filler after the name; anything after it is OCR junk.
  const nameField = toLetters(line1.slice(stateAt + 3)).split(/<{3,}/)[0];
  const [surname, ...given] = nameField.split("<<");
  const words = (s) => s.split("<").filter(Boolean);
  mrz.surnameWords = words(surname);
  mrz.givenWords = words(given.join("<"));

  return mrz;
}

// ---------------------------------------------------------------- visual zone

const VIZ_LABELS = {
  fullName: "fullname",
  nationality: "nationality",
  dob: "dateofbirth",
  sex: "sex",
  place: "placeofbirth",
  issue: "dateofissue",
  expiry: "dateofexpiry",
  nik: "nationalidno",
  office: "issuingoffice",
};

const MONTHS = {
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, MEI: 5, JUN: 6, JUL: 7, AUG: 8, AGU: 8, AGT: 8, AGS: 8,
  SEP: 9, OCT: 10, OKT: 10, NOV: 11, DEC: 12, DES: 12,
};

// Fuzzy "does this line contain the label" - returns hits ordered by position in the line.
function findLabels(line) {
  const letters = lettersOnly(line);
  const hits = [];
  for (const [key, label] of Object.entries(VIZ_LABELS)) {
    const maxDistance = label.length >= 6 ? Math.floor(label.length * 0.2) : 0;
    let best = null;
    for (const length of [label.length - 1, label.length, label.length + 1]) {
      for (let pos = 0; pos + length <= letters.length; pos++) {
        const distance = levenshtein(letters.slice(pos, pos + length), label);
        if (distance <= maxDistance && (!best || distance < best.distance)) best = { key, pos, distance };
      }
    }
    if (best) hits.push(best);
  }
  return hits.sort((a, b) => a.pos - b.pos);
}

// Longest run of capitalised words in a line: "LE 1234565708170001 JAKARTA PUSAT" -> "JAKARTA PUSAT".
function uppercaseRun(line) {
  const isWord = (t) => /^[A-Z][A-Z'.-]+$/.test(t);
  const tokens = line.split(/\s+/);
  let best;
  let current = [];
  for (const token of [...tokens, ""]) {
    if (isWord(token)) {
      current.push(token);
      continue;
    }
    const run = current.join(" ");
    if (run && (!best || run.length > best.length)) best = run;
    current = [];
  }
  return best;
}

function parseVizDates(line) {
  const dates = [];
  const pattern = /(\d{1,2})\s*([A-Za-z]{3})\s*(\d{4})|(\d{2})\s*[-/.]\s*(\d{2})\s*[-/.]\s*(\d{4})/g;
  for (const m of line.matchAll(pattern)) {
    const iso = m[2]
      ? MONTHS[m[2].toUpperCase()] && isoDate(Number(m[3]), MONTHS[m[2].toUpperCase()], Number(m[1]))
      : isoDate(Number(m[6]), Number(m[5]), Number(m[4]));
    if (iso) dates.push(iso);
  }
  return dates;
}

function parseViz(text) {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && (line.match(/</g) || []).length < 3);

  const labels = lines.map(findLabels);
  const viz = {};

  const valueAfter = (from, { maxLines = 3 } = {}) => {
    for (let j = from + 1; j < Math.min(lines.length, from + 1 + maxLines); j++) {
      if (labels[j].length) continue;
      const run = uppercaseRun(lines[j]);
      if (run) return { run, line: j };
    }
    return undefined;
  };

  const seen = new Set();
  lines.forEach((_, i) => {
    for (const { key } of labels[i]) {
      if (seen.has(key)) continue;
      seen.add(key);
      if (key === "fullName") {
        const first = valueAfter(i, { maxLines: 2 });
        if (!first) continue;
        let name = first.run;
        const next = lines[first.line + 1];
        if (next && !labels[first.line + 1].length && /^[A-Z][A-Z .'-]+$/.test(next)) name += ` ${next}`;
        viz.fullName = name;
      } else if (key === "nationality") {
        viz.nationalityName = valueAfter(i)?.run;
      } else if (key === "place") {
        viz.placeOfBirth = valueAfter(i)?.run;
      } else if (key === "office") {
        viz.issuingOffice = valueAfter(i)?.run;
      }
    }
  });

  // Dates: assign by label order, then override with chronological order when all three are
  // present (birth < issue < expiry always holds, and does not depend on readable labels).
  const pending = [];
  const found = [];
  lines.forEach((line, i) => {
    pending.push(...labels[i].map((h) => h.key).filter((k) => ["dob", "issue", "expiry"].includes(k)));
    for (const iso of parseVizDates(line)) found.push({ iso, key: pending.shift() });
  });
  const distinct = [...new Set(found.map((d) => d.iso))].sort();
  if (distinct.length === 3) {
    [viz.dateOfBirth, viz.dateOfIssue, viz.expiryDate] = distinct;
  } else {
    for (const { iso, key } of found) {
      if (key === "dob") viz.dateOfBirth ??= iso;
      if (key === "issue") viz.dateOfIssue ??= iso;
      if (key === "expiry") viz.expiryDate ??= iso;
    }
  }

  const sex = text.match(/(?<![A-Z])[LP]\s*\/\s*([MF])(?![A-Z])/);
  if (sex) viz.sex = sex[1];

  const nikLine = labels.findIndex((l) => l.some((h) => h.key === "nik"));
  if (nikLine !== -1) {
    for (const line of lines.slice(nikLine, nikLine + 3)) {
      const nik = line.match(/(?<!\d)\d{16}(?!\d)/);
      if (nik) {
        viz.nik = nik[0];
        break;
      }
    }
  }

  return viz;
}

// ---------------------------------------------------------------- combine

// Snap MRZ words to the visual-zone spelling when they differ by a letter or two (OCR slip).
function snapWords(words, reference) {
  return words.map((word) => {
    const maxDistance = word.length >= 8 ? 2 : word.length >= 4 ? 1 : 0;
    let best = null;
    for (const ref of reference) {
      const distance = levenshtein(word, ref);
      if (distance <= maxDistance && (!best || distance < best.distance)) best = { ref, distance };
    }
    return best ? best.ref : word;
  });
}

export function parsePassport(text) {
  const mrz = parseMrz(text);
  const viz = parseViz(text);
  const fields = {};
  const set = (key, value) => {
    if (value !== undefined && value !== null && value !== "") fields[key] = value;
  };

  if (mrz) {
    set("countryCode", mrz.countryCode);

    const vizWords = (viz.fullName || "").split(" ").filter(Boolean);
    const surname = snapWords(mrz.surnameWords, vizWords).join(" ");
    const givenNames = snapWords(mrz.givenWords, vizWords).join(" ");
    set("surname", surname);
    set("givenNames", givenNames);
    set("fullName", viz.fullName || [givenNames, surname].filter(Boolean).join(" "));

    if (mrz.hasLine2) {
      set("passportNumber", mrz.passportNumber);
      set("nationality", mrz.nationality);

      // MRZ wins when its check digit passes; otherwise the visual zone, otherwise whatever the MRZ says.
      set("dateOfBirth", mrz.dobOk && mrz.dateOfBirth ? mrz.dateOfBirth : viz.dateOfBirth || mrz.dateOfBirth);
      set("expiryDate", mrz.expiryOk && mrz.expiryDate ? mrz.expiryDate : viz.expiryDate || mrz.expiryDate);
      set("sex", mrz.sex || viz.sex);
      fields.mrzValid = Boolean(mrz.numberOk && mrz.dobOk && mrz.expiryOk);
    }
  }

  // Visual-zone only (or not already filled from the MRZ).
  if (!fields.fullName) set("fullName", viz.fullName);
  if (!fields.dateOfBirth) set("dateOfBirth", viz.dateOfBirth);
  if (!fields.expiryDate) set("expiryDate", viz.expiryDate);
  if (!fields.sex) set("sex", viz.sex);
  set("nationalityName", viz.nationalityName);
  set("placeOfBirth", viz.placeOfBirth);
  set("dateOfIssue", viz.dateOfIssue);
  set("issuingOffice", viz.issuingOffice);
  set("nik", viz.nik);

  return fields;
}
