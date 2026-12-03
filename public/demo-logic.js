// Pure helpers for the landing page (no DOM access), so they can be unit-tested in Node.

export const TYPE_LABELS = {
  "": "Teks umum (tanpa parsing)",
  ktp: "KTP Indonesia",
  ic: "MyKad Malaysia",
  passport: "Paspor",
  struk: "Struk belanja",
};

// Display order + labels per document type. Fields not listed here are still shown, after these.
export const FIELD_LABELS = {
  ktp: {
    provinsi: "Provinsi", kabupatenKota: "Kabupaten/Kota", nik: "NIK", nama: "Nama",
    tempatLahir: "Tempat lahir", tanggalLahir: "Tanggal lahir", jenisKelamin: "Jenis kelamin",
    golDarah: "Gol. darah", alamat: "Alamat", rtRw: "RT/RW", kelDesa: "Kel/Desa", kecamatan: "Kecamatan",
    agama: "Agama", statusPerkawinan: "Status perkawinan", pekerjaan: "Pekerjaan",
    kewarganegaraan: "Kewarganegaraan", berlakuHingga: "Berlaku hingga",
  },
  ic: {
    icNumber: "No. IC", nama: "Nama", tarikhLahir: "Tanggal lahir", tempatLahir: "Negara bagian lahir",
    jantina: "Jantina", warganegara: "Warganegara", agama: "Agama", alamat: "Alamat", poskod: "Poskod", negeri: "Negeri",
  },
  passport: {
    fullName: "Nama lengkap", surname: "Nama keluarga", givenNames: "Nama depan", passportNumber: "No. paspor",
    countryCode: "Kode negara", nationality: "Kewarganegaraan (kode)", nationalityName: "Kewarganegaraan",
    dateOfBirth: "Tanggal lahir", placeOfBirth: "Tempat lahir", sex: "Jenis kelamin",
    dateOfIssue: "Tanggal terbit", expiryDate: "Berlaku hingga", issuingOffice: "Kantor penerbit",
    nik: "NIK", mrzValid: "Checksum MRZ",
  },
  struk: {
    merchant: "Toko", date: "Tanggal", time: "Jam", items: "Item", subtotal: "Subtotal", discount: "Diskon",
    tax: "Pajak", total: "Total", paid: "Dibayar", change: "Kembalian", paymentMethod: "Metode bayar",
  },
};

const MONEY_KEYS = new Set(["subtotal", "discount", "tax", "total", "paid", "change"]);
const SENSITIVE_KEYS = new Set(["nik", "icNumber", "passportNumber"]);
const HIDDEN_KEYS = new Set(["inferredFromNik"]);

export const humanizeKey = (key) =>
  key.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase());

export function formatMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value);
  return `Rp ${n.toLocaleString("id-ID", { maximumFractionDigits: 2 })}`;
}

// Keep the first 4 and last 3 characters of an ID number: 3327••••••••0002 -> 3327•••••••••002
export function maskValue(key, value) {
  const text = String(value);
  if (!SENSITIVE_KEYS.has(key) || text.length <= 8) return text;
  return `${text.slice(0, 4)}${"•".repeat(text.length - 7)}${text.slice(-3)}`;
}

function formatValue(key, value) {
  if (typeof value === "boolean") return value ? "Valid" : "Tidak valid";
  if (key === "items" && Array.isArray(value)) {
    return value
      .map((item) => {
        const qty = item.quantity ? `${item.quantity} × ` : "";
        return `${qty}${item.name} — ${formatMoney(item.price)}`;
      })
      .join("\n");
  }
  if (MONEY_KEYS.has(key)) return formatMoney(value);
  if (Array.isArray(value)) return value.join(", ");
  if (value && typeof value === "object") return JSON.stringify(value);
  return String(value);
}

// Rows for the result table: [{ key, label, value, note? }], in a sensible order.
export function describeFields(type, fields, { mask = false } = {}) {
  const labels = FIELD_LABELS[type] || {};
  const inferred = new Set(fields?.inferredFromNik || []);
  const entries = Object.entries(fields || {}).filter(([key]) => !HIDDEN_KEYS.has(key));
  const hasSplitBirth = "tempatLahir" in (fields || {}) || "tanggalLahir" in (fields || {});

  const rank = (key) => {
    const i = Object.keys(labels).indexOf(key);
    return i === -1 ? Number.MAX_SAFE_INTEGER : i;
  };

  return entries
    .filter(([key]) => !(type === "ktp" && key === "tempatTglLahir" && hasSplitBirth))
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([key, raw]) => {
      const value = formatValue(key, raw);
      const row = { key, label: labels[key] || humanizeKey(key), value: mask ? maskValue(key, value) : value };
      if (inferred.has(key)) row.note = "diturunkan dari NIK";
      return row;
    });
}

export const confidenceLevel = (n) => (n >= 80 ? "good" : n >= 60 ? "ok" : "low");

export function formatDuration(seconds) {
  const s = Math.max(1, Math.round(seconds));
  if (s < 90) return `${s} detik`;
  if (s < 5400) return `${Math.round(s / 60)} menit`;
  return `${Math.round(s / 3600)} jam`;
}

// Turns an error response into a message for people (the server's text is already Indonesian
// for the demo, but rate-limit and network errors need wording).
export function errorMessage(status, body, retryAfter) {
  const wait = retryAfter ? ` Coba lagi dalam ${formatDuration(retryAfter)}.` : "";
  if (status === 429) return `Batas demo tercapai.${wait} Untuk pemakaian lebih banyak, minta API key.`;
  if (status === 503) return `Server sedang sibuk.${wait || " Coba lagi sebentar."}`;
  if (status === 0) return "Tidak bisa terhubung ke server. Periksa koneksi internet kamu.";
  return body?.error || `Terjadi kesalahan (kode ${status}).`;
}

export function buildSnippets(origin) {
  return {
    local: `// npm install @dmsandhika/ocr-client
// OCR jalan di projek kamu sendiri: tanpa server, tanpa API key, bisa offline.
import { OcrClient } from '@dmsandhika/ocr-client';

const ocr = new OcrClient();

const result = await ocr.scan('./ktp.jpg', { type: 'ktp' });
console.log(result.fields.nik, result.fields.nama);

await ocr.close();`,
    js: `import { OcrClient } from '@dmsandhika/ocr-client';

const client = new OcrClient({
  baseUrl: '${origin}',
  apiKey: process.env.OCR_API_KEY,
});

const result = await client.scan(imageBuffer, { type: 'ktp' });
console.log(result.fields.nik, result.fields.nama);`,
    php: `use Dmsandhika\\OcrClient\\OcrClient;

$client = new OcrClient('${origin}', getenv('OCR_API_KEY'));

$result = $client->scan('/path/ktp.jpg', type: 'ktp');
echo $result['fields']['nik'] . ' ' . $result['fields']['nama'];`,
    curl: `curl -X POST ${origin}/ocr \\
  -H "x-api-key: $OCR_API_KEY" \\
  -F "file=@ktp.jpg" \\
  -F "type=ktp"`,
  };
}

// Message for the ?auth=<reason> the server adds after a failed GitHub login.
export function authMessage(reason, minDays = 7) {
  switch (reason) {
    case "state": return "Login dibatalkan atau sudah kedaluwarsa. Silakan coba masuk lagi.";
    case "github": return "GitHub tidak dapat dihubungi. Coba lagi sebentar.";
    case "too_new": return `Akun GitHub kamu masih terlalu baru. Syaratnya, akun berumur minimal ${minDays} hari.`;
    case "disabled": return "Akun ini dinonaktifkan.";
    default: return null;
  }
}

export function formatDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" });
}

const WINDOW_LABELS = { hourly: "Per jam", daily: "Per hari", monthly: "Per bulan" };

// Rows describing the remaining quota: [{ label, value }]
export function quotaRows(quota = {}) {
  return Object.entries(WINDOW_LABELS)
    .filter(([window]) => quota[window])
    .map(([window, label]) => ({
      label,
      value: `${quota[window].remaining.toLocaleString("id-ID")} dari ${quota[window].limit.toLocaleString("id-ID")} tersisa`,
    }));
}

// "ocr_3de3" -> "ocr_3de3••••••••" : enough to recognise which key it is, never usable.
export const maskedKey = (prefix) => `${prefix}${"•".repeat(12)}`;
