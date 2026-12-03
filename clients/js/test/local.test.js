import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { OcrClient } from "../src/index.js";

// Local mode runs the real OCR engine: no server, no network, no fetch.
const receipt = () =>
  sharp(
    Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="900" height="420"><rect width="100%" height="100%" fill="white"/>
<text x="40" y="90" font-size="48" font-family="Helvetica">TOKO MAJU JAYA</text>
<text x="40" y="170" font-size="40" font-family="Helvetica">Nasi Goreng   2 x 25000</text>
<text x="40" y="330" font-size="44" font-family="Helvetica">TOTAL   60000</text></svg>`),
  )
    .png()
    .toBuffer();

describe("JS OcrClient (local mode)", () => {
  const ocr = new OcrClient();
  after(() => ocr.close());

  it("is local when no baseUrl/apiKey is given, and never touches fetch", async () => {
    const client = new OcrClient({ fetch: () => assert.fail("local mode must not call fetch") });
    assert.equal(client.mode, "local");
    assert.deepEqual(await client.health(), { status: "ok", mode: "local" });
  });

  it("reads text from an image in the current process", async () => {
    const result = await ocr.scan(await receipt());
    assert.match(result.text, /TOKO MAJU JAYA/);
    assert.ok(result.confidence > 50);
  });

  it("applies the document parser", async () => {
    const result = await ocr.scan(await receipt(), { type: "struk" });
    assert.equal(result.type, "struk");
    assert.equal(result.fields.total, "60000");
    assert.match(result.fields.merchant, /TOKO MAJU JAYA/);
  });

  it("rejects an unknown document type", async () => {
    await assert.rejects(ocr.scan(await receipt(), { type: "nope" }), /Unsupported document type/);
  });

  it("scans in bulk", async () => {
    const image = await receipt();
    const results = await ocr.scanBulk([image, image]);
    assert.equal(results.length, 2);
    for (const r of results) assert.match(r.text, /TOKO MAJU JAYA/);
  });
});
