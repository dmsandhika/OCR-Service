# dmsandhika/ocr-client (PHP)

Official PHP Client SDK for OCR Service. Membantu integrasi pemindaian OCR dan parsing dokumen terstruktur (**KTP**, **MyKad Malaysia**, **Paspor**, **Struk Belanja**, dan **Landing Page**) ke aplikasi PHP dan framework seperti **Laravel** atau **Symfony**. Dukungan bulk scan multi-file.

## Instalasi via Composer

```bash
composer require dmsandhika/ocr-client
```

## Persyaratan
- PHP 8.1 atau lebih baru
- Ekstensi cURL atau Guzzle HTTP

---

## Contoh Penggunaan

### 1. Penggunaan Standar di PHP

```php
<?php

require 'vendor/autoload.php';

use Dmsandhika\OcrClient\OcrClient;
use Dmsandhika\OcrClient\Exceptions\OcrException;

$client = new OcrClient(
    baseUrl: 'http://localhost:3000',
    apiKey: 'your-platform-api-key'
);

try {
    // Memindai KTP
    $result = $client->scan(__DIR__ . '/sample-ktp.jpg', type: 'ktp');

    echo "Teks OCR:\n" . $result['text'] . "\n";
    echo "Akurasi: " . $result['confidence'] . "%\n";
    
    // Field terstruktur otomatis
    if (isset($result['fields'])) {
        echo "NIK: " . ($result['fields']['nik'] ?? '-') . "\n";
        echo "Nama: " . ($result['fields']['nama'] ?? '-') . "\n";
        echo "Alamat: " . ($result['fields']['alamat'] ?? '-') . "\n";
    }

    // Memindai Screenshot Landing Page Panjang
    $lpResult = $client->scan(__DIR__ . '/landing-page.png', type: 'landing_page');
    print_r($lpResult['fields']['ctas']);     // Daftar tombol CTA
    print_r($lpResult['fields']['pricing']);  // Pola harga & diskon
    print_r($lpResult['fields']['contacts']); // Email, WhatsApp, Domain

    // Bulk Scan Banyak Gambar Sekaligus
    $bulkResults = $client->scanBulk([
        __DIR__ . '/sample-ktp.jpg',
        __DIR__ . '/landing-page.png',
    ], type: 'landing_page');
    echo "Total diproses: " . count($bulkResults) . "\n";
} catch (OcrException $e) {
    echo "Gagal OCR: " . $e->getMessage() . " (Status: " . $e->getStatusCode() . ")\n";
}
```

### 2. Penggunaan di Controller Laravel

```php
namespace App\Http\Controllers;

use Illuminate\Http\Request;
use Dmsandhika\OcrClient\OcrClient;

class VerificationController extends Controller
{
    public function verifyKtp(Request $request, OcrClient $ocr)
    {
        $request->validate([
            'ktp_image' => 'required|image|max:10240',
        ]);

        $file = $request->file('ktp_image');
        
        // Pindai langsung file upload Laravel
        $result = $ocr->scan($file->getRealPath(), 'ktp');

        return response()->json([
            'status' => 'success',
            'nik'    => $result['fields']['nik'] ?? null,
            'nama'   => $result['fields']['nama'] ?? null,
            'score'  => $result['confidence'],
        ]);
    }
}
```

## Kuota & Rate Limit

Server membatasi pemakaian per API key (default **50 scan/jam, 300/hari, 3.000/bulan**; bisa berbeda per key). Saat batas tercapai server membalas HTTP `429` (dengan header `Retry-After`), dan client melempar exception. Ukuran file maksimal **8 MB**, bulk maksimal **5 file** per request. Tangani `429` dan `503` dengan mencoba lagi setelah jeda.

## Tipe Dokumen yang Didukung

- `ktp` — Kartu Tanda Penduduk Indonesia (provinsi, kabupaten/kota, NIK, nama, tempat & tanggal lahir, jenis kelamin, gol. darah, alamat, RT/RW, kel/desa, kecamatan, agama, status perkawinan, pekerjaan, kewarganegaraan, berlaku hingga). Field yang tidak terbaca dari gambar (mis. tanggal lahir) diturunkan dari NIK dan dicatat di `fields.inferredFromNik`.
- `ic` — MyKad Malaysia (Nomor IC, Jantina, Tarikh Lahir & Tempat Lahir otomatis dari nomor IC, Nama, Alamat, Poskod, Negeri, Agama).
- `passport` — Paspor: Machine-Readable Zone (MRZ) digabung dengan zona visual (nama lengkap, tempat lahir, tanggal terbit, kantor penerbit, NIK). `fields.mrzValid` menunjukkan apakah check digit MRZ valid.
- `struk` — Struk belanja / kuitansi (merchant, tanggal & jam, daftar item, subtotal, diskon, pajak, total, bayar, kembalian, metode pembayaran).

## Lisensi

[MIT](../../LICENSE)
