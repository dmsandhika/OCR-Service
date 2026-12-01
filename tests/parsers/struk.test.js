import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseStruk } from "../../src/parsers/struk.parser.js";

describe("Receipt (Struk) Parser", () => {
  it("should extract date and total amount from receipt text", () => {
    const rawText = `
TOKO SERBA ADA
JL. MELATI NO. 10
TANGGAL: 18/08/2026
KASIR: 02

ROTI TAWAR        18.000
SUSU UHT          22.500
SUBTOTAL          40.500
TOTAL             40.500
TUNAI             50.000
KEMBALI            9.500

TERIMA KASIH
    `;

    const result = parseStruk(rawText);

    assert.equal(result.date, "18/08/2026");
    assert.equal(result.total, "40500");
  });

  it("should ignore lines with TOTAL DISKON or TOTAL BAYAR when detecting total", () => {
    const rawText = `
TOTAL DISKON: 5.000
TOTAL: 75.000
    `;

    const result = parseStruk(rawText);
    assert.equal(result.total, "75000");
  });
  it("should not turn decimals into extra zeros (40.500,00 is 40500)", () => {
    assert.equal(parseStruk("TOTAL 40.500,00").total, "40500");
    assert.equal(parseStruk("TOTAL RM 12.50").total, "12.50");
    assert.equal(parseStruk("TOTAL 1,250,000").total, "1250000");
  });

  it("should skip TOTAL ITEM counts and read the real total, even when split over two lines", () => {
    const result = parseStruk("TOTAL ITEM : 3\nTOTAL\n27.750");
    assert.equal(result.total, "27750");
  });

  it("should fix zeros misread as letter O inside amounts", () => {
    assert.equal(parseStruk("TOTAL 40.5OO").total, "40500");
  });

  it("should parse a full receipt: merchant, date, time, items, tax and payment", () => {
    const rawText = [
      "INDOMARET CIKINI",
      "JL. CIKINI RAYA NO. 10",
      "TELP 021-5551234",
      "18/08/2026 14:35 KASIR: 02",
      "AQUA 600ML          3.500",
      "INDOMIE GORENG 2 x 3.200   6.400",
      "ROTI TAWAR SARI",
      " 1 x 18.000   18.000",
      "SUBTOTAL            27.900",
      "DISKON              -2.900",
      "PPN 11%              2.750",
      "TOTAL ITEM : 3",
      "TOTAL               27.750",
      "TUNAI               50.000",
      "KEMBALI             22.250",
    ].join("\n");

    assert.deepEqual(parseStruk(rawText), {
      date: "18/08/2026",
      dateIso: "2026-08-18",
      time: "14:35",
      total: "27750",
      merchant: "INDOMARET CIKINI",
      items: [
        { name: "AQUA 600ML", price: "3500" },
        { name: "INDOMIE GORENG", price: "6400", quantity: 2 },
        { name: "ROTI TAWAR SARI", price: "18000", quantity: 1 },
      ],
      subtotal: "27900",
      discount: "2900",
      tax: "2750",
      paid: "50000",
      change: "22250",
      paymentMethod: "CASH",
    });
  });

  it("should understand written months and reject impossible dates", () => {
    assert.equal(parseStruk("12 Agu 2026").dateIso, "2026-08-12");
    assert.equal(parseStruk("TGL 2026-08-18").dateIso, "2026-08-18");
    assert.equal(parseStruk("NO 99/99/2026").date, undefined);
  });
});
