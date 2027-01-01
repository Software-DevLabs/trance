### /design — measure the image, then build it stage by stage

**You own the reconstruction. The tool owns the measurements.** You never read raw measurement JSON and never guess px values: the CLI measures the image once, turns it into an ordered stage chain, and you build exactly one stage at a time from those lines, verifying your own screenshot against the same stage before moving on.

`design` below is the trance design CLI next to this skill: `sh <skill-dir>/scripts/design …` or `<skill-dir>\scripts\design.cmd …` (needs one-time `npm install` in its `scripts/` folder). Checkpoints land in `.trance/design/` (trance-owned, outside the diff).

1. **Ground in the project first.**
   - Read the project's own tokens/components before designing anything; reuse them before making new ones.
   - Read [`../references/DESIGN.md`](../references/DESIGN.md). If the screen matches a named pattern (auth step, onboarding, loading pill, comparison chart, tinted rows), read only that section of [`../references/DESIGN-patterns.md`](../references/DESIGN-patterns.md).
   - State the feeling (audience, palette, type) and the layout in one or two lines before touching code.

2. **Measure the image — once.**
   - `design measure <image.png> --json .trance/design/design.json`
   - Add `--ocr` only when text content matters and `tesseract.js` is installed in the design scripts folder; without it, text boxes still measure, samples stay absent.
   - The output JSON has every null stripped. **Do not open it.** If you catch yourself reading it, stop — the stages tool below is the interface.

3. **Get the chain.**
   - `design stages .trance/design/design.json --names` — stage count and element counts only. This is your work plan: stage 1 is the outermost containers, the last stage is leaves (text, icons).
   - Note the root layout line (`root: flex-column gap16`) — it is the page skeleton.

4. **Build one stage at a time.**
   - `design stages .trance/design/design.json --stage <n>` — one compact line per element: id, type, bounds `[x,y wxh]`, fill, radius, border, padding, layout/gap, kids count.
   - Implement only that stage's components, mapping measured values onto project tokens (nearest token wins; list every forced deviation in your reply). Parents before children, always — a stage's elements nest inside the previous stage's boxes.
   - Need more than the line? `design element .trance/design/design.json <element-id>` gives exactly one element in full. Escalate per element, never bulk-read.
   - Use `--out .trance/design/stage-<n>.txt` when you want the stage kept as a checkpoint artifact.

5. **Verify each stage on the real surface before the next.**
   - Screenshot your built UI at the same viewport/size as the source image.
   - `design measure <own-screenshot.png> --json .trance/design/own.json`, then `design stages .trance/design/own.json --stage <n>` and compare line by line with stage `<n>` from the source: types, bounds, fills, radius, gaps.
   - Fix deltas in this stage, re-measure, repeat. "Looks close" without a same-size screenshot is not a pass; unconcluded is not a pass either.

6. **Add what pixels cannot show.**
   - Interactive states, focus, loading/empty/error, reduced motion: build them from `DESIGN.md` (hover changes fill only; focus always visible; 44px targets; 150–280ms motion). The measurement deliberately contains none of this.
   - Run the `DESIGN.md` done checklist against the built screen and report anything that fails.

**Reply:** the stage chain (how many stages, root layout), what you built per stage, measured-vs-built deltas you fixed, token deviations (where a measured value had no token), verify artifacts (source and own screenshots + both measurement files), and what remains unverified. Never claim a stage matches without its same-size screenshot measurement.

**Hard rules**

- Never read the raw `design.json` — `stages --names` → `--stage n` → `element <id>` is the whole ladder.
- Never invent a measured value: if a field is absent from a stage line, it measured as unknown; use the design rules or mark it as a decision, do not fabricate precision.
- One stage at a time, verified before the next. Containers first; leaves last.
- Reuse project tokens/components before creating new ones; `DESIGN.md` overrides any measured value that conflicts with a project token — and say so.
- The Python original (`resources/measure.py`) is reference only; the TS CLI is the tool. Do not shell out to Python for this playbook.
