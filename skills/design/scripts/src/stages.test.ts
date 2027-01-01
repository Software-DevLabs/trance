import { test } from "node:test";
import assert from "node:assert/strict";
import { buildStages, elementLine, formatElementDetail, formatStages, parseDesignJson } from "./stages.ts";

/** Python measure.py-shaped fixture, nulls and confidences included. */
const FIXTURE = {
  canvas: { width: 1440, height: 900 },
  root_layout: { display: "flex-column", confidence: 0.6, gap_px: 16, align: "center" },
  element_count: 4,
  elements: [
    {
      id: "el_0001",
      type: "section",
      type_confidence: 0.5,
      bounds: { x: 24, y: 24, width: 1392, height: 852 },
      parent_id: null,
      children_ids: ["el_0002"],
      style: { background_color: { hex: "#0d0d0d", rgb: [13, 13, 13] }, background_color_confidence: 0.9, border_color: null, border_radius_px: 20 },
      typography: null,
      layout: { padding_px: { top: 24, right: 32, bottom: 24, left: 32 }, margin_px: null },
      children_layout: { display: "flex-column", confidence: 0.6, gap_px: 16, align: "center" },
      interaction: { state: null, note: "n/a" },
    },
    {
      id: "el_0002",
      type: "card",
      type_confidence: 0.4,
      bounds: { x: 56, y: 48, width: 640, height: 360 },
      parent_id: "el_0001",
      children_ids: ["el_0003"],
      style: { background_color: { hex: "#141414", rgb: [20, 20, 20] }, border_radius_px: 14, shadow_present: false },
      typography: null,
      layout: { padding_px: null },
      children_layout: null,
    },
    {
      id: "el_0003",
      type: "text",
      type_confidence: 0.55,
      bounds: { x: 76, y: 68, width: 300, height: 22 },
      parent_id: "el_0002",
      children_ids: [],
      style: {},
      typography: {
        text_sample: "Welcome back",
        font_size_px: 18,
        font_size_confidence: 0.4,
        font_family: null,
        font_weight: "bold",
        font_weight_confidence: 0.5,
        text_color: { hex: "#fafafa", rgb: [250, 250, 250] },
        text_align: "left",
      },
      layout: { padding_px: null },
      children_layout: null,
    },
  ],
};

test("stages group by tree depth, roots first, reading order inside a stage", () => {
  const design = parseDesignJson(JSON.stringify(FIXTURE));
  const stages = buildStages(design);
  assert.deepEqual(
    stages.map((s) => [s.stage, s.elements.map((e) => e.id)]),
    [
      [1, ["el_0001"]],
      [2, ["el_0002"]],
      [3, ["el_0003"]],
    ],
  );
});

test("names-only view is token-cheap; one stage carries one compact line per element", () => {
  const design = parseDesignJson(JSON.stringify(FIXTURE));
  const names = formatStages(design, { namesOnly: true });
  assert.match(names, /canvas 1440x900 · 3 elements · 3 stages/);
  assert.match(names, /Stage 1\/3 \(1 elements\)/);
  assert.doesNotMatch(names, /el_0001/);

  const stage2 = formatStages(design, { stageOnly: 2 });
  assert.match(stage2, /el_0002 card \[56,48 640x360\] fill #141414 r14 kids=1/);
  assert.doesNotMatch(stage2, /confidence|null/);

  const stage3 = formatStages(design, { stageOnly: 3 });
  assert.match(stage3, /el_0003 text \[76,68 300x22\] "Welcome back" 18px bold #fafafa left/);
});

test("compact lines drop x,y coordinates and keep size (agents are weak at exact pixels)", () => {
  const design = parseDesignJson(JSON.stringify(FIXTURE));
  const compact = formatStages(design, { stageOnly: 2, compact: true });
  assert.match(compact, /el_0002 card \[640x360\] fill #141414/);
  assert.doesNotMatch(compact, /56,48/);
  const full = formatStages(design, { stageOnly: 2 });
  assert.match(full, /\[56,48 640x360\]/);
});

test("elementLine includes layout and padding when present", () => {
  const design = parseDesignJson(JSON.stringify(FIXTURE));
  const root = design.elements[0]!;
  const line = elementLine(root);
  assert.match(line, /fill #0d0d0d r20 flex-column gap16 pad 24\/32\/24\/32 kids=1/);
});

test("element detail is the raw element with every null stripped", () => {
  const design = parseDesignJson(JSON.stringify(FIXTURE));
  const detail = formatElementDetail(design, "el_0003");
  assert.ok(detail !== null);
  assert.doesNotMatch(detail, /null/);
  assert.match(detail, /"text_sample": "Welcome back"/);
  assert.equal(formatElementDetail(design, "el_9999"), null);
});

test("json format emits compact stripped stages", () => {
  const design = parseDesignJson(JSON.stringify(FIXTURE));
  const parsed = JSON.parse(formatStages(design, { format: "json" })) as {
    stages: Array<{ stage: number; elements: Array<Record<string, unknown>> }>;
  };
  assert.equal(parsed.stages.length, 3);
  const first = parsed.stages[0]?.elements[0] as { style?: Record<string, unknown> };
  assert.equal(first.style?.["fill"], "#0d0d0d");
  assert.equal(first.style?.["radius"], 20);
});
