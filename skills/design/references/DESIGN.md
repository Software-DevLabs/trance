# Design rules for AI agents

Follow these for all UI work. A project's own docs or a direct user request override them.
MUST and NEVER are strict. Everything else is the default.
For onboarding, auth, comparison charts or category rows, also read `DESIGN-patterns.md`.

## How to work
1. Read the project's tokens and components first. Reuse them before making new ones.
2. Decide the feeling (audience, palette, type), then the layout. Use familiar patterns.
3. Use real content and real images, not filler.
4. Build all states, then run the checklist at the end. Report anything that fails.

## Surfaces
| Token | Dark | Light | Use |
|---|---|---|---|
| frame | #090909 | #f3f3f3 | page behind the shell, sidebar |
| app | #0d0d0d | #fafafa | main canvas |
| card | #141414 | #ffffff | cards, menus, dialogs |
| panel | #1c1c1c | #ececec | nested panels, headers |
| fill | white 6% | black 6% | buttons, chips, controls |

- NEVER invent a new gray.
- Dark mode: each higher layer is one step lighter. Light mode: use the table, and separate layers with a hairline or soft shadow.
- Separate a button from its background ONE way: a value step, or an alpha fill (6% rest, 9% hover, 12% pressed).
- NEVER stack value step + strong border + shadow on a control.

## Text and color
| Text | Dark | Light |
|---|---|---|
| primary | #fafafa | #070707 |
| secondary | #b4b4b4 | #545454 |
| quiet label | #8f8f8f | #717171 |

- Text on surfaces MUST be a solid color, never white or black with opacity.
- Primary buttons are inverse (near-black on light, near-white on dark).
- Color carries meaning only: blue #0057ff links/info/selection, green #53be70 saved, amber #e9ab2b warning, red #f13841 danger, violet #a78bfa special.
- Badge and state washes use the hue at 8–12% alpha. In dark mode, tone down bright chips.

## Borders and depth
- One hairline: 9% alpha. Dividers that must read: 19%. Focus: 40–50%.
- Hover changes fill only. NEVER change border width or color on hover.
- Dark mode depth: value steps, plus inset rim and top highlight on raised panels.
- Soft, wide shadows only on floating layers (menus, popovers, dialogs, shell).
- Light mode card shadows: 4–8% opacity.

## Radius
- 4px: kbd, tiny chips. 6px: inputs, tooltips. 10px: menus. 14px: cards, dialogs. 20px: shell, large groups.
- Buttons, tabs, segmented controls: 9999px.
- Nested corners MUST be concentric: `inner = max(0, outer - padding - border)`.
- Example: radius 24, padding 8, no border gives inner 16.
- Uneven padding: `border-radius: calc(R - padX) / calc(R - padY)`, each clamped at 0.
- Pills stay pills. Edge-to-edge images use `overflow: hidden` on the parent.

## Spacing and layout
- Use 4, 8, 12, 16, 20, 24, 32.
- Card padding 20. Input inset 12. Menu padding 4. Grid gap 16. Page gutter 24–32.
- Related items 8 apart, separate groups 24–32 apart.
- Do not cram to fit the first screen. Scrolling is fine.
- Shell: floating panel, 8px gutter, 20px radius. Content max about 1400px. Canvas and editor surfaces go edge to edge.

## Hierarchy and type
- Each card or row MUST have one hero: title, key number or image.
- Order: title (largest, semibold), key number or status (bold), meta (small, muted).
- Preferred font: IBM Plex Sans Arabic, for Arabic and Latin: `font-family: "IBM Plex Sans Arabic", system-ui, sans-serif`. Load weights 400, 500, 600.
- One sans family. Mono only for code and small counts. Max 6 sizes.
- Page title 22 medium, section 14 semibold, body 13–14, caption 12, count 10.
- Large headings: line-height 1.1–1.2. Letter-spacing -1% to -3% for Latin only. Arabic MUST stay at 0.
- Numbers, IDs and counts use tabular figures.

## Cards, images, empty states
- NEVER nest a card in a card. Use space or a divider.
- Visual lists: large full-width image on top, details below.
- Text on images needs a gradient to the surface color. No flat full-screen dim.
- Tables: header 28, rows 40, hairlines, 4% hover, no zebra stripes.
- First-run empty: icon, one line, one primary action.
- No results: repeat the query, suggest matches, offer a way out.

## Controls and feedback
- Buttons: 32px high (28–36 allowed). Default, hover, pressed `scale(0.98)`, disabled 50% opacity, loading if async.
- Primary: inverse with inset top highlight. Secondary: alpha fill. Ghost: fill on hover only.
- Icons match the text line height.
- Button icons sit right beside the label (8px gap), and both are centered as one group. NEVER pin the icon to the edge.
- Inputs: 32px high, 6px radius, inset rim (or fill only). Label, hint, error (red border AND message), disabled.
- Focus: 1px neutral gray outline, 1px offset. NEVER remove it without a replacement.
- Every action gets a response: copy shows a toast, save shows saving then saved, fetch shows a skeleton, error offers recovery.
- Explain with icons, states and grouping. If a control needs a paragraph, redesign it.
- If users truly differ (theme, density, grid or list), give them a switch.

## Motion
- Use it only to confirm an action or direct attention: 150–280ms, `cubic-bezier(0.22, 1, 0.36, 1)`.
- Canvas content never animates. MUST respect reduced motion and reduced transparency.

## Filters
- Key filters are visible chips. Others go in ONE sheet, not one page each.
- Show counts per option and on the apply button: "Show 41 homes".
- Ranges: slider plus number inputs, with a histogram if data exists. Minimums: 0, 1+, 2+, 3+.

## Mobile and navigation
- Touch targets MUST be at least 44px (the visual control may be smaller). Base text 17px on iOS.
- One job per screen. Each section scrolls one direction.
- Desktop: sidebar 240px, collapses to 64px. Top bar 40px.
- Mobile: bottom bar of 3–5 items with the main action broken out, or a full-page menu.
- Toolbars change with the task. Teach swipe gestures before relying on them.

## Multi-step flows
- Back and Continue sit in a fixed footer at the same position on every step.
- Long content scrolls above the footer.

## Done checklist
Check each item against the built screen. Tick only what you verified.

- [ ] One clear hero per card or row
- [ ] No merged surfaces in dark or light mode
- [ ] Hairlines consistent, hover changes fill only
- [ ] Nested corners calculated
- [ ] Spacing follows the scale
- [ ] All control states present
- [ ] Loading, empty and error states present
- [ ] Every action gives feedback
- [ ] Keyboard focus visible
- [ ] Works on mobile with 44px targets
- [ ] Reduced motion respected