# @dmsandhika/ocr-client

Official JavaScript & TypeScript client library for OCR Service.

## Fitur

- **Jalan lokal di projek kamu**: `npm install` lalu langsung pakai. Tidak perlu server, tidak perlu API key, bisa offline. Engine OCR (Tesseract) dan data bahasa (`eng`, `ind`, `msa`) ikut terpasang.
- Atau pakai **mode server** (`baseUrl` + `apiKey`) kalau kamu punya OCR Service yang di-host.
- Node.js 20.9+ untuk mode lokal (batas minimum `sharp`). Mode server juga jalan di browser, Deno, dan Bun.
- Lengkap dengan TypeScript definitions (`.d.ts`).
- Ekstraksi terstruktur otomatis untuk **KTP**, **MyKad Malaysia (IC)**, **Paspor (MRZ + zona visual)**, **Struk/Receipt**, dan **Landing Page** (CTAs, Pricing, Kontak, dsb).
- Dukungan **Bulk Scan** (`scanBulk`) dengan concurrency control.

## Instalasi

```bash
npm install @dmsandhika/ocr-client
```

Ukuran install sekitar 80 MB di `node_modules` (binary `sharp` + WASM Tesseract); data bahasa hanya ~5 MB.

## Mulai cepat (lokal, tanpa server)

```javascript
import { OcrClient } from '@dmsandhika/ocr-client';

const ocr = new OcrClient(); // tanpa baseUrl/apiKey = OCR jalan di proses Node kamu

const result = await ocr.scan('./ktp.jpg', { type: 'ktp' }); // path, Buffer, Uint8Array, Blob, atau File
console.log(result.fields?.nik, result.fields?.nama);

await ocr.close(); // matikan worker OCR supaya proses bisa selesai
```

Catatan mode lokal:
- Scan pertama sedikit lebih lambat karena worker Tesseract dinyalakan; scan berikutnya memakai ulang worker yang sama.
- OCR memakai CPU mesin kamu. Hanya untuk Node.js (bukan browser).
- Platform serverless dengan batas ukuran paket kecil (mis. Vercel/Lambda gratis) mungkin tidak muat.
- Batas kuota/rate limit di bawah hanya berlaku di mode server.

## Mode server

Untuk memakai OCR Service yang di-host (mis. dari browser, atau supaya beban OCR tidak di mesin kamu), isi `baseUrl` dan `apiKey`.

### Node.js (ESM / TypeScript)

```typescript
import { OcrClient } from '@dmsandhika/ocr-client';
import fs from 'node:fs/promises';

const client = new OcrClient({
  baseUrl: 'http://localhost:3000',
  apiKey: 'your-api-key',
});

// Periksa kesehatan server
await client.health();

// Scan KTP
const imageBuffer = await fs.readFile('./sample-ktp.jpg');
const result = await client.scan(imageBuffer, { type: 'ktp' });

console.log('NIK:', result.fields?.nik);
console.log('Nama:', result.fields?.nama);
console.log('TTL:', result.fields?.tempatTglLahir);
console.log('RT/RW:', result.fields?.rtRw, '| Kec:', result.fields?.kecamatan);
console.log('Confidence:', result.confidence);
// Field yang tidak terbaca dari gambar tapi diturunkan dari NIK (mis. tanggal lahir):
console.log('Diturunkan dari NIK:', result.fields?.inferredFromNik);

// Scan Screenshot Landing Page (Otomatis deteksi CTA, Harga, Kontak, Headline)
const lpBuffer = await fs.readFile('./landing-page-full.png');
const lp = await client.scan(lpBuffer, { type: 'landing_page' });
console.log('Headlines:', lp.fields?.headlines);
console.log('Tombol CTA:', lp.fields?.ctas);
console.log('Harga:', lp.fields?.pricing);
console.log('Kontak:', lp.fields?.contacts);

// Bulk Scan Banyak Gambar Sekaligus (Concurrency Control)
const bulkResults = await client.scanBulk([imageBuffer, lpBuffer], {
  concurrency: 2,
});
console.log('Total diproses:', bulkResults.length);
```

### Browser (File Input)

```javascript
import { OcrClient } from '@dmsandhika/ocr-client';

const client = new OcrClient({
  baseUrl: 'https://ocr.yourdomain.com',
  apiKey: 'your-public-key',
});

const input = document.querySelector('input[type="file"]');
input.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  const res = await client.scan(file, { type: 'struk' });
  console.log('Total Belanja:', res.fields?.total);
});
```

## Kuota & Rate Limit

Server membatasi pemakaian per API key (default **50 scan/jam, 300/hari, 3.000/bulan**; bisa berbeda per key). Saat batas tercapai server membalas `429` dan client melempar `OcrError`:

```javascript
import { OcrClient, OcrError } from '@dmsandhika/ocr-client';

try {
  await client.scan(imageBuffer, { type: 'ktp' });
} catch (err) {
  if (err instanceof OcrError && err.statusCode === 429) {
    // err.responseBody -> { error, window: 'hourly' | 'daily' | 'monthly', limit, resetAt }
    console.log(`Kuota ${err.responseBody.window} habis, reset ${err.responseBody.resetAt}`);
  } else if (err instanceof OcrError && err.statusCode === 503) {
    // server sedang sibuk, coba lagi beberapa detik lagi
  }
  throw err;
}
```

Batas lain: ukuran file maksimal **8 MB**, bulk maksimal **5 file** per request.

## Lisensi

[MIT](../../LICENSE)
