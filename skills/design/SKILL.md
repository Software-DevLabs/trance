---
name: design
description: Reconstruct a UI design from a screenshot image into staged components. Use when the user invokes /design, asks for /trance-mode design work, or wants an image measured and rebuilt. The agent never reads raw measurement JSON — it calls the design CLI (measure -> stages -> element) so tokens stay on the work, not the data dump.
---

# /design

Rebuild a design from an image, stage by stage, with measured values instead of guesses. Follow **`playbooks/design.md`** step by step.

## The CLI

`scripts/design` (POSIX sh) and `scripts/design.cmd` (Windows) next to this file run the TypeScript port of `resources/measure.py`. One-time setup in `scripts/`: `npm install` (deps: `pngjs`, `jpeg-js`; OCR via optional `tesseract.js` with `--ocr`). Needs Bun or Node.js ≥ 22.18.

```text
design measure <image.png> --json design.json          # image -> compact measurement (nulls stripped)
design stages <design.json> --names                    # the stage chain (headers only, cheapest)
design stages <design.json> --stage <n>                # one stage: one compact line per element
design element <design.json> <element-id>              # full detail for exactly one element, on demand
```

**Never read `design.json` yourself.** Reading raw JSON is the token sink this skill exists to prevent: names → stage → element is the escalation ladder, and you stop at the cheapest rung that has what you need. See [`references/stages-format.md`](references/stages-format.md).

## Design rules

[`references/DESIGN.md`](references/DESIGN.md) applies by default (surfaces, type, radius, spacing, controls, motion, done checklist). [`references/DESIGN-patterns.md`](references/DESIGN-patterns.md) has named patterns (auth step, onboarding, loading pill, comparison chart, tinted rows) — read only the section you need. [`references/complete-DESING.md`](references/complete-DESING.md) is the full global system behind both. A project's own docs or a direct user request override them.

## Honest limits (from measure.py, kept in the port)

- Measurements come off one bitmap: colors/radius are reads, not source values.
- `font_family` is never measurable from a raster; without `--ocr` there are no text samples and no line-height.
- Interactive states (hover/active/disabled) are not in the image — build them from `DESIGN.md`, not from the measurement.
- Element margins are not separable from sibling gaps in a flattened raster; the tool reports padding and gaps instead.

## Files

| File | Purpose |
| --- | --- |
| `playbooks/design.md` | The numbered chain: measure → stages → build → verify loop |
| `references/stages-format.md` | What a stage line means and how to spend tokens on it |
| `references/DESIGN.md` | Design rules for AI agents (default) |
| `references/DESIGN-patterns.md` | Named layout patterns, read per-section |
| `references/complete-DESING.md` | The full global design system |
| `resources/measure.py` | The original Python analyzer (reference; the TS port is the tool) |
