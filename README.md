# OCR Service

[![CI](https://github.com/dmsandhika/OCR-Service/actions/workflows/ci.yml/badge.svg)](https://github.com/dmsandhika/OCR-Service/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

OCR service powered by [Tesseract.js](https://github.com/naptha/tesseract.js), built as a standalone API so it can be reused across multiple platforms (web, mobile, backend integrations, etc). Supports English, Indonesian, and Malay text out of the box, plus optional structured field extraction for a few known document layouts (KTP, Malaysian IC, passport, and receipts).

## Features

- `POST /ocr` — upload an image, get back extracted text
- `POST /ocr/bulk` — bulk upload multiple images, get back structured results concurrently
- Structured field extraction: `ktp`, `ic`, `passport`, `struk`, and **`landing_page`** (CTAs, pricing, contacts, headlines, features)
- **Long screenshot auto-tiling** — uses `sharp` to slice full-height webpage captures into manageable segments, preventing memory overflow
- Per-platform API keys — each client gets its own key, revocable independently
- Interactive API docs at `/docs` (Swagger UI)
- Dockerized, with a persistent cache for Tesseract's language data

## Client SDKs (NPM & Composer)

Official client libraries are available for fast integration:

- **JavaScript / TypeScript (NPM)**: [`@dmsandhika/ocr-client`](clients/js)
  ```bash
  npm install @dmsandhika/ocr-client
  ```
- **PHP / Laravel (Composer)**: [`dmsandhika/ocr-client`](clients/php)
  ```bash
  composer require dmsandhika/ocr-client
  ```

## Tech Stack

- **Fastify** — HTTP server
- **tesseract.js** — OCR engine (runs server-side, not in the browser)
- **@fastify/multipart** — file upload handling
- **@fastify/swagger** + **@fastify/swagger-ui** — API documentation

## Getting Started

### Prerequisites

- Node.js 20+
- (Optional) Docker, for containerized deployment

### Local development

```bash
npm install
npm run dev
```

The server starts on `http://localhost:3000` (override with `PORT`).

### Configuration

Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `TESSDATA_CACHE_PATH` | `./.cache/tesseract` | Where downloaded Tesseract language data is cached |
| `API_KEYS_PATH` | `./config/api-keys.json` | Path to the API keys config file |

### API keys

Each platform that calls this service needs its own API key. Keys live in `config/api-keys.json` (gitignored — copy `config/api-keys.example.json` to get started), and are sent via the `x-api-key` header.

Generate a new key for a platform:

```bash
npm run generate-key -- <platform-name>
```

This appends the key to `config/api-keys.json` and prints it once — give it to whoever owns that platform.

If `config/api-keys.json` doesn't exist yet (e.g. fresh clone), the server generates a temporary key on startup and logs it — fine for local testing, not for anything shared.

## API

Full interactive docs (with a "try it out" file upload) are at `http://localhost:3000/docs` once the server is running.

### `POST /ocr`

**Headers:** `x-api-key: <your-key>`

**Body:** `multipart/form-data`

| Field | Required | Description |
|---|---|---|
| `file` | Yes | Image file — PNG, JPEG, WEBP, BMP, or TIFF, max 10MB |
| `type` | No | `ktp`, `ic`, `passport`, or `struk` — enables structured field extraction |

**Response**

```json
{
  "text": "extracted text...",
  "confidence": 91
}
```

With `type` set, the response also includes `type` and a `fields` object with whatever that document's parser could extract:

| `type` | Fields | Notes |
|---|---|---|
| `ktp` | provinsi, kabupatenKota, nik, nama, tempatLahir, tanggalLahir, tempatTglLahir, jenisKelamin, golDarah, alamat, rtRw, kelDesa, kecamatan, agama, statusPerkawinan, pekerjaan, kewarganegaraan, berlakuHingga | Images are preprocessed (grayscale, upscale, contrast) and read with the Indonesian model only. Labels are matched fuzzily and values snapped to known options. Birth date / gender missing from the OCR are derived from the NIK and listed in `inferredFromNik`. Still best with sharp, well-lit photos |
| `ic` | icNumber, jantina, tarikhLahir, tempatLahir, warganegara, agama, nama, alamat, poskod, negeri | Images are preprocessed and read in a layout-aware mode. IC number is pattern-matched (tolerates lost dashes); `jantina`, `tarikhLahir` and `tempatLahir` are derived from it. nama/alamat are best-effort since MyKad has no field labels: name = lines under the number, address = the lines after the gap |
| `passport` | countryCode, surname, givenNames, fullName, passportNumber, nationality, nationalityName, dateOfBirth, placeOfBirth, sex, dateOfIssue, expiryDate, issuingOffice, nik, mrzValid | Two OCR passes: the full page (visual zone) and the bottom strip read with the MRZ alphabet only. MRZ values are used when their check digits pass (`mrzValid`); otherwise the visual zone wins, so damaged MRZs and sample documents with filler data still give correct dates. Dates are ISO `YYYY-MM-DD`. `nik`, `placeOfBirth`, `dateOfIssue` and `issuingOffice` come from the visual zone only |
| `struk` | merchant, date, dateIso, time, items, subtotal, discount, tax, total, paid, change, paymentMethod | Amounts are normalised (`40.500,00` → `40500`, `RM 12.50` → `12.50`) and OCR zeros fixed (`40.5OO`). `TOTAL ITEM`/`TOTAL QTY` counts are not mistaken for the total. Item extraction is best-effort (`name`, `price`, optional `quantity`) since layouts vary per merchant; the summary fields are the reliable part. OCR uses the default settings — not yet tuned against real receipt photos |

## Docker

```bash
docker compose up -d --build
```

This builds the image, starts the service on `PORT` (default `3000`), and mounts:
- a named volume for the Tesseract language cache (`tessdata-cache`), so traineddata isn't re-downloaded on every restart
- `./config/api-keys.json` read-only into the container, so keys can be rotated without rebuilding

## Project Structure

```
clients/
  js/                    # JavaScript / TypeScript SDK (NPM)
  php/                   # PHP & Laravel SDK (Composer)
src/
  server.js              # Fastify app setup, Swagger, graceful shutdown
  config/apiKeys.js       # Loads config/api-keys.json, falls back to a temp key
  middleware/apiKey.js    # x-api-key auth
  routes/ocr.route.js     # POST /ocr
  services/ocr.service.js # Tesseract worker wrapper
  parsers/                # Per-document-type field extraction
tests/                   # Automated unit tests for document parsers
scripts/
  generate-api-key.js     # Generates and appends a new platform API key
```

## Known Limitations

- Document-type parsers (KTP, IC, passport, struk) have only been validated against clean synthetic test images, not real-world photos (skew, blur, lighting). Regex patterns may need tuning against real samples.
- Struk parsing only extracts date and total — no line items.
- OCR runs synchronously per request; concurrent or very large uploads may be slow. An async job queue is a planned next step if throughput becomes an issue.
