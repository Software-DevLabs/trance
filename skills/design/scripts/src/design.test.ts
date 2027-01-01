import { test } from "node:test";
import assert from "node:assert/strict";
import { PNG } from "pngjs";
import jpeg from "jpeg-js";
import { decodeImage, measureRaster, stripNulls } from "./measure.ts";

function fixturePng(): Buffer {
  const img = new PNG({ width: 400, height: 300 });
  const px = (x: number, y: number, r: number, g: number, b: number): void => {
    const i = (y * img.width + x) * 4;
    img.data[i] = r;
    img.data[i + 1] = g;
    img.data[i + 2] = b;
    img.data[i + 3] = 255;
  };
  for (let y = 0; y < 300; y += 1) {
    for (let x = 0; x < 400; x += 1) px(x, y, 13, 13, 13); // canvas #0d0d0d
  }
  for (let y = 40; y < 160; y += 1) {
    for (let x = 40; x < 240; x += 1) px(x, y, 20, 20, 20); // card #141414
  }
  for (let y = 190; y < 230; y += 1) {
    for (let x = 40; x < 200; x += 1) px(x, y, 250, 250, 250); // raised panel
  }
  return PNG.sync.write(img);
}

test("TS measure port finds the flat surfaces in a generated PNG", async () => {
  const raster = decodeImage(fixturePng());
  assert.equal(raster.width, 400);
  assert.equal(raster.height, 300);
  const result = await measureRaster(raster);
  assert.equal(result.canvas.width, 400);
  const card = result.elements.find(
    (el) => Math.abs(el.bounds.x - 40) <= 3 && Math.abs(el.bounds.y - 40) <= 3 && Math.abs(el.bounds.width - 200) <= 4,
  );
  assert.ok(card !== undefined, `expected a box at the card rect, got ${JSON.stringify(result.elements.map((e) => e.bounds))}`);
  assert.equal(card.style.background_color?.hex, "#141414");
  const hexes = result.elements.map((el) => el.style.background_color?.hex).filter(Boolean);
  assert.ok(hexes.includes("#fafafa"), `expected the raised panel fill, got ${hexes.join(",")}`);
});

test("measure output JSON contains no nulls anywhere", async () => {
  const result = await measureRaster(decodeImage(fixturePng()));
  const text = JSON.stringify(stripNulls(result), null, 2);
  assert.doesNotMatch(text, /:\s*null/);
  assert.doesNotMatch(text, /font_family|margin_px|interaction/);
});

test("JPEG decode path works (jpeg-js)", () => {
  const img = new PNG({ width: 8, height: 8 });
  img.data.fill(200);
  const encoded = jpeg.encode({ data: img.data, width: 8, height: 8 }, 90);
  const raster = decodeImage(encoded.data);
  assert.equal(raster.width, 8);
  assert.equal(raster.height, 8);
  assert.ok((raster.data[0] ?? 0) > 150);
});

test("stripNulls drops null/undefined leaves but keeps structure", () => {
  const input = { a: null, b: { c: undefined, d: 1 }, e: [{ f: null, g: "x" }] };
  assert.deepEqual(stripNulls(input), { b: { d: 1 }, e: [{ g: "x" }] });
});
