import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseKtp } from "../../src/parsers/ktp.parser.js";

describe("KTP Parser", () => {
  it("should correctly parse standard Indonesian KTP text", () => {
    const rawText = `
PROVINSI DKI JAKARTA
JAKARTA SELATAN
NIK : 3171012304950001
Nama : BUDI SANTOSO
Tempat/Tgl Lahir : JAKARTA, 23-04-1995
Jenis Kelamin : LAKI-LAKI
Alamat : JL. JENDERAL SUDIRMAN KAV 52
Agama : ISLAM
Status Perkawinan : BELUM KAWIN
Pekerjaan : KARYAWAN SWASTA
Kewarganegaraan : WNI
Berlaku Hingga : SEUMUR HIDUP
    `;

    const result = parseKtp(rawText);

    assert.equal(result.nik, "3171012304950001");
    assert.equal(result.nama, "BUDI SANTOSO");
    assert.equal(result.tempatTglLahir, "JAKARTA, 23-04-1995");
    assert.equal(result.jenisKelamin, "LAKI-LAKI");
    assert.equal(result.alamat, "JL. JENDERAL SUDIRMAN KAV 52");
    assert.equal(result.agama, "ISLAM");
    assert.equal(result.statusPerkawinan, "BELUM KAWIN");
    assert.equal(result.pekerjaan, "KARYAWAN SWASTA");
    assert.equal(result.kewarganegaraan, "WNI");
  });

  it("should handle partial or missing fields gracefully", () => {
    const rawText = "NIK: 3201015501000002\nNama: SITI AMINAH\nJenis Kelamin: PEREMPUAN";
    const result = parseKtp(rawText);

    assert.equal(result.nik, "3201015501000002");
    assert.equal(result.nama, "SITI AMINAH");
    assert.equal(result.jenisKelamin, "PEREMPUAN");
    assert.equal(result.agama, undefined);
    assert.equal(result.alamat, undefined);
  });
  it("should recover fields from noisy OCR output with garbled labels", () => {
    const rawText = [
      "PROVINSI JAWA TENGAH ~~ 5",
      "KABUPATEN PEMALANG ~~",
      "NIK : 3327122007030002 -",
      "Nema : DIMAS ANDHIKA :",
      "Eat = == :",
      "TempatiTgl Lah : PEMALANG, 2003 — —— he. -",
      "Jen Sales = LAKI-LAKI Gol. Darah :- =",
      "Alamat : DUSUN SITEMU KEBOJONGAN BP :",
      "RTRW DURGOT— Se —— en =",
      "KeilDesa  :KEBOJONGAN — ===",
      "Agama ISLAM = =",
      "Status Perkawinan: BELUM KAWIN == ~~ PEMALANG —",
      "Pekerjaan  :BELUW/TIDAKBEKERJA  — 77.082000",
      "Kewarganegaraan : WNI —— == >= =",
      "— Berlaku Hingga : SEUMUR HIDUP — a —",
    ].join("\n");

    const result = parseKtp(rawText);

    assert.equal(result.provinsi, "JAWA TENGAH");
    assert.equal(result.kabupatenKota, "KABUPATEN PEMALANG");
    assert.equal(result.nik, "3327122007030002");
    assert.equal(result.nama, "DIMAS ANDHIKA");
    assert.equal(result.tempatLahir, "PEMALANG");
    assert.equal(result.tanggalLahir, "20-07-2003");
    assert.equal(result.tempatTglLahir, "PEMALANG, 20-07-2003");
    assert.equal(result.jenisKelamin, "LAKI-LAKI");
    assert.equal(result.golDarah, "-");
    assert.equal(result.alamat, "DUSUN SITEMU KEBOJONGAN BP");
    assert.equal(result.rtRw, undefined);
    assert.equal(result.kelDesa, "KEBOJONGAN");
    assert.equal(result.agama, "ISLAM");
    assert.equal(result.statusPerkawinan, "BELUM KAWIN");
    assert.equal(result.pekerjaan, "BELUM/TIDAK BEKERJA");
    assert.equal(result.kewarganegaraan, "WNI");
    assert.equal(result.berlakuHingga, "SEUMUR HIDUP");
    assert.deepEqual(result.inferredFromNik, ["tanggalLahir"]);
  });

  it("should derive birth date and gender from the NIK when the OCR lost them", () => {
    // DD=55 -> female, born on day 15
    const result = parseKtp("NIK : 3201015501000002\nNama : SITI AMINAH");

    assert.equal(result.tanggalLahir, "15-01-2000");
    assert.equal(result.jenisKelamin, "PEREMPUAN");
    assert.deepEqual(result.inferredFromNik, ["tanggalLahir", "jenisKelamin"]);
  });

  it("should tolerate letters misread as digits inside the NIK", () => {
    const result = parseKtp("NIK : 3171O12304950OO1\nNama : BUDI SANTOSO");
    assert.equal(result.nik, "3171012304950001");
  });
  it("should parse real OCR output of a photographed KTP (wrapped name, slash-less RT/RW)", () => {
    const rawText = [
      "PROVINSI JAWA TENGAH",
      "",
      "KABUPATEN PEMALANG",
      "",
      "NIK : 332?7122007030002",
      "Nara DIMAS ANDHIKA",
      "FIRMANSYAH",
      "Tempati Tgi Lahir : PEMALANG, 20-07-2003",
      "Jenis kelamin : LAKI-LAKI Gol. Darah :-",
      "Alamat : DUSUN SITEMU KEBOJONGAN",
      "RTRW : 007001",
      "",
      "KelDesa : KEBOJONGAN",
      "Kecamatan :COMAL",
      "",
      "Agama : ISLAM",
      "Status Perkawinan: BELUM KAWIN",
      "Pekerjaan : BELUM/TIDAK BEKERJA",
      "",
      "Kewarganegaraan : WNI",
      "Berlaku Hingga — : SEUMUR HIDUP",
    ].join("\n");

    assert.deepEqual(parseKtp(rawText), {
      provinsi: "JAWA TENGAH",
      kabupatenKota: "KABUPATEN PEMALANG",
      nik: "3327122007030002",
      nama: "DIMAS ANDHIKA FIRMANSYAH",
      tempatLahir: "PEMALANG",
      tanggalLahir: "20-07-2003",
      tempatTglLahir: "PEMALANG, 20-07-2003",
      jenisKelamin: "LAKI-LAKI",
      golDarah: "-",
      alamat: "DUSUN SITEMU KEBOJONGAN",
      rtRw: "007/001",
      kelDesa: "KEBOJONGAN",
      kecamatan: "COMAL",
      agama: "ISLAM",
      statusPerkawinan: "BELUM KAWIN",
      pekerjaan: "BELUM/TIDAK BEKERJA",
      kewarganegaraan: "WNI",
      berlakuHingga: "SEUMUR HIDUP",
    });
  });

  it("should place lines with unreadable labels by their position on the card", () => {
    const rawText = [
      "PROVINSI JAWA TENGAH SS.",
      "KABUPATEN PEMALANG",
      "NIK : 3327122007030002",
      "Verma : DIMAS ANDHIKA",
      "FIRMANSYAH :",
      "TempatiTgi Lahir : PEMALANG, 20-07-2003 pn.",
      "At Kelamin daa : KERS SG AGAn w Da -",
      "mat : DUSUN SITEMU KEBOJONGA Pn 55 8",
      "RTRW : 007001 an 5 u Ld TM 5 S",
      "KeliDesa — :KEBOJONGAN —— LA :",
      "Kecamatan :COMAL : aa -",
      "— ISLAM : — . S",
      "tus Perkawinan: BELUM KAWIN SS SEE G-",
      "Pekerjaan : BELUM/TIDAK BEKERJA En 27082020 SS",
      "Kewarganegaraan “WNI : Sm ee Hip in",
    ].join("\n");

    const result = parseKtp(rawText);

    assert.equal(result.nama, "DIMAS ANDHIKA FIRMANSYAH");
    assert.equal(result.alamat, "DUSUN SITEMU KEBOJONGA");
    assert.equal(result.rtRw, "007/001");
    assert.equal(result.kelDesa, "KEBOJONGAN");
    assert.equal(result.kecamatan, "COMAL");
    assert.equal(result.agama, "ISLAM");
    assert.equal(result.statusPerkawinan, "BELUM KAWIN");
    assert.equal(result.pekerjaan, "BELUM/TIDAK BEKERJA");
    assert.equal(result.kewarganegaraan, "WNI");
    assert.equal(result.jenisKelamin, "LAKI-LAKI");
    assert.deepEqual(result.inferredFromNik, ["jenisKelamin"]);
  });
});
