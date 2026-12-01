import { cleanValue, lettersOnly, levenshtein, snapToCandidate } from "./text-utils.js";

// Labels as printed on a KTP. Matching is fuzzy (letters only, edit distance), so
// OCR slips like "Nema" or "Keil Desa" still resolve to the right field.
const LABELS = [
  { field: "nik", label: "NIK" },
  { field: "nama", label: "Nama" },
  { field: "tempatTglLahir", label: "Tempat/Tgl Lahir" },
  { field: "jenisKelamin", label: "Jenis Kelamin" },
  { field: "alamat", label: "Alamat" },
  { field: "rtRw", label: "RT/RW" },
  { field: "kelDesa", label: "Kel/Desa" },
  { field: "kecamatan", label: "Kecamatan" },
  { field: "agama", label: "Agama" },
  { field: "statusPerkawinan", label: "Status Perkawinan" },
  { field: "pekerjaan", label: "Pekerjaan" },
  { field: "kewarganegaraan", label: "Kewarganegaraan" },
  { field: "berlakuHingga", label: "Berlaku Hingga" },
].map((l) => ({ ...l, letters: lettersOnly(l.label) }));

const AGAMA = ["ISLAM", "KRISTEN", "KATOLIK", "HINDU", "BUDDHA", "KONGHUCU"];
const STATUS_PERKAWINAN = ["BELUM KAWIN", "KAWIN", "CERAI HIDUP", "CERAI MATI"];
const PEKERJAAN = [
  "BELUM/TIDAK BEKERJA",
  "MENGURUS RUMAH TANGGA",
  "PELAJAR/MAHASISWA",
  "PENSIUNAN",
  "PEGAWAI NEGERI SIPIL",
  "TENTARA NASIONAL INDONESIA",
  "KEPOLISIAN RI",
  "PERDAGANGAN",
  "PETANI/PEKEBUN",
  "PETERNAK",
  "NELAYAN/PERIKANAN",
  "INDUSTRI",
  "KONSTRUKSI",
  "TRANSPORTASI",
  "KARYAWAN SWASTA",
  "KARYAWAN BUMN",
  "KARYAWAN BUMD",
  "KARYAWAN HONORER",
  "BURUH HARIAN LEPAS",
  "BURUH TANI/PERKEBUNAN",
  "BURUH NELAYAN/PERIKANAN",
  "BURUH PETERNAKAN",
  "PEMBANTU RUMAH TANGGA",
  "TUKANG CUKUR",
  "TUKANG LISTRIK",
  "TUKANG BATU",
  "TUKANG KAYU",
  "TUKANG JAHIT",
  "MEKANIK",
  "SENIMAN",
  "WARTAWAN",
  "USTADZ/MUBALIGH",
  "PENDETA",
  "PASTOR",
  "DOSEN",
  "GURU",
  "PILOT",
  "PENGACARA",
  "NOTARIS",
  "ARSITEK",
  "AKUNTAN",
  "KONSULTAN",
  "DOKTER",
  "BIDAN",
  "PERAWAT",
  "APOTEKER",
  "PELAUT",
  "PENELITI",
  "SOPIR",
  "PEDAGANG",
  "WIRASWASTA",
  "LAINNYA",
];

function bestLabel(candidateLetters) {
  if (candidateLetters.length < 3) return null;
  let best = null;
  for (const { field, letters } of LABELS) {
    const distance = levenshtein(candidateLetters, letters);
    if (distance > Math.max(1, Math.floor(letters.length * 0.3))) continue;
    const score = distance / letters.length;
    if (!best || score < best.score) best = { field, score };
  }
  return best;
}

// Split a line into { field, value } using the label at its start, if any.
// Two readings are tried: "label : value" and "label value" (colon lost or misplaced).
// The better-fitting label wins; on a tie the colon reading is preferred.
function matchLine(line) {
  let best = null;

  const split = colonSplit(line);
  if (split) {
    const match = bestLabel(lettersOnly(split.label));
    if (match) best = { ...match, value: split.value };
  }

  const words = line.split(/\s+/);
  for (let k = 1; k <= Math.min(4, words.length); k++) {
    const match = bestLabel(lettersOnly(words.slice(0, k).join("")));
    if (match && (!best || match.score < best.score)) {
      best = { ...match, value: words.slice(k).join(" ") };
    }
  }

  return best;
}

function colonSplit(line) {
  const colon = line.indexOf(":");
  if (colon <= 0 || colon > 34) return null;
  return { label: line.slice(0, colon), value: line.slice(colon + 1) };
}

// Values pick up junk from the photo / right-hand column. KTP text is printed in capitals,
// so anything after a second colon or after the first lowercase token is noise.
function denoise(value, { trimShort = false } = {}) {
  let v = String(value || "").replace(/^[\s:;.=\-—–~]+/, "");
  const colon = v.indexOf(":");
  if (colon >= 0) v = v.slice(0, colon);

  const tokens = v.split(/\s+/).filter(Boolean);
  const noisy = tokens.findIndex((t) => /[a-z]/.test(t));
  if (noisy > 0) v = tokens.slice(0, noisy).join(" ");

  v = cleanValue(v);
  return trimShort ? trimShortTrailingTokens(v) : v;
}

function parseNik(value, text) {
  const fixed = String(value || "")
    .replace(/[Oo]/g, "0")
    .replace(/[Il|]/g, "1")
    .replace(/B/g, "8");
  const digits = fixed.replace(/\D/g, "");
  if (digits.length >= 16) return digits.slice(0, 16);

  const loose = text.match(/(?<!\d)\d{16}(?!\d)/);
  return loose ? loose[0] : undefined;
}

// A NIK encodes the birth date: DDMMYY, with 40 added to DD for women.
function birthFromNik(nik, yearHint) {
  if (!nik || nik.length !== 16) return null;
  const rawDay = Number(nik.slice(6, 8));
  const month = Number(nik.slice(8, 10));
  const yy = Number(nik.slice(10, 12));
  const female = rawDay > 40;
  const day = female ? rawDay - 40 : rawDay;

  let year;
  if (yearHint && yearHint % 100 === yy) year = yearHint;
  else year = yy <= new Date().getFullYear() % 100 ? 2000 + yy : 1900 + yy;

  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return null;
  }

  const pad = (n) => String(n).padStart(2, "0");
  return { female, tanggal: `${pad(day)}-${pad(month)}-${year}` };
}

function parseTempatTglLahir(value) {
  const cleaned = denoise(value);
  const dateMatch = cleaned.match(/(\d{2})\s*[-/.]\s*(\d{2})\s*[-/.]\s*((?:19|20)\d{2})/);
  const yearMatch = cleaned.match(/(?<!\d)((?:19|20)\d{2})(?!\d)/);

  const beforeComma = cleaned.split(",")[0];
  const placeSource = cleaned.includes(",") ? beforeComma : cleaned.replace(/[\d].*$/, "");
  const tempat = placeSource.replace(/[^A-Za-z .'-]/g, " ").replace(/\s+/g, " ").trim();

  return {
    cleaned,
    tempat: tempat.length >= 2 ? tempat.toUpperCase() : undefined,
    tanggal: dateMatch ? `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}` : undefined,
    year: yearMatch ? Number(yearMatch[1]) : undefined,
  };
}

function trimShortTrailingTokens(value) {
  const tokens = value.split(" ");
  while (tokens.length > 1 && lettersOnly(tokens[tokens.length - 1]).length < 3) tokens.pop();
  return tokens.join(" ");
}

function parseJenisKelamin(value, text) {
  const snapped = snapToCandidate(value, ["LAKI-LAKI", "PEREMPUAN"], { maxRatio: 0.4, prefix: true });
  if (snapped) return snapped;

  // The label is often too garbled to match, but the value itself is still readable.
  if (/LAK[I1L]\s*[-–]?\s*LAK[I1L]/i.test(text)) return "LAKI-LAKI";
  if (/PEREM?PUAN/i.test(text)) return "PEREMPUAN";
  return undefined;
}

function parseKewarganegaraan(value) {
  const token = denoise(value).split(" ")[0]?.toUpperCase() || "";
  if (/^W[NM]A/.test(token)) return "WNA";
  if (/^W[NM][I1L|!]/.test(token)) return "WNI";
  return token || undefined;
}

function parseGolDarah(text) {
  const match = text.match(/Gol\W{0,3}\s*Darah[ \t:;.=\-]*([ABO]{1,2})?(?![A-Za-z])/i);
  if (!match) return undefined;
  const group = (match[1] || "").toUpperCase();
  return ["A", "B", "AB", "O"].includes(group) ? group : "-";
}

function parseBerlakuHingga(value) {
  const cleaned = denoise(value);
  if (snapToCandidate(cleaned, ["SEUMUR HIDUP"], { maxRatio: 0.3, prefix: true })) return "SEUMUR HIDUP";
  const date = cleaned.match(/\d{2}\s*[-/.]\s*\d{2}\s*[-/.]\s*\d{4}/);
  return date ? date[0].replace(/\s+/g, "") : cleaned || undefined;
}

function parsePekerjaan(value) {
  const denoised = denoise(value);
  const snapped = snapToCandidate(denoised, PEKERJAAN, { maxRatio: 0.2 });
  if (snapped) return snapped;

  const tokens = denoised.split(" ");
  while (tokens.length && /^[\d.,/-]+$/.test(tokens[tokens.length - 1])) tokens.pop();
  return tokens.join(" ") || undefined;
}

function parseRtRw(value) {
  const v = denoise(value);
  const match = v.match(/(\d{1,3})\s*[/\-.]\s*(\d{1,3})/);
  if (match) return `${match[1]}/${match[2]}`;

  // OCR often drops the slash: "007001" -> 007/001
  const joined = v.split(" ")[0];
  if (/^\d{6}$/.test(joined)) return `${joined.slice(0, 3)}/${joined.slice(3)}`;
  if (/^\d{4}$/.test(joined)) return `${joined.slice(0, 2)}/${joined.slice(2)}`;
  return undefined;
}

function parseHeaders(lines) {
  const headers = {};
  for (const line of lines) {
    if (line.includes(":")) continue;
    const cleaned = cleanValue(line);

    const provinsi = cleaned.match(/^PROVINSI\s+(.+)/i);
    if (provinsi && !headers.provinsi) {
      const name = trimShortTrailingTokens(provinsi[1]);
      if (name) headers.provinsi = name.toUpperCase();
      continue;
    }

    if (/^(KABUPATEN|KOTA|KAB\.?)\s+\S+/i.test(cleaned) && !headers.kabupatenKota) {
      headers.kabupatenKota = trimShortTrailingTokens(cleaned).toUpperCase();
    }
  }
  return headers;
}

const ORDER = LABELS.map((l) => l.field); // labels are listed in the order printed on the card

// Find a religion anywhere in the text, for when its label line was lost entirely.
function findAgama(lines) {
  for (const line of lines) {
    for (const token of line.split(/[^A-Za-z]+/)) {
      if (token.length < 4) continue;
      const hit = snapToCandidate(token, AGAMA, { maxRatio: 0.2 });
      if (hit) return hit;
    }
  }
  return undefined;
}

// Label unreadable but the "xxx : value" shape survived? KTP fields come in a fixed order, so a
// line sitting between two recognised fields can only be one of the fields skipped in between.
function assignByPosition(lines, matches, raw) {
  const fieldAt = new Map(Object.entries(raw).map(([field, r]) => [r.index, field]));

  const anchor = (from, step) => {
    for (let j = from + step; j >= 0 && j < lines.length; j += step) {
      if (fieldAt.has(j)) return { line: j, order: ORDER.indexOf(fieldAt.get(j)) };
    }
    return step < 0 ? { line: -1, order: -1 } : { line: lines.length, order: ORDER.length };
  };

  const groups = new Map();
  lines.forEach((line, i) => {
    if (matches[i]) return;
    const split = colonSplit(line);
    if (!split) return;
    const value = denoise(split.value);
    if (!/[A-Za-z0-9]{2}/.test(value) || value.length < 3) return;

    const prev = anchor(i, -1);
    const next = anchor(i, 1);
    const key = `${prev.line}:${next.line}`;
    if (!groups.has(key)) groups.set(key, { prev, next, items: [] });
    groups.get(key).items.push({ index: i, label: lettersOnly(split.label), value: split.value });
  });

  for (const { prev, next, items } of groups.values()) {
    const missing = ORDER.slice(prev.order + 1, next.order).filter((f) => !raw[f]);
    if (!missing.length) continue;

    if (items.length === missing.length) {
      items.forEach((item, n) => {
        raw[missing[n]] = { value: item.value, score: 1, index: item.index };
      });
      continue;
    }

    for (const item of items) {
      let best = null;
      for (const field of missing) {
        if (raw[field]) continue;
        const letters = LABELS.find((l) => l.field === field).letters;
        const ratio = levenshtein(item.label, letters) / letters.length;
        if (ratio <= 0.5 && (!best || ratio < best.ratio)) best = { field, ratio };
      }
      if (best) raw[best.field] = { value: item.value, score: 1, index: item.index };
    }
  }
}

// Long names wrap onto the next line ("DIMAS ANDHIKA" / "FIRMANSYAH").
function nameContinuation(lines, matches, raw) {
  if (!raw.nama) return "";
  const used = new Set(Object.values(raw).map((r) => r.index));
  const parts = [];
  for (let i = raw.nama.index + 1; i < lines.length && parts.length < 2; i++) {
    if (matches[i] || used.has(i)) break;
    const text = denoise(lines[i]);
    if (!/^[A-Z][A-Z .'-]*$/.test(text) || lettersOnly(text).length < 3) break;
    parts.push(text);
  }
  return parts.join(" ");
}

export function parseKtp(text) {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/^[\s\-–—_.|]+/, "").trim())
    .filter(Boolean);

  // Best (lowest edit distance) match per field wins; the first line wins ties.
  const matches = lines.map(matchLine);
  const raw = {};
  matches.forEach((match, index) => {
    if (!match) return;
    if (!raw[match.field] || match.score < raw[match.field].score) {
      raw[match.field] = { value: match.value, score: match.score, index };
    }
  });
  assignByPosition(lines, matches, raw);
  const val = (field) => raw[field]?.value;

  const fields = {};
  const inferred = [];
  const set = (key, value) => {
    if (value !== undefined && value !== null && value !== "") fields[key] = value;
  };

  const headers = parseHeaders(lines);
  set("provinsi", headers.provinsi);
  set("kabupatenKota", headers.kabupatenKota);

  const nik = parseNik(val("nik"), text);
  set("nik", nik);

  const nama = [denoise(val("nama")), nameContinuation(lines, matches, raw)].filter(Boolean).join(" ");
  set("nama", nama.replace(/[^A-Za-z .,'-]/g, " ").replace(/\s+/g, " ").trim());

  const lahir = parseTempatTglLahir(val("tempatTglLahir"));
  const birth = birthFromNik(nik, lahir.year);
  const tanggalLahir = lahir.tanggal || birth?.tanggal;
  if (!lahir.tanggal && birth?.tanggal) inferred.push("tanggalLahir");

  set("tempatLahir", lahir.tempat);
  set("tanggalLahir", tanggalLahir);
  if (lahir.tempat && tanggalLahir) set("tempatTglLahir", `${lahir.tempat}, ${tanggalLahir}`);
  else set("tempatTglLahir", lahir.cleaned);

  let jenisKelamin = parseJenisKelamin(denoise(val("jenisKelamin")), text);
  if (!jenisKelamin && birth) {
    jenisKelamin = birth.female ? "PEREMPUAN" : "LAKI-LAKI";
    inferred.push("jenisKelamin");
  }
  set("jenisKelamin", jenisKelamin);

  set("golDarah", parseGolDarah(text));
  set("alamat", denoise(val("alamat")));
  set("rtRw", parseRtRw(val("rtRw")));
  set("kelDesa", denoise(val("kelDesa"), { trimShort: true }));
  set("kecamatan", denoise(val("kecamatan"), { trimShort: true }));

  const agama = denoise(val("agama"));
  set("agama", snapToCandidate(agama, AGAMA, { maxRatio: 0.34, prefix: true }) || findAgama(lines) || (agama.length >= 3 ? agama : undefined));

  const status = denoise(val("statusPerkawinan"));
  set("statusPerkawinan", snapToCandidate(status, STATUS_PERKAWINAN, { maxRatio: 0.25, prefix: true }) || status);

  set("pekerjaan", parsePekerjaan(val("pekerjaan")));
  set("kewarganegaraan", parseKewarganegaraan(val("kewarganegaraan")));
  set("berlakuHingga", parseBerlakuHingga(val("berlakuHingga")));

  if (inferred.length) fields.inferredFromNik = inferred;
  return fields;
}
