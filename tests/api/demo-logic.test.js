import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildSnippets, confidenceLevel, describeFields, errorMessage, formatDuration, maskValue,
} from "../../public/demo-logic.js";

describe("describeFields", () => {
  it("orders KTP fields like the card, labels them, and flags values derived from the NIK", () => {
    const rows = describeFields("ktp", {
      nama: "BUDI",
      nik: "3171012304950001",
      tanggalLahir: "23-04-1995",
      tempatTglLahir: "JAKARTA, 23-04-1995",
      tempatLahir: "JAKARTA",
      inferredFromNik: ["tanggalLahir"],
    });

    assert.deepEqual(rows.map((r) => r.label), ["NIK", "Nama", "Tempat lahir", "Tanggal lahir"]);
    assert.equal(rows.find((r) => r.key === "tanggalLahir").note, "diturunkan dari NIK");
    assert.ok(!rows.some((r) => r.key === "inferredFromNik" || r.key === "tempatTglLahir"));
  });

  it("formats receipts: amounts in rupiah and one line per item", () => {
    const rows = describeFields("struk", {
      total: "27750",
      items: [{ name: "AQUA", price: "3500", quantity: 2 }, { name: "ROTI", price: "18000" }],
    });
    const byKey = Object.fromEntries(rows.map((r) => [r.key, r.value]));

    assert.match(byKey.total, /^Rp 27\.750$/);
    assert.equal(byKey.items.split("\n").length, 2);
    assert.match(byKey.items, /2 × AQUA — Rp 3\.500/);
  });

  it("shows booleans in words and unknown fields with a readable name", () => {
    const rows = describeFields("passport", { mrzValid: false, someNewField: "x" });
    assert.equal(rows[0].value, "Tidak valid");
    assert.equal(rows[1].label, "Some New Field");
  });

  it("masks ID numbers on request, but nothing else", () => {
    const rows = describeFields("ktp", { nik: "3327122007030002", nama: "DIMAS" }, { mask: true });
    assert.equal(rows.find((r) => r.key === "nik").value, "3327•••••••••002");
    assert.equal(rows.find((r) => r.key === "nama").value, "DIMAS");
    assert.equal(maskValue("nik", "123"), "123"); // too short to mask meaningfully
  });
});

describe("messages and helpers", () => {
  it("explains rate limits with a wait time, and falls back to the server's message", () => {
    assert.match(errorMessage(429, {}, 1800), /30 menit/);
    assert.match(errorMessage(503, {}, 0), /sibuk/);
    assert.match(errorMessage(0), /terhubung/);
    assert.equal(errorMessage(415, { error: "Unsupported file" }), "Unsupported file");
  });

  it("buckets confidence and durations", () => {
    assert.deepEqual([90, 80, 79, 60, 59].map(confidenceLevel), ["good", "good", "ok", "ok", "low"]);
    assert.equal(formatDuration(45), "45 detik");
    assert.equal(formatDuration(1800), "30 menit");
    assert.equal(formatDuration(7200), "2 jam");
  });

  it("puts the page's own origin into the code samples", () => {
    const snippets = buildSnippets("https://ocr.example.com");
    for (const code of Object.values(snippets)) assert.match(code, /https:\/\/ocr\.example\.com/);
  });
});
