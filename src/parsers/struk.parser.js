import { cleanValue } from "./text-utils.js";

// ---------------------------------------------------------------- amounts

// Receipts mix conventions: "40.500" / "40.500,00" (Indonesia) and "40,500" / "40,500.00" (US/MY).
// A separator followed by exactly 3 digits is a thousands separator; the last separator followed by
// 1-2 digits is the decimal point. Returns a plain number string ("40500", "12.50") or null.
export function parseAmount(raw) {
  const token = String(raw)
    .replace(/^(?:RP|RM|IDR|USD|\$)\.?\s*/i, "")
    .replace(/[.,]+$/, "");
  if (!/^-?\d[\d.,]*$/.test(token)) return null;

  const negative = token.startsWith("-");
  const body = negative ? token.slice(1) : token;
  const lastSep = Math.max(body.lastIndexOf("."), body.lastIndexOf(","));

  let integer = body;
  let decimals = "";
  if (lastSep !== -1) {
    const tail = body.slice(lastSep + 1);
    if (tail.length === 3) {
      integer = body; // thousands separator
    } else if (tail.length <= 2) {
      integer = body.slice(0, lastSep);
      decimals = tail;
    } else {
      return null; // "1234.5678" is not money
    }
  }

  integer = integer.replace(/[.,]/g, "").replace(/^0+(?=\d)/, "");
  const value = /[1-9]/.test(decimals) ? `${integer}.${decimals.padEnd(2, "0")}` : integer;
  return (negative ? "-" : "") + value;
}

// OCR reads zeros as letters inside numbers ("40.5OO"): fix tokens made only of digits and O/o.
function fixDigits(line) {
  return line.replace(/[\dOo][\dOo.,]*[\dOo]|[\dOo]/g, (t) => (/\d/.test(t) ? t.replace(/[Oo]/g, "0") : t));
}

// All amounts on a line, in order. Skips numbers glued to letters ("A4", "10X") and date/time parts.
function moneyTokens(line) {
  const fixed = fixDigits(line);
  const tokens = [];
  for (const m of fixed.matchAll(/-?\d[\d.,]*/g)) {
    const before = fixed.slice(Math.max(0, m.index - 3), m.index);
    const after = fixed[m.index + m[0].length];
    if (/[A-Za-z]$/.test(before) && !/(?:RP|RM|IDR)\.?\s*$/i.test(before)) continue;
    if (after && /[A-Za-z:/]/.test(after)) continue;
    if (fixed[m.index - 1] === ":" || fixed[m.index - 1] === "/") continue; // time / date parts
    const amount = parseAmount(m[0]);
    if (amount !== null) tokens.push({ amount, text: m[0], index: m.index });
  }
  return tokens;
}

const isMoneyLike = (text) => /[.,]/.test(text) || text.replace(/\D/g, "").length >= 3;

// ---------------------------------------------------------------- dates

const MONTHS = {
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MEI: 5, MAY: 5, JUN: 6, JUL: 7,
  AGU: 8, AGT: 8, AGS: 8, AUG: 8, SEP: 9, OKT: 10, OCT: 10, NOV: 11, DES: 12, DEC: 12,
};

function validDate(day, month, year) {
  const full = year < 100 ? 2000 + year : year;
  const date = new Date(Date.UTC(full, month - 1, day));
  if (date.getUTCFullYear() !== full || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  const pad = (n) => String(n).padStart(2, "0");
  return `${full}-${pad(month)}-${pad(day)}`;
}

function findDates(text) {
  const found = [];
  const add = (index, raw, iso) => iso && found.push({ index, raw, iso });

  for (const m of text.matchAll(/(?<!\d)(\d{1,2})\s*[/\-.]\s*(\d{1,2})\s*[/\-.]\s*(\d{4}|\d{2})(?!\d)/g)) {
    add(m.index, m[0].replace(/\s+/g, ""), validDate(Number(m[1]), Number(m[2]), Number(m[3])));
  }
  for (const m of text.matchAll(/(?<!\d)(\d{4})\s*[/\-.]\s*(\d{1,2})\s*[/\-.]\s*(\d{1,2})(?!\d)/g)) {
    add(m.index, m[0].replace(/\s+/g, ""), validDate(Number(m[3]), Number(m[2]), Number(m[1])));
  }
  for (const m of text.matchAll(/(?<!\d)(\d{1,2})[\s\-/]*([A-Za-z]{3,9})[\s\-/,.]*(\d{4}|\d{2})(?!\d)/g)) {
    const month = MONTHS[m[2].slice(0, 3).toUpperCase()];
    add(m.index, m[0], month && validDate(Number(m[1]), month, Number(m[3])));
  }
  return found.sort((a, b) => a.index - b.index);
}

// ---------------------------------------------------------------- lines

const LABELS = [
  ["subtotal", /\bSUB\s*-?\s*TOTAL\b/],
  ["grandTotal", /\bGRAND\s*TOTAL\b/],
  ["discount", /\b(DISKON|DISCOUNT|POTONGAN|HEMAT)\b/],
  // "TOTAL" on its own, but not TOTAL ITEM / QTY / PAJAK ... (counts and tax lines)
  ["total", /\bTOTAL\b(?!\s*:?\s*(DISKON|DISCOUNT|BAYAR|ITEM|ITM|QTY|BARANG|BRG|PCS|PAJAK|TAX|HEMAT|POTONGAN))/],
  ["totalAlt", /\b(JUMLAH|AMOUNT\s*DUE|NETTO|TAGIHAN|TOTAL\s*BAYAR)\b/],
  ["tax", /\b(PPN|PB\s?1|PAJAK|TAX|VAT|GST|SST)\b/],
  ["change", /\b(KEMBALI|KEMBALIAN|CHANGE)\b/],
  ["paid", /\b(TUNAI|CASH|BAYAR|PAID|DEBIT|KREDIT|CREDIT|QRIS|EDC|E-?WALLET|GOPAY|OVO|DANA|SHOPEEPAY)\b/],
];

const METHODS = [
  ["CASH", /\b(TUNAI|CASH)\b/],
  ["DEBIT", /\bDEBIT\b/],
  ["CREDIT", /\b(KREDIT|CREDIT)\b/],
  ["QRIS", /\bQRIS\b/],
  ["EWALLET", /\b(E-?WALLET|GOPAY|OVO|DANA|SHOPEEPAY)\b/],
];

const META_LINE =
  /^(JL\b|JALAN\b|NO\b|NOTA\b|TELP|TLP|HP\b|WA\b|KASIR|CASHIER|TANGGAL|TGL|DATE|JAM\b|TIME|WAKTU|STRUK|INVOICE|ALAMAT|NPWP|TRX|TERIMA|THANK|MEJA|TABLE|ORDER|NAMA\b|PELANGGAN|CUSTOMER|SHIFT|STAFF|OPERATOR)/i;

function labelOf(upper) {
  for (const [name, pattern] of LABELS) if (pattern.test(upper)) return name;
  return null;
}

// Amount for a label line: the last amount on it, or a lone amount on the next line
// (OCR frequently splits "TOTAL ........ 40.500" into two lines).
function amountFor(lines, i) {
  const tokens = moneyTokens(lines[i]);
  if (tokens.length) return tokens[tokens.length - 1].amount;

  const next = lines[i + 1];
  if (next && !labelOf(next.toUpperCase())) {
    const nextTokens = moneyTokens(next);
    if (nextTokens.length === 1 && next.replace(/[^A-Za-z]/g, "").length <= 3) return nextTokens[0].amount;
  }
  return null;
}

function parseItems(lines, stopAt) {
  const items = [];
  let pendingName = null;

  for (const line of lines.slice(0, stopAt)) {
    const upper = line.toUpperCase();
    if (META_LINE.test(line) || findDates(line).length || /\d{1,2}:\d{2}/.test(line)) {
      pendingName = null;
      continue;
    }

    const tokens = moneyTokens(line).filter((t) => isMoneyLike(t.text));
    const last = tokens[tokens.length - 1];
    // The price must be at the end of the line (allowing a trailing letter flag such as "A" / "B").
    const atEnd = last && /^\s*[A-Za-z]?\s*$/.test(line.slice(last.index + last.text.length));

    if (!last || !atEnd) {
      pendingName = /[A-Za-z]{3}/.test(line) ? cleanValue(line) : null;
      continue;
    }

    let name = cleanValue(line.slice(0, last.index).replace(/(?:RP|RM|IDR)\.?\s*$/i, ""));
    let quantity;

    // "2 x 9.000  18.000": quantity line under a name-only line
    const qtyLine = name.match(/^(\d+(?:[.,]\d+)?)\s*[xX*@]\s*(?:(?:RP|RM)\.?\s*)?[\d.,]+\s*(?:[xX=]\s*)?$/);
    if (qtyLine) {
      quantity = Number(qtyLine[1].replace(",", "."));
      name = pendingName || "";
    } else {
      // "INDOMIE GORENG 2 x 3.200  6.400": quantity x unit price after the name
      const inline = name.match(/^(.*?[A-Za-z].*?)\s+(\d+(?:[.,]\d+)?)\s*[xX*@]\s*(?:(?:RP|RM)\.?\s*)?[\d.,]+$/);
      const lead = name.match(/^(\d{1,3})\s*[xX]?\s+(?=[A-Za-z])/);
      if (inline) {
        name = inline[1];
        quantity = Number(inline[2].replace(",", "."));
      } else if (lead) {
        quantity = Number(lead[1]);
        name = name.slice(lead[0].length);
      }
    }

    pendingName = null;
    if (!/[A-Za-z]{2}/.test(name) && !qtyLine) continue;
    if (upper.includes("<")) continue;

    const item = { name, price: last.amount };
    if (quantity !== undefined) item.quantity = quantity;
    items.push(item);
  }
  return items;
}

function parseMerchant(lines) {
  for (const line of lines.slice(0, 6)) {
    if (META_LINE.test(line) || findDates(line).length || labelOf(line.toUpperCase())) continue;
    const name = cleanValue(line);
    if ((name.match(/[A-Za-z]/g) || []).length >= 3 && !/^\+?[\d\s()-]{6,}$/.test(name)) return name;
  }
  return undefined;
}

export function parseStruk(text) {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const fields = {};

  const labelled = {};
  let firstSummary = lines.length;
  lines.forEach((line, i) => {
    const label = labelOf(line.toUpperCase());
    if (!label) return;
    if (["subtotal", "grandTotal", "total", "totalAlt"].includes(label)) firstSummary = Math.min(firstSummary, i);
    const amount = amountFor(lines, i);
    if (amount === null) return;
    // Totals come after subtotals, so the last occurrence of a label wins.
    labelled[label] = amount;
    if (label === "paid") {
      const method = METHODS.find(([, pattern]) => pattern.test(line.toUpperCase()));
      if (method) labelled.method = method[0];
    }
  });

  const dates = findDates(text);
  // Prefer a date on a "TANGGAL / TGL / DATE" line (receipts also print expiry / promo dates).
  const labelledDate = dates.find((d) => {
    const lineStart = text.lastIndexOf("\n", d.index) + 1;
    return /\b(TGL|TANGGAL|DATE)\b/i.test(text.slice(lineStart, d.index));
  });
  const date = labelledDate || dates[0];
  if (date) {
    fields.date = date.raw;
    fields.dateIso = date.iso;
  }

  const time = text.match(/(?<!\d)([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?(?!\d)/);
  if (time) fields.time = `${time[1].padStart(2, "0")}:${time[2]}`;

  const total = labelled.grandTotal ?? labelled.total ?? labelled.totalAlt;
  if (total !== undefined) fields.total = total;

  const merchant = parseMerchant(lines);
  if (merchant) fields.merchant = merchant;

  const items = parseItems(lines, firstSummary);
  if (items.length) fields.items = items;

  if (labelled.subtotal !== undefined) fields.subtotal = labelled.subtotal;
  if (labelled.discount !== undefined) fields.discount = labelled.discount.replace(/^-/, "");
  if (labelled.tax !== undefined) fields.tax = labelled.tax;
  if (labelled.paid !== undefined) fields.paid = labelled.paid;
  if (labelled.change !== undefined) fields.change = labelled.change;
  if (labelled.method) fields.paymentMethod = labelled.method;

  return fields;
}
