/**
 * TypeScript port of resources/measure.py (design-reconstruction analyzer v4).
 * Same pipeline and thresholds where the platform allows it:
 * quantized-color surfaces -> bordered rectangles -> text contours -> icons
 * -> hierarchy -> per-element style/typography/layout -> type classification.
 *
 * Documented deviations from the Python original (v1):
 * - Text boxes come from contour detection (Python prefers OCR boxes when
 *   pytesseract is installed). `--ocr` (tesseract.js) fills text samples
 *   per text box and feeds classification, but does not re-derive boxes.
 * - Bordered rectangles use row/column edge runs instead of HoughLinesP;
 *   the quadruple-matching + side-coverage confirmation logic is unchanged.
 * - No annotated text chips in the overlay (boxes only; labels need a font
 *   rasterizer). Element ids are in the JSON/stages output instead.
 * - OCR-only fields are omitted, not nulled: font_family, line_height,
 *   margin, interaction.state (see stripNulls — nulls never reach output).
 */
import { PNG } from "pngjs";
import jpeg from "jpeg-js";

export type Box = readonly [number, number, number, number]; // x, y, w, h

export interface Raster {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray; // RGBA, row-major
  readonly gray: Uint8Array;
}

export interface ColorPatch {
  readonly hex: string;
  readonly rgb: readonly [number, number, number];
}

export interface Padding {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export interface ChildrenLayout {
  readonly display: string;
  readonly confidence: number;
  readonly gap_px?: number;
  readonly align?: string;
}

export interface DesignElement {
  readonly id: string;
  readonly type: string;
  readonly type_confidence: number;
  readonly bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly parent_id?: string;
  readonly children_ids: readonly string[];
  readonly style: {
    background_color?: ColorPatch;
    background_color_confidence?: number;
    border_color?: ColorPatch;
    border_width_px?: number;
    border_color_confidence?: number;
    border_radius_px?: number;
    border_radius_confidence?: number;
    shadow_present?: boolean;
    shadow_confidence?: number;
  };
  readonly typography?: {
    text_sample?: string;
    font_size_px: number;
    font_size_confidence: number;
    font_weight?: string;
    font_weight_confidence?: number;
    line_height_px?: number;
    text_color?: ColorPatch;
    text_align?: string;
  };
  readonly layout?: { padding_px?: Padding; padding_confidence?: number };
  readonly children_layout?: ChildrenLayout;
}

export interface DesignResult {
  readonly canvas: { readonly width: number; readonly height: number };
  readonly root_layout?: ChildrenLayout;
  readonly element_count: number;
  readonly elements: readonly DesignElement[];
}

// --------------------------------------------------------------------- io

export function decodeImage(buffer: Buffer): Raster {
  const isPng = buffer.length >= 4 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  const isJpeg = buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xd8;
  let width = 0;
  let height = 0;
  let data: Uint8ClampedArray;
  if (isJpeg) {
    const img = jpeg.decode(buffer, { useTArray: true, formatAsRGBA: true });
    width = img.width;
    height = img.height;
    data = img.data;
  } else if (isPng) {
    const img = PNG.sync.read(buffer);
    width = img.width;
    height = img.height;
    data = img.data;
  } else {
    throw new Error("unsupported image: expected PNG or JPEG bytes");
  }
  const gray = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i += 1) {
    const r = data[i * 4] ?? 0;
    const g = data[i * 4 + 1] ?? 0;
    const b = data[i * 4 + 2] ?? 0;
    gray[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
  }
  return { width, height, data, gray };
}

export function encodePng(raster: Raster): Buffer {
  const img = new PNG({ width: raster.width, height: raster.height });
  img.data.set(raster.data);
  return PNG.sync.write(img);
}

export function cropRaster(raster: Raster, box: Box, invert = false): Raster {
  const [x, y, w, h] = box;
  const cw = Math.max(0, Math.min(w, raster.width - x));
  const ch = Math.max(0, Math.min(h, raster.height - y));
  const data = new Uint8ClampedArray(cw * ch * 4);
  const gray = new Uint8Array(cw * ch);
  for (let row = 0; row < ch; row += 1) {
    for (let col = 0; col < cw; col += 1) {
      const si = ((y + row) * raster.width + (x + col)) * 4;
      const di = (row * cw + col) * 4;
      for (let c = 0; c < 3; c += 1) {
        const v = raster.data[si + c] ?? 0;
        data[di + c] = invert ? 255 - v : v;
      }
      data[di + 3] = 255;
      gray[row * cw + col] = raster.gray[(y + row) * raster.width + (x + col)] ?? 0;
    }
  }
  return { width: cw, height: ch, data, gray };
}

/** Recursively drop null/undefined object values (arrays keep positions). Empty objects are dropped by their parent's caller only via this same pass. */
export function stripNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => stripNulls(item));
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (item === null || item === undefined) continue;
      out[key] = stripNulls(item);
    }
    return out;
  }
  return value;
}

// ---------------------------------------------------------------- geometry

export function iou(a: Box, b: Box): number {
  const ix1 = Math.max(a[0], b[0]);
  const iy1 = Math.max(a[1], b[1]);
  const ix2 = Math.min(a[0] + a[2], b[0] + b[2]);
  const iy2 = Math.min(a[1] + a[3], b[1] + b[3]);
  const inter = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1);
  const union = a[2] * a[3] + b[2] * b[3] - inter;
  return union > 0 ? inter / union : 0;
}

export function containsRatio(outer: Box, inner: Box): number {
  const ix1 = Math.max(outer[0], inner[0]);
  const iy1 = Math.max(outer[1], inner[1]);
  const ix2 = Math.min(outer[0] + outer[2], inner[0] + inner[2]);
  const iy2 = Math.min(outer[1] + outer[3], inner[1] + inner[3]);
  const inter = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1);
  const innerArea = inner[2] * inner[3];
  return innerArea > 0 ? inter / innerArea : 0;
}

export function dedupeSameKind(boxes: readonly Box[], iouThresh = 0.75, containThresh = 0.9, areaRatioThresh = 0.85): Box[] {
  const sorted = [...boxes].sort((a, b) => b[2] * b[3] - a[2] * a[3]);
  const kept: Box[] = [];
  for (const box of sorted) {
    const area = box[2] * box[3];
    let drop = false;
    for (const keptBox of kept) {
      const keptArea = keptBox[2] * keptBox[3];
      if (iou(box, keptBox) > iouThresh) {
        drop = true;
        break;
      }
      if (containsRatio(keptBox, box) > containThresh && area / keptArea > areaRatioThresh) {
        drop = true;
        break;
      }
    }
    if (!drop) kept.push(box);
  }
  return kept;
}

export function globalDedupe(surfaces: readonly Box[], texts: readonly Box[]): { surfaces: Box[]; texts: Box[] } {
  const tagged: Array<{ kind: "surface" | "text"; box: Box }> = [
    ...surfaces.map((box) => ({ kind: "surface" as const, box })),
    ...texts.map((box) => ({ kind: "text" as const, box })),
  ].sort((a, b) => {
    const ka = a.kind === "surface" ? 0 : 1;
    const kb = b.kind === "surface" ? 0 : 1;
    return ka !== kb ? ka - kb : b.box[2] * b.box[3] - a.box[2] * a.box[3];
  });
  const kept: Array<{ kind: "surface" | "text"; box: Box }> = [];
  for (const item of tagged) {
    const area = item.box[2] * item.box[3];
    let conflict = false;
    for (const other of kept) {
      const otherArea = other.box[2] * other.box[3];
      const areaRatio = otherArea > 0 ? area / otherArea : 0;
      if (iou(item.box, other.box) > 0.45 && areaRatio > 0.7) {
        conflict = true;
        break;
      }
      if (containsRatio(other.box, item.box) > 0.85 && areaRatio > 0.7) {
        conflict = true;
        break;
      }
    }
    if (!conflict) kept.push(item);
  }
  return {
    surfaces: kept.filter((k) => k.kind === "surface").map((k) => k.box),
    texts: kept.filter((k) => k.kind === "text").map((k) => k.box),
  };
}

// --------------------------------------------------------------- morphology

function slidingAnyRows(mask: Uint8Array, w: number, h: number, radius: number, mode: "any" | "all"): Uint8Array {
  const out = new Uint8Array(w * h);
  const prefix = new Int32Array(w + 1);
  for (let y = 0; y < h; y += 1) {
    const row = y * w;
    prefix[0] = 0;
    for (let x = 0; x < w; x += 1) prefix[x + 1] = (prefix[x] ?? 0) + (mask[row + x] ?? 0);
    for (let x = 0; x < w; x += 1) {
      const lo = Math.max(0, x - radius);
      const hi = Math.min(w, x + radius + 1);
      const sum = (prefix[hi] ?? 0) - (prefix[lo] ?? 0);
      out[row + x] = mode === "any" ? (sum > 0 ? 1 : 0) : sum === hi - lo ? 1 : 0;
    }
  }
  return out;
}

function slidingAnyCols(mask: Uint8Array, w: number, h: number, radius: number, mode: "any" | "all"): Uint8Array {
  const out = new Uint8Array(w * h);
  const counts = new Int32Array(h);
  for (let x = 0; x < w; x += 1) {
    counts.fill(0);
    for (let y = 0; y < h; y += 1) counts[y] = mask[y * w + x] ?? 0;
    for (let y = 0; y < h; y += 1) {
      const lo = Math.max(0, y - radius);
      const hi = Math.min(h, y + radius + 1);
      let sum = 0;
      for (let k = lo; k < hi; k += 1) sum += counts[k] ?? 0;
      out[y * w + x] = mode === "any" ? (sum > 0 ? 1 : 0) : sum === hi - lo ? 1 : 0;
    }
  }
  return out;
}

function dilateRect(mask: Uint8Array, w: number, h: number, rx: number, ry: number): Uint8Array {
  let m = rx > 0 ? slidingAnyRows(mask, w, h, rx, "any") : mask;
  if (ry > 0) m = slidingAnyCols(m, w, h, ry, "any");
  return m;
}

function erodeRect(mask: Uint8Array, w: number, h: number, rx: number, ry: number): Uint8Array {
  let m = rx > 0 ? slidingAnyRows(mask, w, h, rx, "all") : mask;
  if (ry > 0) m = slidingAnyCols(m, w, h, ry, "all");
  return m;
}

const openRect = (m: Uint8Array, w: number, h: number, rx: number, ry: number): Uint8Array =>
  dilateRect(erodeRect(m, w, h, rx, ry), w, h, rx, ry);
const closeRect = (m: Uint8Array, w: number, h: number, rx: number, ry: number): Uint8Array =>
  erodeRect(dilateRect(m, w, h, rx, ry), w, h, rx, ry);

interface Component {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly area: number;
}

function connectedComponents(mask: Uint8Array, w: number, h: number, eight = false): Component[] {
  const visited = new Uint8Array(w * h);
  const out: Component[] = [];
  const stack: number[] = [];
  const dirs4: ReadonlyArray<readonly [number, number]> = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  const dirs8: ReadonlyArray<readonly [number, number]> = [...dirs4, [1, 1], [1, -1], [-1, 1], [-1, -1]];
  const dirs = eight ? dirs8 : dirs4;
  for (let start = 0; start < w * h; start += 1) {
    if (mask[start] === 0 || visited[start] === 1) continue;
    let minX = w;
    let minY = h;
    let maxX = -1;
    let maxY = -1;
    let area = 0;
    stack.length = 0;
    stack.push(start);
    visited[start] = 1;
    while (stack.length > 0) {
      const idx = stack.pop() as number;
      const x = idx % w;
      const y = Math.floor(idx / w);
      area += 1;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      for (const [dx, dy] of dirs) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const nidx = ny * w + nx;
        if (mask[nidx] === 1 && visited[nidx] === 0) {
          visited[nidx] = 1;
          stack.push(nidx);
        }
      }
    }
    out.push({ x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1, area });
  }
  return out;
}

// ------------------------------------------------------------------- canny

export function cannyEdges(gray: Uint8Array, w: number, h: number, low: number, high: number): Uint8Array {
  const mag = new Float32Array(w * h);
  const sector = new Uint8Array(w * h);
  const at = (x: number, y: number): number => gray[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))] ?? 0;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const gx =
        at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - (at(x - 1, y - 1) + 2 * at(x - 1, y) + at(x - 1, y + 1));
      const gy =
        at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - (at(x - 1, y - 1) + 2 * at(x, y - 1) + at(x + 1, y - 1));
      const idx = y * w + x;
      mag[idx] = Math.hypot(gx, gy);
      let angle = (Math.atan2(gy, gx) * 180) / Math.PI;
      if (angle < 0) angle += 180;
      sector[idx] = angle < 22.5 || angle >= 157.5 ? 0 : angle < 67.5 ? 1 : angle < 112.5 ? 2 : 3;
    }
  }
  const strong = new Uint8Array(w * h);
  const weak = new Uint8Array(w * h);
  const nms = new Float32Array(w * h);
  const neighborOffsets: ReadonlyArray<readonly [[number, number], [number, number]]> = [
    [[1, 0], [-1, 0]],
    [[1, 1], [-1, -1]],
    [[0, 1], [0, -1]],
    [[1, -1], [-1, 1]],
  ];
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const idx = y * w + x;
      const m = mag[idx] ?? 0;
      const offsets = neighborOffsets[sector[idx] ?? 0] ?? neighborOffsets[0]!;
      const [dx1, dy1] = offsets[0]!;
      const [dx2, dy2] = offsets[1]!;
      const n1 = x + dx1 >= 0 && y + dy1 >= 0 && x + dx1 < w && y + dy1 < h ? (mag[(y + dy1) * w + (x + dx1)] ?? 0) : 0;
      const n2 = x + dx2 >= 0 && y + dy2 >= 0 && x + dx2 < w && y + dy2 < h ? (mag[(y + dy2) * w + (x + dx2)] ?? 0) : 0;
      if (m >= n1 && m >= n2) nms[idx] = m;
    }
  }
  for (let i = 0; i < w * h; i += 1) {
    const m = nms[i] ?? 0;
    if (m >= high) strong[i] = 1;
    else if (m >= low) weak[i] = 1;
  }
  const out = new Uint8Array(w * h);
  const stack: number[] = [];
  for (let i = 0; i < w * h; i += 1) {
    if (strong[i] === 1) {
      out[i] = 255;
      stack.push(i);
    }
  }
  while (stack.length > 0) {
    const idx = stack.pop() as number;
    const x = idx % w;
    const y = Math.floor(idx / w);
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const nidx = ny * w + nx;
        if (weak[nidx] === 1 && out[nidx] === 0) {
          out[nidx] = 255;
          stack.push(nidx);
        }
      }
    }
  }
  return out;
}

function edgeDensity(edges: Uint8Array, w: number, box: Box): number {
  const [x, y, bw, bh] = box;
  let count = 0;
  let total = 0;
  for (let yy = y; yy < y + bh; yy += 1) {
    for (let xx = x; xx < x + bw; xx += 1) {
      if (xx < 0 || yy < 0 || xx >= w) continue;
      total += 1;
      if ((edges[yy * w + xx] ?? 0) !== 0) count += 1;
    }
  }
  return total === 0 ? 0 : count / total;
}

// ---------------------------------------------------------------- surfaces

function requiredFillRatio(areaFrac: number): number {
  if (areaFrac >= 0.03) return 0.45;
  if (areaFrac <= 0.004) return 0.78;
  const t = (areaFrac - 0.004) / (0.03 - 0.004);
  return 0.78 + t * (0.45 - 0.78);
}

function surfaceBoxes(raster: Raster, canvasArea: number): Box[] {
  const { width: w, height: h, data } = raster;
  const step = 18;
  const keys = new Int32Array(w * h);
  const counts = new Map<number, number>();
  for (let i = 0; i < w * h; i += 1) {
    const qr = Math.floor((data[i * 4] ?? 0) / step) * step;
    const qg = Math.floor((data[i * 4 + 1] ?? 0) / step) * step;
    const qb = Math.floor((data[i * 4 + 2] ?? 0) / step) * step;
    const key = (qr << 16) | (qg << 8) | qb;
    keys[i] = key;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const minCount = canvasArea * 0.0022;
  const candidates = [...counts.entries()]
    .filter(([, count]) => count > minCount)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 96)
    .map(([key]) => key);
  const boxes: Box[] = [];
  for (const key of candidates) {
    let mask: Uint8Array = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i += 1) mask[i] = keys[i] === key ? 1 : 0;
    mask = openRect(mask, w, h, 1, 1);
    mask = closeRect(mask, w, h, 1, 1);
    for (const comp of connectedComponents(mask, w, h, false)) {
      if (comp.area < minCount) continue;
      if (comp.w < 24 || comp.h < 24) continue;
      const fillRatio = comp.area / (comp.w * comp.h);
      if (fillRatio < requiredFillRatio(comp.area / canvasArea)) continue;
      if (comp.w > 0.995 * w && comp.h > 0.995 * h) continue;
      boxes.push([comp.x, comp.y, comp.w, comp.h]);
    }
  }
  return dedupeSameKind(boxes, 0.8, 0.95, 0.85);
}

// -------------------------------------------------------------- text boxes

function textBoxesContours(raster: Raster, canvasArea: number): Box[] {
  const { width: w, height: h, gray } = raster;
  const edges = cannyEdges(gray, w, h, 30, 100);
  let lineMask = dilateRect(edges, w, h, 13, 1);
  lineMask = closeRect(lineMask, w, h, 13, 1);
  const paraMask = closeRect(lineMask, w, h, 0, 4);
  const boxes: Box[] = [];
  for (const comp of connectedComponents(paraMask, w, h, true)) {
    const area = comp.w * comp.h;
    if (area < 220 || area > canvasArea * 0.3) continue;
    if (comp.w < 10 || comp.h < 9) continue;
    const box: Box = [comp.x, comp.y, comp.w, comp.h];
    if (edgeDensity(edges, w, box) < 0.045) continue;
    boxes.push(box);
  }
  return dedupeSameKind(boxes, 0.7, 0.9, 0.8);
}

// ----------------------------------------------------------- bordered boxes

interface Segment {
  readonly pos: number;
  readonly a: number;
  readonly b: number;
}

function edgeRuns(edges: Uint8Array, w: number, h: number): { horiz: Segment[]; vert: Segment[] } {
  const horiz: Segment[] = [];
  const vert: Segment[] = [];
  for (let y = 0; y < h; y += 1) {
    let start = -1;
    let gap = 0;
    for (let x = 0; x <= w; x += 1) {
      const on = x < w && (edges[y * w + x] ?? 0) !== 0;
      if (on) {
        if (start < 0) start = x;
        gap = 0;
      } else if (start >= 0) {
        gap += 1;
        if (gap > 4 || x === w) {
          const end = x - gap;
          if (end - start + 1 >= 18) horiz.push({ pos: y, a: start, b: end });
          start = -1;
          gap = 0;
        }
      }
    }
  }
  for (let x = 0; x < w; x += 1) {
    let start = -1;
    let gap = 0;
    for (let y = 0; y <= h; y += 1) {
      const on = y < h && (edges[y * w + x] ?? 0) !== 0;
      if (on) {
        if (start < 0) start = y;
        gap = 0;
      } else if (start >= 0) {
        gap += 1;
        if (gap > 4 || y === h) {
          const end = y - gap;
          if (end - start + 1 >= 18) vert.push({ pos: x, a: start, b: end });
          start = -1;
          gap = 0;
        }
      }
    }
  }
  return { horiz, vert };
}

function merge1d(items: readonly Segment[], posTol = 3): Segment[] {
  const sorted = [...items].sort((a, b) => Math.round(a.pos / posTol) - Math.round(b.pos / posTol) || a.a - b.a);
  const merged: Array<{ pos: number; a: number; b: number }> = [];
  for (const item of sorted) {
    let placed = false;
    for (const m of merged) {
      if (Math.abs(item.pos - m.pos) <= posTol && item.a <= m.b + 6 && item.b >= m.a - 6) {
        m.pos = (m.pos + item.pos) / 2;
        m.a = Math.min(m.a, item.a);
        m.b = Math.max(m.b, item.b);
        placed = true;
        break;
      }
    }
    if (!placed) merged.push({ pos: item.pos, a: item.a, b: item.b });
  }
  return merged;
}

function borderedBoxes(raster: Raster, canvasArea: number): Box[] {
  void canvasArea;
  const { width: w, height: h, gray } = raster;
  const edges = cannyEdges(gray, w, h, 25, 90);
  const runs = edgeRuns(edges, w, h);
  const horiz = merge1d(runs.horiz);
  const vert = merge1d(runs.vert);
  const minW = 32;
  const minH = 20;
  const maxH = h * 0.55;

  const sideCoverage = (pos: number, a: number, b: number, axis: "h" | "v", tol = 2): number => {
    let best = 0;
    for (let off = -tol; off <= tol; off += 1) {
      let count = 0;
      let total = 0;
      if (axis === "h") {
        const yy = Math.round(pos) + off;
        if (yy < 0 || yy >= h) continue;
        for (let x = Math.max(0, Math.round(a)); x < Math.min(w, Math.round(b)); x += 1) {
          total += 1;
          if ((edges[yy * w + x] ?? 0) !== 0) count += 1;
        }
      } else {
        const xx = Math.round(pos) + off;
        if (xx < 0 || xx >= w) continue;
        for (let y = Math.max(0, Math.round(a)); y < Math.min(h, Math.round(b)); y += 1) {
          total += 1;
          if ((edges[y * w + xx] ?? 0) !== 0) count += 1;
        }
      }
      best = Math.max(best, total === 0 ? 0 : count / total);
    }
    return best;
  };

  const boxes: Box[] = [];
  for (const top of horiz) {
    for (const bot of horiz) {
      const height = bot.pos - top.pos;
      if (height <= minH || height > maxH) continue;
      const span = Math.max(top.b - top.a, bot.b - bot.a);
      if (span < minW) continue;
      const overlap = Math.min(top.b, bot.b) - Math.max(top.a, bot.a);
      if (overlap < 0.75 * span) continue;
      const x0 = (top.a + bot.a) / 2;
      const x1 = (top.b + bot.b) / 2;
      const width = x1 - x0;
      if (width < minW) continue;
      const leftOk = vert.some((v) => Math.abs(v.pos - x0) <= 6 && v.a <= top.pos + 6 && v.b >= bot.pos - 6);
      const rightOk = vert.some((v) => Math.abs(v.pos - x1) <= 6 && v.a <= top.pos + 6 && v.b >= bot.pos - 6);
      const covTop = sideCoverage(top.pos, x0, x1, "h");
      const covBot = sideCoverage(bot.pos, x0, x1, "h");
      if (leftOk && rightOk) {
        const covs = [covTop, covBot, sideCoverage(x0, top.pos, bot.pos, "v"), sideCoverage(x1, top.pos, bot.pos, "v")];
        if (Math.min(...covs) < 0.35 || covs.reduce((s, c) => s + c, 0) / 4 < 0.55) continue;
      } else {
        const overlapRatio = overlap / Math.max(1, span);
        if (overlapRatio < 0.92 || height > 70 || Math.min(covTop, covBot) < 0.5) continue;
        const reach = Math.max(10, Math.round(height * 0.7));
        const pillSide = (px: number, towardLeft: boolean): boolean => {
          const mid = Math.round((top.pos + bot.pos) / 2);
          const lo = Math.max(0, Math.round(px) - (towardLeft ? reach : 6));
          const hi = Math.min(w, Math.round(px) + (towardLeft ? 6 : reach) + 1);
          for (let dy = -6; dy <= 6; dy += 1) {
            const yy = mid + dy;
            if (yy < 0 || yy >= h) continue;
            for (let x = lo; x < hi; x += 1) {
              if ((edges[yy * w + x] ?? 0) !== 0) return true;
            }
          }
          return false;
        };
        if (!pillSide(x0, true) && !pillSide(x1, false)) continue;
      }
      boxes.push([Math.round(x0), Math.round(top.pos), Math.round(width), Math.round(height)]);
    }
  }
  return dedupeSameKind(boxes, 0.6, 0.85, 0.75);
}

// -------------------------------------------------------------------- icons

function iconBoxes(raster: Raster, edges: Uint8Array, claimed: readonly Box[]): Box[] {
  const { width: w, height: h } = raster;
  const mask = dilateRect(edges, w, h, 1, 1);
  const overlapsClaimed = (box: Box): boolean =>
    claimed.some((c) => iou(box, c) > 0.2 || containsRatio(c, box) > 0.6);
  const out: Box[] = [];
  for (const comp of connectedComponents(mask, w, h, true)) {
    if (comp.w < 10 || comp.h < 10 || comp.w > 56 || comp.h > 56) continue;
    const aspect = comp.w / comp.h;
    if (aspect < 0.45 || aspect > 2.2) continue;
    const box: Box = [comp.x, comp.y, comp.w, comp.h];
    if (edgeDensity(edges, w, box) < 0.12) continue;
    if (overlapsClaimed(box)) continue;
    out.push(box);
  }
  return dedupeSameKind(out, 0.6, 0.85, 0.8);
}

// -------------------------------------------------------------- color/style

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function mean(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((s, v) => s + v, 0) / values.length;
}

function std(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const m = mean(values);
  return Math.sqrt(mean(values.map((v) => (v - m) * (v - m))));
}

function regionStats(raster: Raster, x0: number, y0: number, x1: number, y1: number): { med: [number, number, number]; std: number } | null {
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  const cx0 = Math.max(0, x0);
  const cy0 = Math.max(0, y0);
  const cx1 = Math.min(raster.width, x1);
  const cy1 = Math.min(raster.height, y1);
  for (let y = cy0; y < cy1; y += 1) {
    for (let x = cx0; x < cx1; x += 1) {
      const i = (y * raster.width + x) * 4;
      rs.push(raster.data[i] ?? 0);
      gs.push(raster.data[i + 1] ?? 0);
      bs.push(raster.data[i + 2] ?? 0);
    }
  }
  if (rs.length === 0) return null;
  return {
    med: [median(rs), median(gs), median(bs)],
    std: (std(rs) + std(gs) + std(bs)) / 3,
  };
}

function toHex(rgb: readonly [number, number, number]): string {
  const part = (v: number): string => Math.round(v).toString(16).padStart(2, "0");
  return `#${part(rgb[0])}${part(rgb[1])}${part(rgb[2])}`;
}

function colorPatch(rgb: readonly [number, number, number], confidence: number): { patch: ColorPatch; conf: number } {
  const rounded: [number, number, number] = [Math.round(rgb[0]), Math.round(rgb[1]), Math.round(rgb[2])];
  return { patch: { hex: toHex(rounded), rgb: rounded }, conf: Math.round(confidence * 100) / 100 };
}

function sampleFillColor(raster: Raster, box: Box): { patch: ColorPatch | null; conf: number } {
  const [x, y, w, h] = box;
  const ix = Math.max(1, Math.floor(w * 0.22));
  const iy = Math.max(1, Math.floor(h * 0.22));
  const stats = regionStats(raster, x + ix, y + iy, x + w - ix, y + h - iy);
  if (stats === null) return { patch: null, conf: 0 };
  const confidence = Math.max(0.15, Math.min(0.95, 1 - stats.std / 60));
  return colorPatch(stats.med, confidence);
}

function detectBorder(raster: Raster, box: Box, fill: ColorPatch | null): { color: ColorPatch | null; width: number | null; conf: number } {
  const [x, y, w, h] = box;
  const ring = 3;
  if (w <= 2 * ring + 2 || h <= 2 * ring + 2 || fill === null) return { color: null, width: null, conf: 0 };
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  const pushRegion = (x0: number, y0: number, x1: number, y1: number): void => {
    for (let yy = Math.max(0, y0); yy < Math.min(raster.height, y1); yy += 1) {
      for (let xx = Math.max(0, x0); xx < Math.min(raster.width, x1); xx += 1) {
        const i = (yy * raster.width + xx) * 4;
        rs.push(raster.data[i] ?? 0);
        gs.push(raster.data[i + 1] ?? 0);
        bs.push(raster.data[i + 2] ?? 0);
      }
    }
  };
  pushRegion(x, y, x + w, y + ring);
  pushRegion(x, y + h - ring, x + w, y + h);
  pushRegion(x, y, x + ring, y + h);
  pushRegion(x + w - ring, y, x + w, y + h);
  if (rs.length === 0) return { color: null, width: null, conf: 0 };
  const ringMed: [number, number, number] = [median(rs), median(gs), median(bs)];
  const diff = Math.hypot(ringMed[0] - fill.rgb[0], ringMed[1] - fill.rgb[1], ringMed[2] - fill.rgb[2]);
  if (diff < 18) return { color: null, width: null, conf: 0 };
  const ringStd = (std(rs) + std(gs) + std(bs)) / 3;
  const confidence = Math.max(0.2, Math.min(0.85, (diff - 18) / 60)) * Math.max(0.4, 1 - ringStd / 80);
  const { patch } = colorPatch(ringMed, confidence);
  let widthPx: number | null = null;
  for (let depth = 1; depth <= 6; depth += 1) {
    if (y + depth >= y + h || x + depth >= x + w) break;
    const i = ((y + depth) * raster.width + x) * 4;
    const probe: [number, number, number] = [raster.data[i] ?? 0, raster.data[i + 1] ?? 0, raster.data[i + 2] ?? 0];
    const d = Math.hypot(probe[0] - fill.rgb[0], probe[1] - fill.rgb[1], probe[2] - fill.rgb[2]);
    if (d < diff * 0.4) {
      widthPx = depth;
      break;
    }
  }
  return { color: patch, width: widthPx, conf: Math.round(confidence * 100) / 100 };
}

function detectCornerRadius(raster: Raster, box: Box, fill: ColorPatch | null): { radius: number | null; conf: number } {
  if (fill === null) return { radius: null, conf: 0 };
  const [x, y, w, h] = box;
  let maxR = 28;
  if (w < 2 * maxR || h < 2 * maxR) maxR = Math.max(2, Math.floor(Math.min(w, h) / 2) - 1);
  const tol = 32;
  const cornerAt = (cx: number, cy: number, dx: number, dy: number): number => {
    let r = 0;
    for (let k = 1; k <= maxR; k += 1) {
      const px = cx + dx * k;
      const py = cy + dy * k;
      if (px < 0 || py < 0 || px >= raster.width || py >= raster.height) break;
      const i = (py * raster.width + px) * 4;
      const d = Math.hypot(
        (raster.data[i] ?? 0) - fill.rgb[0],
        (raster.data[i + 1] ?? 0) - fill.rgb[1],
        (raster.data[i + 2] ?? 0) - fill.rgb[2],
      );
      if (d > tol) {
        r = k;
        break;
      }
    }
    return r;
  };
  const corners = [
    cornerAt(x, y, 1, 1),
    cornerAt(x + w - 1, y, -1, 1),
    cornerAt(x, y + h - 1, 1, -1),
    cornerAt(x + w - 1, y + h - 1, -1, -1),
  ];
  if (corners.every((c) => c === 0)) return { radius: 0, conf: 0.6 };
  const spread = Math.max(...corners) - Math.min(...corners);
  const med = median(corners);
  const confidence = Math.max(0.15, Math.min(0.8, 1 - spread / Math.max(1, med + 4)));
  return { radius: Math.round(med * 10) / 10, conf: Math.round(confidence * 100) / 100 };
}

function detectShadow(raster: Raster, box: Box): { present: boolean | null; conf: number } {
  const [x, y, w, h] = box;
  const band = 8;
  const bandMean = (x0: number, y0: number, x1: number, y1: number): number | null => {
    let sum = 0;
    let count = 0;
    for (let yy = Math.max(0, y0); yy < Math.min(raster.height, y1); yy += 1) {
      for (let xx = Math.max(0, x0); xx < Math.min(raster.width, x1); xx += 1) {
        sum += raster.gray[yy * raster.width + xx] ?? 0;
        count += 1;
      }
    }
    return count === 0 ? null : sum / count;
  };
  const bottom = bandMean(x, y + h, x + w, y + h + band);
  const top = bandMean(x, y - band, x + w, y);
  const right = bandMean(x + w, y, x + w + band, y + h);
  const left = bandMean(x - band, y, x, y + h);
  if (bottom === null || top === null || right === null || left === null) return { present: null, conf: 0 };
  const score = Math.max(top - bottom, left - right);
  if (score > 6) return { present: true, conf: Math.round(Math.max(0.2, Math.min(0.75, score / 30)) * 100) / 100 };
  if (score < -4) return { present: false, conf: Math.round(Math.max(0.2, Math.min(0.6, -score / 30)) * 100) / 100 };
  return { present: false, conf: 0.3 };
}

// -------------------------------------------------------------- typography

function otsuThreshold(values: readonly number[]): number {
  const hist = new Array<number>(256).fill(0);
  for (const v of values) hist[Math.min(255, Math.max(0, Math.round(v)))] = (hist[Math.min(255, Math.max(0, Math.round(v)))] ?? 0) + 1;
  const total = values.length;
  let sum = 0;
  for (let i = 0; i < 256; i += 1) sum += i * (hist[i] ?? 0);
  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let threshold = 128;
  for (let i = 0; i < 256; i += 1) {
    wB += hist[i] ?? 0;
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += i * (hist[i] ?? 0);
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > maxVar) {
      maxVar = between;
      threshold = i;
    }
  }
  return threshold;
}

function strokeWidthAndColor(raster: Raster, box: Box): { stroke: number | null; ink: [number, number, number] | null } {
  const [x, y, w, h] = box;
  const cropGray: number[] = [];
  for (let yy = y; yy < y + h; yy += 1) {
    for (let xx = x; xx < x + w; xx += 1) {
      cropGray.push(xx >= 0 && yy >= 0 && xx < raster.width && yy < raster.height ? (raster.gray[yy * raster.width + xx] ?? 0) : 255);
    }
  }
  if (cropGray.length === 0) return { stroke: null, ink: null };
  const thr = otsuThreshold(cropGray);
  let whiteCount = 0;
  for (const v of cropGray) if (v > thr) whiteCount += 1;
  const inkIsWhite = whiteCount > cropGray.length / 2;
  const ink = new Uint8Array(w * h);
  for (let i = 0; i < cropGray.length; i += 1) {
    const v = cropGray[i] ?? 0;
    ink[i] = inkIsWhite ? (v <= thr ? 1 : 0) : v > thr ? 1 : 0;
  }
  let inkCount = 0;
  for (const v of ink) inkCount += v;
  if (inkCount < 4) return { stroke: null, ink: null };
  // Two-pass chamfer distance transform (approx. L2, weights 1 / sqrt(2)).
  const dist = new Float32Array(w * h);
  const INF = 1e6;
  for (let i = 0; i < w * h; i += 1) dist[i] = ink[i] === 1 ? INF : 0;
  const SQRT2 = Math.SQRT2;
  for (let yy = 0; yy < h; yy += 1) {
    for (let xx = 0; xx < w; xx += 1) {
      const i = yy * w + xx;
      if (ink[i] === 0) continue;
      let best = dist[i] ?? INF;
      if (xx > 0) best = Math.min(best, (dist[i - 1] ?? INF) + 1);
      if (yy > 0) best = Math.min(best, (dist[i - w] ?? INF) + 1);
      if (xx > 0 && yy > 0) best = Math.min(best, (dist[i - w - 1] ?? INF) + SQRT2);
      if (xx < w - 1 && yy > 0) best = Math.min(best, (dist[i - w + 1] ?? INF) + SQRT2);
      dist[i] = best;
    }
  }
  for (let yy = h - 1; yy >= 0; yy -= 1) {
    for (let xx = w - 1; xx >= 0; xx -= 1) {
      const i = yy * w + xx;
      if (ink[i] === 0) continue;
      let best = dist[i] ?? INF;
      if (xx < w - 1) best = Math.min(best, (dist[i + 1] ?? INF) + 1);
      if (yy < h - 1) best = Math.min(best, (dist[i + w] ?? INF) + 1);
      if (xx < w - 1 && yy < h - 1) best = Math.min(best, (dist[i + w + 1] ?? INF) + SQRT2);
      if (xx > 0 && yy < h - 1) best = Math.min(best, (dist[i + w - 1] ?? INF) + SQRT2);
      dist[i] = best;
    }
  }
  const positive: number[] = [];
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  for (let yy = 0; yy < h; yy += 1) {
    for (let xx = 0; xx < w; xx += 1) {
      const i = yy * w + xx;
      if (ink[i] !== 1) continue;
      const d = dist[i] ?? 0;
      if (d > 0 && d < INF / 2) positive.push(d);
      const si = ((y + yy) * raster.width + (x + xx)) * 4;
      if (x + xx >= 0 && y + yy >= 0 && x + xx < raster.width && y + yy < raster.height) {
        rs.push(raster.data[si] ?? 0);
        gs.push(raster.data[si + 1] ?? 0);
        bs.push(raster.data[si + 2] ?? 0);
      }
    }
  }
  return {
    stroke: positive.length > 0 ? mean(positive) * 2 : null,
    ink: rs.length > 0 ? [median(rs), median(gs), median(bs)] : null,
  };
}

function textAlignRelative(box: Box, parent: Box | null): string | null {
  if (parent === null) return null;
  const tol = 8;
  const leftGap = box[0] - parent[0];
  const rightGap = parent[0] + parent[2] - (box[0] + box[2]);
  if (Math.abs(leftGap - rightGap) <= tol) return "center";
  if (leftGap <= tol) return "left";
  if (rightGap <= tol) return "right";
  return leftGap < rightGap ? "left" : null;
}

// ------------------------------------------------------- hierarchy / layout

export function buildHierarchy(boxes: readonly Box[]): number[] {
  const parent = new Array<number>(boxes.length).fill(-1);
  for (let i = 0; i < boxes.length; i += 1) {
    const bi = boxes[i]!;
    const areaI = bi[2] * bi[3];
    let bestJ = -1;
    let bestArea: number | null = null;
    for (let j = 0; j < boxes.length; j += 1) {
      if (i === j) continue;
      const bj = boxes[j]!;
      const areaJ = bj[2] * bj[3];
      if (areaJ <= areaI * 1.05) continue;
      if (containsRatio(bj, bi) >= 0.92 && (bestArea === null || areaJ < bestArea)) {
        bestArea = areaJ;
        bestJ = j;
      }
    }
    parent[i] = bestJ;
  }
  return parent;
}

export function childrenLayout(childBoxes: readonly Box[], tol = 6): ChildrenLayout | null {
  if (childBoxes.length < 2) return null;
  const centersY = childBoxes.map((b) => b[1] + b[3] / 2);
  const centersX = childBoxes.map((b) => b[0] + b[2] / 2);
  const rowAligned = Math.max(...centersY) - Math.min(...centersY) <= tol * 2;
  const colAligned = Math.max(...centersX) - Math.min(...centersX) <= tol * 2;
  const uniformGap = (gaps: readonly number[]): number | undefined => {
    if (gaps.length === 0) return undefined;
    const dev = std(gaps);
    const scale = Math.max(4, 0.25 * (mean(gaps.map((g) => Math.abs(g))) + 1e-6));
    return dev < scale && Math.min(...gaps) >= -2 ? Math.round(median(gaps) * 10) / 10 : undefined;
  };
  if (rowAligned && !colAligned) {
    const ordered = [...childBoxes].sort((a, b) => a[0] - b[0]);
    const gaps = ordered.slice(1).map((b, i) => b[0] - ((ordered[i] as Box)[0] + (ordered[i] as Box)[2]));
    const gap = uniformGap(gaps);
    return { display: "flex-row", confidence: 0.65, ...(gap !== undefined ? { gap_px: gap } : {}), align: "center" };
  }
  if (colAligned && !rowAligned) {
    const ordered = [...childBoxes].sort((a, b) => a[1] - b[1]);
    const gaps = ordered.slice(1).map((b, i) => b[1] - ((ordered[i] as Box)[1] + (ordered[i] as Box)[3]));
    const gap = uniformGap(gaps);
    return { display: "flex-column", confidence: 0.6, ...(gap !== undefined ? { gap_px: gap } : {}), align: "center" };
  }
  const uniqX = new Set(childBoxes.map((b) => Math.round(b[0] / 8) * 8));
  const uniqY = new Set(childBoxes.map((b) => Math.round(b[1] / 8) * 8));
  if (uniqX.size >= 2 && uniqY.size >= 2 && uniqX.size * uniqY.size >= childBoxes.length) {
    return { display: "grid", confidence: 0.35 };
  }
  return { display: "stack", confidence: 0.3 };
}

function paddingFor(parentBox: Box, childBoxes: readonly Box[]): { pad: Padding | null; conf: number } {
  if (childBoxes.length === 0) return { pad: null, conf: 0 };
  const [px, py, pw, ph] = parentBox;
  const x0 = Math.min(...childBoxes.map((b) => b[0]));
  const y0 = Math.min(...childBoxes.map((b) => b[1]));
  const x1 = Math.max(...childBoxes.map((b) => b[0] + b[2]));
  const y1 = Math.max(...childBoxes.map((b) => b[1] + b[3]));
  const pad: Padding = {
    top: Math.round((y0 - py) * 10) / 10,
    right: Math.round((px + pw - x1) * 10) / 10,
    bottom: Math.round((py + ph - y1) * 10) / 10,
    left: Math.round((x0 - px) * 10) / 10,
  };
  if (Object.values(pad).some((v) => v < 0)) return { pad: null, conf: 0 };
  return { pad, conf: 0.55 };
}

function classifyType(args: {
  box: Box;
  canvasArea: number;
  childBoxes: readonly Box[];
  fillConf: number;
  hasBorder: boolean;
  radiusVal: number | null;
  ocrText: string | null;
  isIcon: boolean;
  combinedChildText: string | null;
}): { type: string; conf: number } {
  const [x, , w, h] = args.box;
  const areaFrac = (w * h) / args.canvasArea;
  const hasChildren = args.childBoxes.length > 0;
  if (args.isIcon) return { type: "icon", conf: 0.4 };
  if (args.ocrText !== null) {
    const wordCount = args.ocrText.trim().split(/\s+/).filter(Boolean).length;
    const filledPill = args.fillConf > 0.5 && areaFrac < 0.08;
    if (h >= 40 && h <= 72 && wordCount <= 4 && (args.hasBorder || filledPill)) return { type: "button", conf: 0.45 };
    return { type: "text", conf: wordCount <= 14 ? 0.55 : 0.4 };
  }
  if (areaFrac > 0.2) return { type: "section", conf: 0.5 };
  if (args.combinedChildText !== null && hasChildren) {
    const cx0 = Math.min(...args.childBoxes.map((b) => b[0]));
    const cx1 = Math.max(...args.childBoxes.map((b) => b[0] + b[2]));
    const leftPad = cx0 - x;
    const rightPad = x + w - cx1;
    const centered = Math.abs(leftPad - rightPad) <= Math.max(10, 0.15 * w);
    const wide = w / Math.max(1, h) > 4.5;
    const wordCount = args.combinedChildText.split(/\s+/).filter(Boolean).length;
    if (h <= 76 && wordCount <= 6 && centered) return { type: "button", conf: 0.45 };
    if (h <= 64 && wide && !centered) return { type: "input", conf: 0.4 };
    if (h <= 76 && wordCount <= 8) return { type: "button", conf: 0.35 };
  }
  if (h >= 30 && h <= 60 && (args.radiusVal ?? 0) > 2 && !hasChildren) return { type: "button", conf: 0.35 };
  if (h >= 28 && h <= 56 && args.hasBorder && !hasChildren) return { type: "input", conf: 0.35 };
  if (hasChildren) return { type: "card", conf: 0.4 };
  return { type: "surface", conf: 0.3 };
}

// --------------------------------------------------------------------- OCR

async function ocrCropText(raster: Raster, box: Box): Promise<string | null> {
  let tesseract: typeof import("tesseract.js");
  try {
    tesseract = await import("tesseract.js");
  } catch {
    return null;
  }
  const readOne = async (crop: Raster): Promise<string> => {
    const png = encodePng(crop);
    try {
      if (typeof tesseract.createWorker === "function") {
        const worker = await tesseract.createWorker("eng");
        try {
          const result = await worker.recognize(png);
          return result.data.text.trim();
        } finally {
          await worker.terminate();
        }
      }
      const result = await tesseract.recognize(png, "eng");
      return result.data.text.trim();
    } catch {
      return "";
    }
  };
  const clean = cropRaster(raster, box, false);
  const inverted = cropRaster(raster, box, true);
  const [a, b] = await Promise.all([readOne(clean), readOne(inverted)]);
  const score = (s: string): number => [...s].filter((c) => /[A-Za-z0-9]/.test(c)).length;
  const best = score(a) >= score(b) ? a : b;
  return best !== "" ? best : null;
}

// --------------------------------------------------------------------- main

export interface MeasureOptions {
  readonly ocr?: boolean;
}

export async function measureRaster(raster: Raster, options: MeasureOptions = {}): Promise<DesignResult> {
  const { width: w, height: h, gray } = raster;
  const canvasArea = w * h;
  const surfacesColor = surfaceBoxes(raster, canvasArea);
  const surfacesOutline = borderedBoxes(raster, canvasArea);
  const surfacesMerged = dedupeSameKind([...surfacesColor, ...surfacesOutline], 0.55, 0.85, 0.75);
  const texts0 = textBoxesContours(raster, canvasArea);
  const deduped = globalDedupe(surfacesMerged, texts0);
  const edges = cannyEdges(gray, w, h, 30, 100);
  const icons = iconBoxes(raster, edges, [...deduped.surfaces, ...deduped.texts]);

  const ocrTextByBox = new Map<string, string>();
  if (options.ocr === true) {
    for (const box of deduped.texts) {
      const txt = await ocrCropText(raster, box);
      if (txt !== null) ocrTextByBox.set(box.join(","), txt);
    }
  }

  const allBoxes: Box[] = [...deduped.surfaces, ...deduped.texts, ...icons];
  const kindOf = new Map<string, "surface" | "text" | "icon">();
  for (const b of deduped.surfaces) kindOf.set(b.join(","), "surface");
  for (const b of deduped.texts) kindOf.set(b.join(","), "text");
  for (const b of icons) kindOf.set(b.join(","), "icon");

  const parentIdx = buildHierarchy(allBoxes);
  const childrenOf = new Map<number, number[]>();
  parentIdx.forEach((p, i) => {
    if (p >= 0) {
      const list = childrenOf.get(p) ?? [];
      list.push(i);
      childrenOf.set(p, list);
    }
  });
  const ids = allBoxes.map((_, i) => `el_${String(i + 1).padStart(4, "0")}`);

  const elements: DesignElement[] = allBoxes.map((box, i) => {
    const [bx, by, bw, bh] = box;
    const kind = kindOf.get(box.join(",")) ?? "surface";
    const fill = kind !== "text" ? sampleFillColor(raster, box) : { patch: null as ColorPatch | null, conf: 0 };
    const border = fill.patch !== null ? detectBorder(raster, box, fill.patch) : { color: null as ColorPatch | null, width: null as number | null, conf: 0 };
    const radius = fill.patch !== null ? detectCornerRadius(raster, box, fill.patch) : { radius: null as number | null, conf: 0 };
    const shadow = detectShadow(raster, box);
    const childIdx = childrenOf.get(i) ?? [];
    const childBoxes = childIdx.map((j) => allBoxes[j] as Box);
    const pad = kind === "surface" ? paddingFor(box, childBoxes) : { pad: null as Padding | null, conf: 0 };
    const layout = childBoxes.length >= 2 ? childrenLayout(childBoxes) : null;
    const ocrText = kind === "text" ? (ocrTextByBox.get(box.join(",")) ?? null) : null;
    const combinedChildText =
      childBoxes.length > 0
        ? childBoxes
            .filter((cb) => kindOf.get(cb.join(",")) === "text")
            .map((cb) => ocrTextByBox.get(cb.join(",")))
            .filter((t): t is string => Boolean(t))
            .join(" ") || null
        : null;
    const classified = classifyType({
      box,
      canvasArea,
      childBoxes,
      fillConf: fill.conf,
      hasBorder: border.color !== null,
      radiusVal: radius.radius,
      ocrText,
      isIcon: kind === "icon",
      combinedChildText,
    });

    const style: DesignElement["style"] = {};
    if (fill.patch !== null) {
      style.background_color = fill.patch;
      style.background_color_confidence = fill.conf;
    }
    if (border.color !== null) {
      style.border_color = border.color;
      if (border.width !== null) style.border_width_px = border.width;
      style.border_color_confidence = border.conf;
    }
    if (radius.radius !== null) {
      style.border_radius_px = radius.radius;
      style.border_radius_confidence = radius.conf;
    }
    if (shadow.present !== null) {
      style.shadow_present = shadow.present;
      style.shadow_confidence = shadow.conf;
    }

    let typography: DesignElement["typography"];
    if (kind === "text") {
      const { stroke, ink } = strokeWidthAndColor(raster, box);
      let weight: string | undefined;
      let weightConf: number | undefined;
      if (stroke !== null && bh > 0) {
        const ratio = stroke / bh;
        weight = ratio > 0.075 ? "bold" : "normal";
        weightConf = Math.round(Math.max(0.25, Math.min(0.7, Math.abs(ratio - 0.075) / 0.075)) * 100) / 100;
      }
      const parentBox = (parentIdx[i] ?? -1) >= 0 ? (allBoxes[parentIdx[i] as number] as Box) : null;
      const align = textAlignRelative(box, parentBox);
      typography = {
        ...(ocrText !== null ? { text_sample: ocrText } : {}),
        font_size_px: Math.round(bh * 0.82 * 10) / 10,
        font_size_confidence: 0.4,
        ...(weight !== undefined ? { font_weight: weight, font_weight_confidence: weightConf } : {}),
        ...(ink !== null ? (() => { const p = colorPatch(ink, 0.5); return { text_color: p.patch }; })() : {}),
        ...(align !== null ? { text_align: align } : {}),
      };
    }

    const parentId = (parentIdx[i] ?? -1) >= 0 ? ids[parentIdx[i] as number] : undefined;
    return {
      id: ids[i] as string,
      type: classified.type,
      type_confidence: Math.round(classified.conf * 100) / 100,
      bounds: { x: bx, y: by, width: bw, height: bh },
      ...(parentId !== undefined ? { parent_id: parentId } : {}),
      children_ids: childIdx.map((j) => ids[j] as string),
      style,
      ...(typography !== undefined ? { typography } : {}),
      ...(pad.pad !== null ? { layout: { padding_px: pad.pad, padding_confidence: pad.conf } } : {}),
      ...(layout !== null ? { children_layout: layout } : {}),
    };
  });

  const rootBoxes = allBoxes.filter((_, i) => (parentIdx[i] ?? -1) === -1);
  const rootLayout = rootBoxes.length >= 2 ? childrenLayout(rootBoxes) : null;
  return {
    canvas: { width: w, height: h },
    ...(rootLayout !== null ? { root_layout: rootLayout } : {}),
    element_count: elements.length,
    elements,
  };
}

// ------------------------------------------------------------------- overlay

const TYPE_COLORS: Readonly<Record<string, readonly [number, number, number]>> = {
  section: [12, 227, 255],
  card: [12, 227, 255],
  button: [255, 0, 153],
  input: [255, 0, 153],
  icon: [80, 230, 120],
  text: [80, 230, 120],
  surface: [12, 227, 255],
};

export function drawOverlay(raster: Raster, result: DesignResult): Raster {
  const data = new Uint8ClampedArray(raster.data);
  const { width: w, height: h } = raster;
  const setPx = (x: number, y: number, rgb: readonly [number, number, number]): void => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const i = (y * w + x) * 4;
    data[i] = rgb[0];
    data[i + 1] = rgb[1];
    data[i + 2] = rgb[2];
    data[i + 3] = 255;
  };
  const rect = (x: number, y: number, bw: number, bh: number, rgb: readonly [number, number, number]): void => {
    for (let xx = x; xx < x + bw; xx += 1) {
      setPx(xx, y, rgb);
      setPx(xx, y + bh - 1, rgb);
    }
    for (let yy = y; yy < y + bh; yy += 1) {
      setPx(x, yy, rgb);
      setPx(x + bw - 1, yy, rgb);
    }
  };
  rect(0, 0, w, h, [12, 227, 255]);
  for (const el of result.elements) {
    rect(el.bounds.x, el.bounds.y, el.bounds.width, el.bounds.height, TYPE_COLORS[el.type] ?? [12, 227, 255]);
  }
  return { width: w, height: h, data, gray: raster.gray };
}
