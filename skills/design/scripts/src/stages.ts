/**
 * Stages: turn a raw measure JSON (Python measure.py output or the TS port)
 * into the compact, ordered work list an agent actually consumes.
 *
 * The agent never reads the raw JSON. It calls:
 *   design stages <design.json> --names        (stage headers + counts only)
 *   design stages <design.json> --stage <n>    (one stage, one line per element)
 *   design element <design.json> <element-id>  (full detail for one element)
 *
 * Stage number = depth in the element tree + 1 (roots are stage 1), so the
 * agent builds containers first, then their children, stage by stage.
 * Nulls/confidences/notes from the raw file never appear in list view.
 */
import { stripNulls } from "./measure.ts";

export interface RawBounds {
  readonly x?: unknown;
  readonly y?: unknown;
  readonly width?: unknown;
  readonly height?: unknown;
}

export interface RawElement {
  readonly id?: unknown;
  readonly type?: unknown;
  readonly bounds?: RawBounds;
  readonly parent_id?: unknown;
  readonly children_ids?: unknown;
  readonly style?: Record<string, unknown>;
  readonly typography?: Record<string, unknown> | null;
  readonly layout?: Record<string, unknown> | null;
  readonly children_layout?: Record<string, unknown> | null;
  readonly [key: string]: unknown;
}

export interface RawDesign {
  readonly canvas?: { readonly width?: unknown; readonly height?: unknown };
  readonly root_layout?: Record<string, unknown> | null;
  readonly elements?: unknown;
}

export interface ParsedDesign {
  readonly canvasWidth: number | null;
  readonly canvasHeight: number | null;
  readonly rootLayout: Record<string, unknown> | null;
  readonly elements: RawElement[];
}

export function parseDesignJson(text: string): ParsedDesign {
  const raw = JSON.parse(text) as RawDesign;
  if (!Array.isArray(raw.elements)) throw new Error("design JSON has no elements array");
  const elements = raw.elements.filter(
    (el): el is RawElement => el !== null && typeof el === "object" && typeof (el as RawElement).id === "string",
  );
  const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return {
    canvasWidth: num(raw.canvas?.width),
    canvasHeight: num(raw.canvas?.height),
    rootLayout: raw.root_layout ?? null,
    elements,
  };
}

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function elementId(el: RawElement): string {
  return typeof el.id === "string" ? el.id : "?";
}

export function elementType(el: RawElement): string {
  return str(el.type) ?? "surface";
}

export function computeDepths(elements: readonly RawElement[]): Map<string, number> {
  const byId = new Map<string, RawElement>();
  for (const el of elements) byId.set(elementId(el), el);
  const depths = new Map<string, number>();
  const depthOf = (id: string, seen: Set<string>): number => {
    const cached = depths.get(id);
    if (cached !== undefined) return cached;
    if (seen.has(id)) return 0;
    seen.add(id);
    const parentId = str(byId.get(id)?.parent_id);
    const depth = parentId !== null && byId.has(parentId) ? depthOf(parentId, seen) + 1 : 0;
    depths.set(id, depth);
    return depth;
  };
  for (const el of elements) depthOf(elementId(el), new Set());
  return depths;
}

export interface Stage {
  readonly stage: number;
  readonly elements: readonly RawElement[];
}

export function buildStages(design: ParsedDesign): Stage[] {
  const depths = computeDepths(design.elements);
  const grouped = new Map<number, RawElement[]>();
  for (const el of design.elements) {
    const stage = (depths.get(elementId(el)) ?? 0) + 1;
    const list = grouped.get(stage) ?? [];
    list.push(el);
    grouped.set(stage, list);
  }
  const bound = (el: RawElement, key: "x" | "y"): number => num(el.bounds?.[key]) ?? 0;
  return [...grouped.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([stage, elements]) => ({
      stage,
      elements: [...elements].sort((a, b) => bound(a, "y") - bound(b, "y") || bound(a, "x") - bound(b, "x")),
    }));
}

function hexOf(value: unknown): string | null {
  if (value !== null && typeof value === "object") {
    const hex = (value as { hex?: unknown }).hex;
    return str(hex);
  }
  return str(value);
}

export function elementLine(el: RawElement, options: { readonly compact?: boolean } = {}): string {
  const parts: string[] = [elementId(el), elementType(el)];
  const b = el.bounds;
  const bx = num(b?.x);
  const by = num(b?.y);
  const bw = num(b?.width);
  const bh = num(b?.height);
  if (bx !== null && by !== null && bw !== null && bh !== null) {
    // Compact drops x,y: agents are unreliable with exact pixel coordinates
    // and layout intent lives in size/gap/padding; position comes from flow.
    parts.push(options.compact === true ? `[${Math.round(bw)}x${Math.round(bh)}]` : `[${Math.round(bx)},${Math.round(by)} ${Math.round(bw)}x${Math.round(bh)}]`);
  }
  const style = el.style ?? {};
  const fill = hexOf(style["background_color"]);
  if (fill !== null) parts.push(`fill ${fill}`);
  const radius = num(style["border_radius_px"]);
  if (radius !== null) parts.push(`r${radius}`);
  const borderColor = hexOf(style["border_color"]);
  if (borderColor !== null) {
    const borderWidth = num(style["border_width_px"]);
    parts.push(`border ${borderColor}${borderWidth !== null ? ` ${borderWidth}px` : ""}`);
  }
  if (style["shadow_present"] === true) parts.push("shadow");

  const typo = el.typography ?? null;
  if (typo !== null) {
    const sample = str(typo["text_sample"]);
    if (sample !== null) parts.push(`"${sample.length > 40 ? `${sample.slice(0, 39)}…` : sample}"`);
    const fontSize = num(typo["font_size_px"]);
    if (fontSize !== null) parts.push(`${fontSize}px`);
    const weight = str(typo["font_weight"]);
    if (weight !== null) parts.push(weight);
    const textColor = hexOf(typo["text_color"]);
    if (textColor !== null) parts.push(textColor);
    const align = str(typo["text_align"]);
    if (align !== null) parts.push(align);
  }

  const layout = el.children_layout ?? null;
  if (layout !== null) {
    const display = str(layout["display"]);
    const gap = num(layout["gap_px"]);
    if (display !== null) parts.push(gap !== null ? `${display} gap${gap}` : display);
  }
  const padding = (el.layout ?? null)?.["padding_px"];
  if (padding !== null && typeof padding === "object") {
    const p = padding as Record<string, unknown>;
    const t = num(p["top"]);
    const r = num(p["right"]);
    const btm = num(p["bottom"]);
    const l = num(p["left"]);
    if (t !== null && r !== null && btm !== null && l !== null) parts.push(`pad ${t}/${r}/${btm}/${l}`);
  }
  const kids = Array.isArray(el.children_ids) ? el.children_ids.length : 0;
  if (kids > 0) parts.push(`kids=${kids}`);
  return parts.join(" ");
}

/** Compact object form of one element for `--format json` (nulls stripped, confidences dropped). */
export function compactElement(el: RawElement): Record<string, unknown> {
  const out: Record<string, unknown> = { id: elementId(el), type: elementType(el) };
  const b = el.bounds;
  const bx = num(b?.x);
  const by = num(b?.y);
  const bw = num(b?.width);
  const bh = num(b?.height);
  if (bx !== null && by !== null && bw !== null && bh !== null) out["bounds"] = { x: bx, y: by, width: bw, height: bh };
  const parentId = str(el.parent_id);
  if (parentId !== null) out["parent_id"] = parentId;
  if (Array.isArray(el.children_ids) && el.children_ids.length > 0) out["children_ids"] = el.children_ids;
  const style = el.style ?? {};
  const styleOut: Record<string, unknown> = {};
  const fill = hexOf(style["background_color"]);
  if (fill !== null) styleOut["fill"] = fill;
  const radius = num(style["border_radius_px"]);
  if (radius !== null) styleOut["radius"] = radius;
  const borderColor = hexOf(style["border_color"]);
  if (borderColor !== null) {
    styleOut["border"] = borderColor;
    const borderWidth = num(style["border_width_px"]);
    if (borderWidth !== null) styleOut["border_width"] = borderWidth;
  }
  if (style["shadow_present"] === true) styleOut["shadow"] = true;
  if (Object.keys(styleOut).length > 0) out["style"] = styleOut;
  const typo = el.typography ?? null;
  if (typo !== null) {
    const typoOut: Record<string, unknown> = {};
    const sample = str(typo["text_sample"]);
    if (sample !== null) typoOut["text"] = sample;
    const fontSize = num(typo["font_size_px"]);
    if (fontSize !== null) typoOut["font_size_px"] = fontSize;
    const weight = str(typo["font_weight"]);
    if (weight !== null) typoOut["font_weight"] = weight;
    const textColor = hexOf(typo["text_color"]);
    if (textColor !== null) typoOut["text_color"] = textColor;
    const align = str(typo["text_align"]);
    if (align !== null) typoOut["align"] = align;
    if (Object.keys(typoOut).length > 0) out["typography"] = typoOut;
  }
  const layout = el.children_layout ?? null;
  if (layout !== null) {
    const display = str(layout["display"]);
    const gap = num(layout["gap_px"]);
    if (display !== null) out["children_layout"] = { display, ...(gap !== null ? { gap_px: gap } : {}) };
  }
  const padding = (el.layout ?? null)?.["padding_px"];
  if (padding !== null && typeof padding === "object") out["padding_px"] = padding;
  return out;
}

export interface FormatStagesOptions {
  readonly stageOnly?: number | null;
  readonly namesOnly?: boolean;
  readonly format?: "text" | "json";
  readonly compact?: boolean;
}

export function formatStages(design: ParsedDesign, options: FormatStagesOptions = {}): string {
  const stages = buildStages(design);
  const total = stages.length;
  const header =
    design.canvasWidth !== null && design.canvasHeight !== null
      ? `canvas ${design.canvasWidth}x${design.canvasHeight} · ${design.elements.length} elements · ${total} stages`
      : `${design.elements.length} elements · ${total} stages`;

  if (options.format === "json") {
    const selected = options.stageOnly != null ? stages.filter((s) => s.stage === options.stageOnly) : stages;
    return `${JSON.stringify(
      {
        canvas: design.canvasWidth !== null ? { width: design.canvasWidth, height: design.canvasHeight } : undefined,
        stages: selected.map((s) => ({ stage: s.stage, elements: s.elements.map(compactElement) })),
      },
      null,
      2,
    )}\n`;
  }

  const lines: string[] = [header];
  if (design.rootLayout !== null) {
    const display = str(design.rootLayout["display"]);
    const gap = num(design.rootLayout["gap_px"]);
    if (display !== null) lines.push(`root: ${display}${gap !== null ? ` gap${gap}` : ""}`);
  }
  for (const stage of stages) {
    if (options.stageOnly != null && stage.stage !== options.stageOnly) continue;
    lines.push(`Stage ${stage.stage}/${total} (${stage.elements.length} elements)`);
    if (options.namesOnly !== true) {
      for (const el of stage.elements) lines.push(elementLine(el, { compact: options.compact === true }));
    }
  }
  if (options.stageOnly != null && !stages.some((s) => s.stage === options.stageOnly)) {
    lines.push(`(no stage ${options.stageOnly}; stages are 1..${total})`);
  }
  return `${lines.join("\n")}\n`;
}

/** Full detail for ONE element: the raw element with every null stripped. */
export function formatElementDetail(design: ParsedDesign, id: string): string | null {
  const el = design.elements.find((item) => elementId(item) === id);
  if (el === undefined) return null;
  return `${JSON.stringify(stripNulls(el), null, 2)}\n`;
}
