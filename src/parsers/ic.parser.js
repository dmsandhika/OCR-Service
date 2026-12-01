import { cleanValue, lettersOnly, levenshtein, snapToCandidate } from "./text-utils.js";

// 6 digits (YYMMDD) - 2 digits (place of birth) - 4 digits. The dashes are often lost or misread.
const IC_NUMBER_PATTERN = /(?<!\d)(\d{6})\s*[-–—_.:]?\s*(\d{2})\s*[-–—_.:]?\s*(\d{4})(?!\d)/;

const RELIGIONS = ["ISLAM", "KRISTIAN", "BUDDHA", "HINDU"];

// Printed on every card (or around the photo), never part of the name or address.
const NOISE_WORDS = [
  "KAD",
  "PENGENALAN",
  "MALAYSIA",
  "MYKAD",
  "IDENTITY",
  "CARD",
  "WARGANEGARA",
  "BUKAN",
  "KHUNSA",
  "LELAKI",
  "PEREMPUAN",
  ...RELIGIONS,
];

const ADDRESS_KEYWORDS = new Set([
  "NO", "LOT", "JALAN", "JLN", "LORONG", "LRG", "KAMPUNG", "KG", "TAMAN", "TMN", "BLOK", "BLK",
  "PETI", "PPR", "FLAT", "RUMAH", "RMH", "PERSIARAN", "BATU", "KM", "WISMA", "BANGUNAN", "BANDAR",
  "PEKAN", "DESA", "LEBUH", "SEKSYEN", "KUARTERS", "PANGSAPURI", "APARTMENT", "MUKIM",
]);

const STATES = [
  "JOHOR",
  "KEDAH",
  "KELANTAN",
  "MELAKA",
  "NEGERI SEMBILAN",
  "PAHANG",
  "PULAU PINANG",
  "PERAK",
  "PERLIS",
  "SELANGOR",
  "TERENGGANU",
  "SABAH",
  "SARAWAK",
  "KUALA LUMPUR",
  "LABUAN",
  "PUTRAJAYA",
];

// Digits 7-8 of the IC number are the place-of-birth code.
const BIRTH_PLACE = {
  "01": "JOHOR",
  "02": "KEDAH",
  "03": "KELANTAN",
  "04": "MELAKA",
  "05": "NEGERI SEMBILAN",
  "06": "PAHANG",
  "07": "PULAU PINANG",
  "08": "PERAK",
  "09": "PERLIS",
  "10": "SELANGOR",
  "11": "TERENGGANU",
  "12": "SABAH",
  "13": "SARAWAK",
  "14": "KUALA LUMPUR",
  "15": "LABUAN",
  "16": "PUTRAJAYA",
};

function isNoiseToken(token) {
  if (!/[A-Za-z0-9]/.test(token)) return true;
  const letters = lettersOnly(token);
  if (letters.length < 4) return NOISE_WORDS.includes(token.toUpperCase());
  return snapToCandidate(token, NOISE_WORDS, { maxRatio: 0.2 }) !== null;
}

function stripNoise(line) {
  return line
    .split(/\s+/)
    .filter((token) => token && !isNoiseToken(token))
    .join(" ");
}

// The card is printed in capitals, so a lowercase token (and everything after it) is OCR junk.
function tidy(line) {
  const tokens = cleanValue(line).split(" ").filter(Boolean);
  const noisy = tokens.findIndex((t) => /[a-z]/.test(t));
  return cleanValue(noisy > 0 ? tokens.slice(0, noisy).join(" ") : tokens.join(" "));
}

const isContent = (line) => /[A-Z0-9]{2}/.test(line) && line.replace(/[^A-Za-z0-9]/g, "").length >= 3;

const looksLikeAddress = (line) =>
  /\d/.test(line) ||
  line.split(/[\s,]+/).some((t) => ADDRESS_KEYWORDS.has(t.toUpperCase())) ||
  snapToCandidate(line, STATES, { maxRatio: 0.2 }) !== null;

function findToken(text, candidates) {
  for (const token of text.split(/[^A-Za-z]+/)) {
    if (token.length < 4) continue;
    const hit = snapToCandidate(token, candidates, { maxRatio: 0.2 });
    if (hit) return hit;
  }
  return undefined;
}

function findState(address) {
  const letters = lettersOnly(address);
  let best = null;
  for (const state of STATES) {
    const target = lettersOnly(state);
    for (const length of [target.length - 1, target.length, target.length + 1]) {
      if (length <= 0 || length > letters.length) continue;
      const ratio = levenshtein(letters.slice(-length), target) / target.length;
      if (ratio <= 0.2 && (!best || ratio < best.ratio)) best = { state, ratio };
    }
  }
  return best?.state;
}

function birthDate(yy, mm, dd) {
  // MyKad numbers carry no century: assume the holder is at least 12 years old.
  const now = new Date().getFullYear();
  let year = 2000 + yy;
  if (year > now - 12) year = 1900 + yy;

  const date = new Date(Date.UTC(year, mm - 1, dd));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== mm - 1 || date.getUTCDate() !== dd) return undefined;

  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(dd)}-${pad(mm)}-${year}`;
}

export function parseIc(text) {
  const rawLines = text.split(/\r?\n/).map((line) => line.trim());
  const fields = {};

  const icMatch = text.match(IC_NUMBER_PATTERN);
  if (icMatch) {
    const [, birth, place, serial] = icMatch;
    fields.icNumber = `${birth}-${place}-${serial}`;
    // Last digit: odd = male, even = female.
    fields.jantina = Number(serial.slice(-1)) % 2 === 0 ? "PEREMPUAN" : "LELAKI";

    const tarikhLahir = birthDate(Number(birth.slice(0, 2)), Number(birth.slice(2, 4)), Number(birth.slice(4, 6)));
    if (tarikhLahir) fields.tarikhLahir = tarikhLahir;
    if (BIRTH_PLACE[place]) fields.tempatLahir = BIRTH_PLACE[place];
  }

  if (/BUKAN\s+WARGANEGARA/i.test(text)) fields.warganegara = "BUKAN WARGANEGARA";
  else if (findToken(text, ["WARGANEGARA"])) fields.warganegara = "WARGANEGARA";

  const agama = findToken(text, RELIGIONS);
  if (agama) fields.agama = agama;

  // MyKad prints the name and address *below* the IC number, name first, address after a gap.
  const icLine = rawLines.findIndex((line) => IC_NUMBER_PATTERN.test(line));
  const nameLines = [];
  const addressLines = [];
  let inAddress = false;
  let gap = false;

  for (const raw of rawLines.slice(icLine + 1)) {
    if (!raw) {
      gap = true;
      continue;
    }
    const line = tidy(stripNoise(raw));
    if (!isContent(line)) continue;

    if (!inAddress && (looksLikeAddress(line) || (nameLines.length > 0 && gap) || nameLines.length >= 3)) {
      inAddress = true;
    }
    (inAddress ? addressLines : nameLines).push(line);
    gap = false;
  }

  // Older layouts / other scans put the name above the number.
  if (!nameLines.length && icLine > 0) {
    for (const raw of rawLines.slice(0, icLine).reverse()) {
      const line = tidy(stripNoise(raw));
      if (isContent(line) && !looksLikeAddress(line)) {
        nameLines.push(line);
        break;
      }
    }
  }

  const nama = nameLines
    .join(" ")
    .replace(/[^A-Za-z .'/@-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (nama) fields.nama = nama;

  if (addressLines.length) {
    const alamat = addressLines.join(", ");
    fields.alamat = alamat;

    const poskod = alamat.match(/(?<!\d)\d{5}(?!\d)/);
    if (poskod) fields.poskod = poskod[0];
    const negeri = findState(alamat);
    if (negeri) fields.negeri = negeri;
  }

  return fields;
}
