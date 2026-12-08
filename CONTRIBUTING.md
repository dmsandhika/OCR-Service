# Panduan Kontribusi (Contributing Guide)

Terima kasih atas ketertarikan Anda untuk berkontribusi pada pengembangan **OCR Service**! 

Dokumentasi ini menjelaskan alur kerja, standar kode, dan cara menambahkan parser dokumen baru.

## Memulai Pengembangan Lokal

1. **Fork & Clone** repositori ini ke komputer Anda.
2. Pastikan terpasang **Node.js 20+**.
3. Pasang dependensi proyek:
   ```bash
   npm install
   ```
4. Buat file konfigurasi `.env` dan `config/api-keys.json`:
   ```bash
   cp .env.example .env
   npm run generate-key -- local-test
   ```
5. Jalankan server dalam mode development:
   ```bash
   npm run dev
   ```
   Buka `http://localhost:3000/docs` untuk mencoba API via antarmuka Swagger UI.

## Menjalankan Tes

CI menjalankan semua yang di bawah ini pada setiap Pull Request. Jalankan secara lokal sebelum membuka PR:

```bash
npm test                          # server + parser (Node 20, 22, 24 di CI)
(cd clients/js && npm ci && npm test)   # klien JS (@dmsandhika/ocr-client)
composer validate --strict --no-check-lock clients/php/composer.json   # klien PHP
find clients/php/src -name '*.php' -print0 | xargs -0 -n1 php -l
docker build .                    # memastikan image bisa dibangun
```

## Rilis

Rilis berjalan otomatis lewat workflow **Release** setiap kali ada push ke `master`. Push yang tidak menaikkan versi tidak mempublikasikan apa pun.

| Yang dinaikkan | Hasilnya |
| --- | --- |
| `version` di `package.json` | Tag `v<versi>`, GitHub release, dan image `ghcr.io/dmsandhika/ocr-service:<versi>` (tag stabil juga mendapat `latest`). Tag `v*` ini juga yang dibaca Packagist untuk klien PHP. |
| `version` di `clients/js/package.json` | `npm publish` untuk `@dmsandhika/ocr-client` dengan provenance, plus tag `ocr-client@<versi>` dan GitHub release. |

Langkahnya: naikkan versi di PR, merge ke `master`, lalu Release memverifikasi semua tes sebelum mempublikasikan. Satu tag menjadi penanda bahwa versi itu sudah dirilis, sehingga re-run tidak mempublikasikan versi yang sama dua kali.

Catatan:
- npm bisa menahan publish di tab **Staged Packages** di npmjs.com. Workflow tetap sukses, tetapi versi baru muncul setelah kamu menyetujuinya dengan 2FA.
- Jika build Docker gagal setelah tag dibuat, jalankan ulang lewat **Actions → Publish Docker Image → Run workflow** dengan versi yang sama.
- Publish klien JS memakai [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers), jadi tidak ada token npm di repositori. Trusted Publisher untuk `@dmsandhika/ocr-client` diatur di npmjs.com (repo `dmsandhika/OCR-Service`, workflow `release.yml`). Jika `release.yml` diganti nama, perbarui setelan itu, kalau tidak publish gagal dengan `E403`.

---

## Cara Menambahkan Parser Dokumen Baru

Jika ingin menambahkan dukungan ekstraksi dokumen baru (misalnya SIM, NPWP, atau Invoice):

1. Buat file parser baru di `src/parsers/<nama-dokumen>.parser.js`.
2. Terapkan fungsi pemrosesan teks yang mengembalikan objek data terstruktur:
   ```javascript
   export function parseNamaDokumen(text) {
     // Logika regex atau ekstraksi teks
     return {
       // field yang berhasil diekstrak
     };
   }
   ```
3. Daftarkan parser baru tersebut di `src/parsers/index.js`.
4. Perbarui dokumentasi di `README.md` pada tabel daftar dokumen yang didukung.

---

## Pedoman Pull Request

1. Buat branch baru dari branch `master` dengan nama deskriptif (contoh: `feat/sim-parser` atau `fix/ktp-nik-regex`).
2. Pastikan format kode konsisten dan tidak ada file konfigurasi pribadi (`.env`, `api-keys.json`) yang ikut terunggah.
3. Buat Pull Request dengan deskripsi yang jelas mengenai perubahan yang Anda lakukan.
