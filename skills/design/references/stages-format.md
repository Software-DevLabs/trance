# Stages format

The measurement JSON is a machine artifact. Agents consume **stages** instead.

## How stages are derived

`design stages <design.json>` groups elements by tree depth (`parent_id` chain): depth 0 → stage 1 (outermost containers), depth 1 → stage 2, and so on. Inside a stage, elements are in reading order (top-to-bottom, then left-to-right). Building stage-by-stage therefore always builds parents before their children.

## The escalation ladder (cheapest first)

| Call | Cost | Use |
| --- | --- | --- |
| `design stages <f> --names` | one line per stage | Plan the chain; confirm stage count/root layout |
| `design stages <f> --stage <n>` | one line per element in that stage | Build that stage |
| `design element <f> <id>` | one element, full detail, nulls stripped | A field the stage line doesn't carry |
| reading `<f>` raw | the whole file | **Never.** It is the token sink the ladder replaces |

## Stage line grammar

```text
el_0007 card [120,340 360x180] fill #141414 r14 border #2a2a2a 1px pad 20/20/20/20 flex-column gap16 kids=3
el_0012 text [140,360 200x22] "Welcome back" 18px bold #fafafa left
```

- `[x,y wxh]` — measured bounds in source-image pixels. Treat them as approximate layout intent (size, gap, padding), not exact targets: agents are demonstrably unreliable with precise numeric coordinates. `--compact` drops `x,y` and keeps `[wxh]` when position comes from flow anyway — use it by default on dense screens.
- `fill` / `r<radius>` / `border <hex> <w>px` / `shadow` — style, only when measured.
- `"<sample>"` + `<px>px` + weight + text color + align — typography, only when measured (samples need `--ocr`).
- `pad t/r/b/l` — padding from the parent edge to the children box.
- `<display> gap<n>` — children layout guess (`flex-row`, `flex-column`, `grid`, `stack`) with uniform gap when consistent.
- `kids=<n>` — direct children count; get ids from `design element` on the parent.

Confidences, notes, and nulls are deliberately absent from list view (they live in `element` detail). Absence of a field means "not measurable in this bitmap", never zero.

## Chain discipline

Work the chain in order and verify per stage: build stage *n* → screenshot at the source size → `design measure` your screenshot → `design stages --stage <n>` on yours → compare lines → fix. Use `--out .trance/design/stage-<n>.txt` to keep each stage's lines as a checkpoint artifact.
