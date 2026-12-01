import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseIc } from "../../src/parsers/ic.parser.js";

describe("Malaysian IC (MyKad) Parser", () => {
  it("should parse MyKad IC text correctly with male gender", () => {
    const rawText = `
KAD PENGENALAN MALAYSIA
MOHD AMIRUL BIN HASSAN
900512-14-5531
WARGANEGARA
ISLAM
NO 15 JALAN AMPANG
50450 KUALA LUMPUR
    `;

    const result = parseIc(rawText);

    assert.equal(result.icNumber, "900512-14-5531");
    assert.equal(result.jantina, "LELAKI");
    assert.equal(result.warganegara, "WARGANEGARA");
    assert.equal(result.agama, "ISLAM");
    assert.equal(result.nama, "MOHD AMIRUL BIN HASSAN");
    assert.ok(result.alamat.includes("NO 15 JALAN AMPANG"));
  });

  it("should parse female gender when the last digit is even", () => {
    const rawText = `
SITI NURHALIZA BINTI AHMAD
920314-10-6784
WARGANEGARA
ISLAM
    `;

    const result = parseIc(rawText);

    assert.equal(result.icNumber, "920314-10-6784");
    assert.equal(result.jantina, "PEREMPUAN");
    assert.equal(result.nama, "SITI NURHALIZA BINTI AHMAD");
  });
  it("should parse a real MyKad scan where name and address come below the IC number", () => {
    const rawText = [
      "KAD PENGENALAN TN",
      "",
      "MALAYSIA |",
      "550106-12-5821",
      "",
      "MyKad",
      "",
      "ROWAN SEBASTIAN",
      "ATKINSON",
      "",
      "GDW KAMPUNG BAYANGAN",
      "",
      "80000 KENINGAU WARGANEGARA",
      "SABAH KHUNSA",
    ].join("\n");

    assert.deepEqual(parseIc(rawText), {
      icNumber: "550106-12-5821",
      jantina: "LELAKI",
      tarikhLahir: "06-01-1955",
      tempatLahir: "SABAH",
      warganegara: "WARGANEGARA",
      nama: "ROWAN SEBASTIAN ATKINSON",
      alamat: "GDW KAMPUNG BAYANGAN, 80000 KENINGAU, SABAH",
      poskod: "80000",
      negeri: "SABAH",
    });
  });

  it("should not let OCR junk lines leak into the name or address", () => {
    const rawText = [
      "OEE ae aa TA",
      "Cea: aii i A",
      "KAD PENGENALAN",
      "MALAYSIA | Medi S<",
      "550106-12-5821",
      "| alc",
      "—",
      "ROWAN SEBASTIAN Ng",
      "ATKINSON NX",
      "ES",
      "GDW KAMPUNG BAYANGAN rT aa",
      "80000 KENINGAU KHUNSA",
    ].join("\n");

    const result = parseIc(rawText);

    assert.equal(result.icNumber, "550106-12-5821");
    assert.ok(result.nama.startsWith("ROWAN SEBASTIAN ATKINSON"));
    assert.equal(result.alamat, "GDW KAMPUNG BAYANGAN, 80000 KENINGAU");
    assert.ok(!/MALAYSIA|Medi|alc/.test(`${result.nama} ${result.alamat}`));
  });

  it("should tolerate a lost dash in the IC number", () => {
    const result = parseIc("MOHD ALI BIN ABU\n9005121455\u200b31\nNO 1 JALAN BARU".replace("\u200b", ""));
    assert.equal(result.icNumber, "900512-14-5531");
  });
});
