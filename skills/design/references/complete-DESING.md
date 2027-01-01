# Global Design System

> This file is **global**: it applies to every front-end project, not one specific app or codebase.
> Whenever UI is designed or built in any project, follow these rules by default unless that project's own docs explicitly override one of them.
> 31 points total (30 base rules + the patterns in §31). When in doubt, follow these.

---

## 1. One background scale, stepped by depth

Every surface comes from one achromatic ramp. Never invent a new gray.

| Role | Dark mode | Light mode | Use for |
|---|---|---|---|
| Sidebar / outer frame | `#090909` | `#f3f3f3` | The page behind the floating panel, sidebar |
| App background | `#0d0d0d` | `#fafafa` | Main canvas area |
| Card / popover | `#141414` | `#ffffff` | Cards, menus, dialogs |
| Panel (raised step) | `#1c1c1c` | `#ececec` | Nested panels, headers |
| Fill | `white 6%` | `black 6%` | Buttons, chips, controls |

Rule: **each layer up must be exactly one visible step lighter than the layer below it.** If two stacked surfaces have the same value, they merge into one — add a step or a border, never both randomly.

## 2. Text colors are solid, never transparent white

- Primary text: `#fafafa` (dark) / `#070707` (light)
- Secondary text: `#8f8f8f` / `#545454`
- Quiet labels: `#b4b4b4` / `#717171`

Never write `color: #fff` at 60% opacity for body text. Transparent text over images looks fine; transparent text over surfaces shifts with whatever is behind it and reads dirty. Use the solid muted tokens.

## 3. One accent, rationed

The UI accent is a single blue (`#0057ff` legacy, now mostly monochrome inverse). Color is for **meaning**, not decoration:

- Blue = info, links, focus, primary action
- Green `#53be70` = saved / success
- Amber `#e9ab2b` = warning / pending
- Red `#f13841` = danger / delete
- Violet `#a78bfa` = special

If everything is colored, nothing is. Most of the screen stays gray; color appears only where it carries information (status, selection, links, the saved check).

## 4. Background vs button: how to change one against the other

This is the most common mistake. There are only **two** correct ways to separate a button from its background:

1. **Value step (preferred):** button fill is one ramp step different from the surface behind it.
   Example: app `#0d0d0d` → card `#141414` → button fill `#202020`. No border needed.
2. **Alpha fill (on top of any surface):** `white 6%` resting, `white 9%` hover, `white 12%` pressed (dark mode; black equivalents in light). Alpha fills compose on *any* background, which is why toolbar buttons can sit on cards, images, or the canvas.

Never do both at once (step + strong border + shadow) — it looks heavy and cheap. Choose one separation method per component.

## 5. Borders: one hairline everywhere

- Every border is the same token: **one tint at 9% alpha** (`rgb(255 255 255 / 0.09)` dark, `rgb(0 0 0 / 0.09)` light).
- Stronger rungs exist only where needed: 19% for dividers that must read, 25% hover, 40–50% focus.
- **Hover never changes border weight.** Hover changes *fill* only. A border that thickens on hover makes the whole layout feel like it moves.
- The border color must stay constant across states. If a border looks too strong, lower its alpha — do not remove it and compensate with shadows.

## 6. Depth without heavy shadows (dark mode)

Dark mode has no visible drop shadows, so depth comes from:

1. **Value steps** (point 1) — the main tool.
2. **Inset rim + lip:** `inset 0 0 0 1px rim, inset 0 1px 0 highlight` — the edge highlight that makes a panel feel physical.
3. **Soft shadow only for floating things** (menus, popovers, dialogs): low opacity, wide blur. If the shadow is the first thing you notice, it is too strong.

Light mode is the opposite: shadows do the work, so keep them soft (opacity 4–8%) and blurred. Cards need less shadow than things floating above content.

## 7. Corners: one radius scale, by surface size

| Element | Radius |
|---|---|
| Small chips, kbd, tiny icons | 4px (sm) |
| Inputs, menu rows, tooltips | 6px (md) / 10px (lg) |
| Cards, dialogs, popover panels | 14px (xl) |
| Floating frame / grouped panels | 20px (2xl) |
| Buttons, tabs, segmented controls | Full pill `9999px` |

Radius goes **up** as the surface gets bigger. Never use 14px on a 24px button or 4px on a full panel.

## 8. Concentric corners — the counting rule (required)

When a rounded element sits **inside** another rounded element, the inner radius is **not** the same number. The corners must share the same center, like concentric circles.

```
inner radius = outer radius − gap
gap = border width + padding between the two boxes
```

Worked examples:

- Card `radius 14px`, `1px` border, `12px` padding → inner = 14 − 1 − 12 = **1px** (almost square — that is correct, the corner gap stays even)
- Card `radius 24px`, `8px` padding, no border → inner = **16px**
- Menu `radius 10px`, `2px` padding → highlighted row = **8px**
- Outer ≈45%, inner ≈37% example: outer 450px corner at inset 80px → inner = 450 − 80 = **370px ≈ 37%**. The percentages differ because the *inset* is subtracted, not a percentage of the radius. **Concentric counting is subtraction, never percentage scaling.**

CSS, always clamped so it never goes negative:

```css
.card { --radius: 24px; --pad: 8px; --border: 1px; border-radius: var(--radius); padding: var(--pad); }
.card > .inner { border-radius: max(0px, calc(var(--radius) - var(--pad) - var(--border))); }
```

Rules:
- If padding ≥ outer radius, inner radius is **0** (square is the honest answer; past ~24px of padding treat layers as separate surfaces).
- Uneven padding (e.g. 12px sides, 6px top/bottom) needs an elliptical corner: subtract horizontally for the x-radius and vertically for the y-radius: `border-radius: calc(R - padX) calc(R - padY)`.
- Pills are exempt: `9999px` nested in anything stays a pill (the browser clamps to half-height, which is already concentric).
- Flush children (image filling a card edge-to-edge) need **no** radius — `overflow: hidden` on the parent clips them to the parent's curve.

## 9. Spacing: multiples of 4, padding by surface

- Everything is a multiple of 4 (4, 8, 12, 16, 20, 24, 32) so anything can be halved cleanly.
- Card padding: **20px**. Menu/input inset: **10px**. Page gutters: **24–32px**. Grid gaps: **16px**.
- Group related things close (8px), separate groups far (24–32px). Whitespace is hierarchy, not waste.
- Don't cram to fit above the fold. Users scroll. The first screenful must be *worth* continuing for, not maximal.

## 10. Hierarchy: one thing is read first

Every card/list item has exactly one hero element. Use size, weight, position, and color to say what it is:

1. Title: largest, semibold, top-left
2. Key number/status: bold or colored, often right-aligned
3. Meta (date, location): smallest, muted, below

If you cannot say which element should be read first, the user cannot either. Never render a row where title, meta, and numbers are all 12px gray.

## 11. Images carry the appetite

In lists, the image is the biggest thing on the card — it identifies *and* sells. Small square thumbnails waste the card. Prefer full-width media on top with details underneath (the Uber Eats pattern), so cards look consistent no matter what image is uploaded. Custom icons beat stock photos when photos would compete with the content below them.

## 12. Typography: one family, few sizes

- One sans family for the whole UI (system sans is acceptable; a brand sans if the project has one). A second family only for code (a mono, e.g. JetBrains Mono).
- Max ~6 sizes on landing pages; dashboards compress to 10–22px.
- Page title: 22px medium. Section title: 14px semibold. Body: 13–14px. Caption: 12px muted. Meta counts: 10px mono tabular.
- Tighten large headings: letter-spacing −1% to −3%, line-height 110–120%. Instantly more professional.
- Numbers, IDs, and counts always use tabular figures so columns don't jitter.

## 13. Buttons: four states minimum

Every button needs **default, hover, pressed, disabled** — plus loading when it fetches.

- Height 28–36px (32px default), horizontal padding ≈ 1.5–2× the text height.
- Primary = inverse solid with inset top highlight. Secondary = alpha fill. Ghost = no background until hover.
- Pressed: `scale(0.98)`. Disabled: 50% opacity, no pointer events.
- Icon size = text line-height (icons look oversized by default; match them to the font).

## 14. Inputs and fields

- Height 30px, 6px radius, inset rim shadow, no focus class change — the global focus outline is the feedback.
- Every field needs: label (13px muted), hint/error text below, error state (red border *and* message), disabled state (muted fill).
- Focus shows a 1px outline at 1px offset using `--border-focus`. Never remove outlines without a replacement.

## 15. Feedback for every action

When the user does anything, something must respond:

- Copy → toast/chip slides up confirming it
- Save → indicator cycles unsaved → saving → saved check
- Fetch → skeleton shaped like the final layout (never a spinner alone)
- Error → message with a recovery action, not just red text

## 16. Micro-interactions are confirmation, not decoration

Small motion exists to answer "did that work?": press scale, sliding segmented highlight, card lift (−2px), page fade-rise. Keep durations 150–280ms with calm ease-out `cubic-bezier(0.22, 1, 0.36, 1)`. If an animation doesn't communicate state, remove it. Always respect `prefers-reduced-motion`.

## 17. Signifiers over instructions

Good UI explains itself: containers group related things, pressed state shows selection, grayed text shows disabled, tooltip shows the icon's job. If you need a paragraph of instructions to explain a control, the control is wrong — add a signifier (icon, state, grouping) instead.

## 18. Filters: show choices, show counts, never hide the decision

- Key filters are visible chips on screen, not buried in dropdowns. A "more" button opens the rest.
- One sheet, all choices together — never one page per filter. Decisions that trade off against each other (price vs bedrooms) must be visible at the same time.
- Sliders for ranges **plus** manual inputs for precision. Step-tap options (0, 1+, 2+, 3+) beat plus/minus steppers when choosing "at least N".
- Show the result count **before** applying: "Show 41 homes", not "Show results". Show per-option counts so users see the cost of tightening a filter.
- Where possible, show the distribution (histogram) behind a range so users understand the market, not just their own number.

## 19. Overlays over media

Text over photos needs legibility by construction: a linear gradient from transparent to the surface color, optionally with progressive blur. Never place raw text on a busy image and never use a flat full-screen dim that kills the image.

## 20. Cards: group with containers, avoid double-nesting

Cards exist to group content where whitespace isn't available. Don't nest card-in-card (padding on padding cramps everything) — group with whitespace or a divider instead. Table rows: 28px header, 40px rows, hairline separators, 4% hover wash, no zebra stripes.

## 21. Empty states are designed, not defaults

- First-run empty: big icon tile, one line of explanation, **one** primary action pointing at the main CTA.
- Search-no-results: acknowledge the query, suggest near-matches/typos, offer an exit action.
- Never a blank panel. An empty screen is still a designed screen.

## 22. Mobile is not small desktop

- Touch targets ≥ 44px. Base font grows (iOS 17px vs macOS 13px) — small screens get *bigger* type, not smaller.
- One direction per section (stack vertically *or* scroll horizontally, not both).
- One screen does one job. Settings is only settings. Reach for a new page, not more clutter.
- Bottom sheets keep context for pickers; swipe gestures (back, dismiss, search) need visible education first.

## 23. Navigation: sidebar on desktop, bar on mobile

- Desktop: collapsible sidebar (240px → 64px icon rail) with a PanelLeft toggle; topbar 40px with breadcrumbs/search.
- Mobile: bottom bar with 3–5 items max (44px targets), primary action broken out; or a full-page menu with recents on top.
- Actions are contextual to the page — swap toolbars when entering edit modes instead of keeping everything always visible.

## 24. Shell: floating inset frame

The app lives inside a floating panel: 8px gutter around it, 20px radius, raised shadow, sidebar painted on the outer background. Full-bleed surfaces (canvas/editor) skip the frame — content goes edge to edge inside the panel. Page content caps around 1400px wide.

## 25. Motion directs the eye

Motion's job is guiding attention: hero text is the focal point on load; as the user scrolls, slide/blur it away so the new section inherits focus instead of a hard cut. Repeat the same transition idea (bookends) so motion becomes part of the brand, not random decoration. Canvas/editor surfaces themselves never animate.

## 26. Identity before layout

Decide the feeling first (reference images, palette pulled from real photos, one accent family, type personality), then layout. A wireframe with a swapped identity should still feel coherent — if the layout only works with one skin, the layout is wrong. Research from real shipped products instead of guessing: familiar patterns beat novel ones for trust.

## 27. Show, don't describe (content strategy)

Use real content imagery over logos and stock decoration: photos of the actual thing, people/context images for who it's for, one actionable heading that promises the outcome. A text-only page about a visual product feels soulless no matter how clean the grid is.

## 28. Give control when there is no correct default

When users genuinely differ (card photos vs compact list, dark vs light, density), offer the switch instead of picking for everyone. Defaults should be the statistically common choice; the control is the respect.

## 29. Color ramps, built properly

Start from one brand color. Lighten it for backgrounds, darken it for text — that's the seed of a ramp. Semantic colors (success/warning/danger/info) are separate hues used sparingly at 8–12% alpha for badges and states. In dark mode, dim saturation/brightness of bright chips and flip their text to maintain hierarchy; avoid the default navy-and-gray reflex if the brand allows a richer dark.

## 30. The checklist before shipping any screen

- [x] One hero element per card/row (point 10)
- [ ] Surfaces step correctly, no merged layers (1, 4)
- [ ] All borders are the 9% hairline; hover changes fill only (5)
- [ ] Nested corners computed with `outer − border − padding`, clamped at 0 (8)
- [ ] Spacing multiples of 4; padding by surface (9)
- [ ] Every interactive element has default/hover/pressed/disabled (+loading) (13)
- [ ] Every action gives feedback (15, 16)
- [ ] Empty, loading (skeleton), and error states designed (15, 21)
- [ ] Filters visible with counts; no hidden decisions (18)
- [ ] Reduced-motion and reduced-transparency respected (16, 22)

---

## 31. Onboarding / auth flow patterns

These are reusable patterns for any project's sign-up, login, or "getting started" flow. They follow the same ramp/step/radius rules above — treat them as worked examples of points 1–14, not a separate system.

### 31.1 Inline step/progress pill

A small pill-shaped indicator used to show that a step is in progress (loading between steps, verifying input, etc.), placed inline wherever a form needs to show "working on it" without a full skeleton.

- Shape: full pill (`9999px` radius, point 7), roughly 3–3.5× taller-than-wide in aspect (a long horizontal capsule).
- Fill: flat neutral gray — **`#e7e7e7`** (light mode fill token, see 31.3).
- Left-aligned content inside the pill: a small outlined circle (spinner "track"), stroke color the quiet-label gray (`#717171`/dark gray, not black), roughly 20–22px, positioned with the same inset the pill would give a leading icon.
- Followed by a horizontal row of small dots (a dotted/dashed line) trailing to the right, same muted tone as the circle's stroke — reads as "steps remaining" / an in-progress marker rather than literal text.
- No label text inside the pill itself; it sits on its own line, usually centered or left-aligned beneath the active form, signaling "this step is processing."
- Use this exact pill for any lightweight "please wait" moment in a form flow — it's the small-footprint alternative to a full skeleton (point 15) when the surrounding layout doesn't need to visibly restructure.

### 31.2 "Continue with provider" auth step

The single-column auth step (e.g. account creation, sign-in) stacks, top to bottom, with 20–24px gaps:

1. OAuth button: full-width, pill or 10px-radius rect, white/card fill, 1px hairline border (point 5), provider logo left-aligned, label centered ("Continue with Google").
2. Divider: a thin rule on each side with the word "or" centered between, muted gray text, generous horizontal breathing room.
3. Email input: full-width, same fill as the pill above — **`#e7e7e7`** — 6–10px radius, no visible border (the fill alone does the separating, per point 4's alpha-fill method), placeholder text in quiet-label gray.
4. Primary CTA: full-width, solid inverse (near-black) fill, white centered label, pill or large radius matching the OAuth button's corner family.
5. Legal microcopy below the CTA: centered, small, muted, with inline links (underlined, normal text weight) to Terms and Privacy — insert the actual product/brand name, never leave "name's" as literal text.
6. Secondary link (e.g. "Already have an account? Log in") further below, centered, muted statement + a normal-weight link.
7. The step/progress pill from 31.1 can appear further down the same column (e.g. during submission) without disturbing this stack — it is additive, not a replacement for the CTA's own loading state (point 13).

### 31.3 Split-screen "basics" step

For a step that both collects input and reinforces the value proposition (e.g. "Let's start with the basics"), use a two-column, full-viewport split:

- **Left column** — white/card background, generous left padding (~210px desktop gutter, scales down on smaller widths), vertically centered content:
  - Heading: large (~40–44px), tight tracking (point 12's −1–3% rule), near-black.
  - Subhead: 14–16px muted gray, max ~2 lines, directly under the heading.
  - Below the subhead, the same form stack as 31.2 (OAuth button → or divider → email input → primary CTA → legal text → secondary link).
- **Right column** — fills the remaining width, flat light-gray panel background: **`#e7e7e7`**. This is the same fill token as the email input and the progress pill (31.1) — one fill value reused across the whole step, per point 1's "one ramp" rule.
  - Inside the right panel, a dark (near-black) card/screenshot area sits with generous internal margin from the panel's edges (don't let it touch the edges).
  - Inside that dark card: a short, large, bold product-value headline in white (2 lines max, tight line-height), followed by a live or illustrative data visualization proving the headline's claim (see 31.4 for the reference chart).
  - The dark card's own corner radius should be one step up from the panel's implied radius family (point 7/8) — it is a card nested in a panel, not flush with it.
- Do not center the two columns' content against each other — the left column is vertically centered independently; the right column's card is vertically centered within its own panel.
- This pattern is the large-canvas counterpart to 31.2: same form stack, now paired with a proof panel instead of standing alone.

### 31.4 Reference chart: "Compare your monthly X" bar-comparison slider

When the split-screen pattern (31.3) needs a proof visualization showing a before/after or "without X vs with X" improvement, use this interactive bar-comparison-slider pattern:

- A bar chart (vertical line/bar marks) spans the full width of the dark card.
- A single vertical **draggable divider** splits the chart into two zones:
  - Left of the divider: bars rendered muted/gray (the "without" state).
  - Right of the divider: the same bar series rendered in the accent blue (the "with" state) — same underlying data, only the color changes, which is what sells the comparison.
- The divider has a small pill-shaped handle at a fixed vertical position with a short vertical tick mark, draggable (and keyboard-operable via arrow keys) to move the split point left/right; bars are re-clipped live as it moves.
- Small tag labels sit just left and right of the handle ("WITHOUT …" / "WITH …" in small caps, monospace, muted gray, light tag background with hairline border), each with a chevron pointing toward the handle.
- Light dashed vertical guide lines with numeric axis ticks run behind the bars for scale reference; no heavy gridlines.
- Keep the whole chart monochrome-plus-one-accent (point 3): gray bars/guides/ticks, one blue for the "with" bars, one blue for the divider/handle. Never introduce a second chart color.
- Canonical implementation: see **`bar-comparison-slider.html`** (delivered alongside this file) — a self-contained SVG + vanilla-JS component (deterministic bar data, pointer-drag + keyboard support, clip-path-based left/right masking). Reuse this file's structure (defs/clipPath pair, `setPosition()` re-clipping function) as the base whenever this chart type is needed in a new project; only the bar data, labels, and copy should change per project.

---

## 32. Tinted category rows (icon + label on a same-hue wash)

A pattern for a stacked list of category/option rows where **each row owns one hue**, and every part of that row — wash, badge, icon, label — is derived from that single hue at different strengths. Use it for category pickers, settings sections, permission lists, or any list where each item represents a distinct "kind" that benefits from its own color identity (not a status, which still follows point 3's rationed accent rule).

**The core rule — one hue, two strengths, never a third color:**

- **Text and icon are "forced" to the strong, fully-saturated version of the row's hue.** The label (bold weight) and the icon glyph use the *exact same* solid color — not two shades of the same hue, the identical hex value for both. This is the one saturated note in the row; everything else is a wash of it.
- **The row's own surface — its background pill and the icon's badge circle — use that same hue, just heavily diluted.** Think of it as the hue at low alpha over white (roughly 8–15%, in line with point 29's semantic-color alpha range), not a different, lighter named color. The row background and the icon badge are two steps of the *same* tint: the badge reads slightly stronger/denser than the row background behind it (one value-step up, per point 4), but both are unmistakably "the same hue, just transparent," never a second hue mixed in.
- Put another way: saturation is reserved for the two foreground marks (icon + text); every background shape under them is the transparent shadow of that one color. If you find yourself picking a second, unrelated color for the badge or the background, that's the mistake this pattern exists to prevent.

**Structure, per row:**

1. Row container: full-width, large pill/rounded-rect radius (≈20px, point 7's "cards/panels" tier — these rows are bigger than a chip, so they don't get the full `9999px` pill), background = the row's hue at low alpha.
2. Icon badge: a circle sitting inside the row with a visible inset margin from the row's edges (never flush — see point 8, concentric corners: a circle has no "radius mismatch" to compute, but it still needs the same kind of even gap all around). Badge fill = the same hue, one perceptible step stronger than the row background (still a tint, not a solid).
3. Icon glyph: centered in the badge, rendered solid in the row's forced hue — same exact color as the label text in this row.
4. Label: bold, large (≈28–34px in a dense list like this, scale down for denser lists), left-aligned after the badge with a consistent gap (point 9's spacing grid), color = the same forced hue as the icon. Never mix a neutral/gray label with a colored icon in this pattern — if the icon is colored, the label is colored to match.
5. Rows stack with a small, consistent gap between them (8–12px) — enough to read as separate pills, not enough to feel disconnected (point 9).

**Choosing the hue per row:** pull each row's hue from the existing semantic/accent set (point 3) or a wider categorical palette if the list has more categories than semantic colors — but once a hue is assigned to a row, it must govern that row's badge, icon, and label together; never let two rows share a hue unless they represent the same category.

**The neutral/"default" row:** when a row has no specific category color (an "other"/"general"/fallback item), don't force an arbitrary hue onto it — run the same structure through the **achromatic ramp** instead: gray wash background, a near-white/light-gray badge, and a dark/near-black icon + label. It's still "one hue, two strengths," just using gray as that hue, which keeps it visually consistent with the colored rows around it instead of looking unfinished.

**What this pattern is not:** it is not a status indicator (point 3's green/amber/red stay reserved for save/warn/danger states) and it is not a place to introduce a brand-new color per row without restraint — a list with eight differently-hued rows reads as noise. Keep the hue count deliberate (ideally matching a small, named set of categories), and keep every row's badge/background literally the same color family as its own icon and text, just washed out.

---

## 33. Onboarding flow checklist

Short, practical rules for any multi-step onboarding/setup flow:

- [x] Stack onboarding panels on small screens.
- [x] Keep two columns on desktop.
- [x] Remove the signup progress pill.
- [x] Remove the later-step header and footer.
- [x] Change the email focus ring from blue to gray.
- [x] Keep keyboard focus visible.
- [x] Show About choices in one column on mobile.

## 34. Keep action buttons pinned, never let them float with content

Content changes length. Buttons must not move because of it.

- Put Back and Continue in a fixed footer row. Same x/y on every step.
- Never let the button's position depend on how much content is above it.
- A short step and a long step must end with the button in the same spot.
- If content grows, let the content area scroll. The footer stays put.
- This applies to any multi-step flow: wizards, settings, checkout, app-connect screens.
- Why: a user clicking fast expects the button under their cursor. A button that jumps breaks that trust and causes mis-clicks.

---

*This file is designed to be dropped into any front-end project as a standing, global reference — not tied to one app's name or codebase. Project-specific tokens (exact brand hex values, font family) may override the placeholders above, but the structural rules (ramp, steps, radius-by-size, spacing grid, state coverage) should hold everywhere.*