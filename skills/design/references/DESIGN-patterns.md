# Design patterns for AI agents

Read only the section you need. `DESIGN.md` rules still apply.

## Auth step
Single column, 20–24px gaps, in this order:
1. Provider button: full-width pill, card fill, hairline. Logo and label form one centered group with an 8px gap (`display:flex; justify-content:center; align-items:center; gap:8px`). The logo comes before the label (on the right in RTL). NEVER pin the logo to the button edge.
2. "or" divider.
3. Email input: full-width, fill `#e7e7e7` (light), 6px radius, no border.
4. Primary button: full-width inverse pill.
5. Small centered legal text with underlined Terms and Privacy links. Use the real product name.
6. Secondary link: "Already have an account? Log in".

## Onboarding layout
- Desktop: two columns. Small screens: stacked.
- Left: card background, vertically centered. Heading 40–44px, subhead 14–16px (max 2 lines), then the auth stack. Left padding about 210px, scaling down.
- Right: `#e7e7e7` panel holding a near-black card with clear margin. Inside: bold headline (max 2 lines) and a visual that proves it.
- No signup progress indicator. No header or footer decoration on later steps. The Back/Continue bar stays.
- "About you" choices use one column on mobile.

## Inline loading pill
For short waits where the layout does not change.
- Horizontal `#e7e7e7` pill, width about 3–3.5 times height.
- 20–22px gray spinner ring on the left, then a row of small gray dots. No text inside.
- Give it an accessible label for screen readers.

## Comparison bar chart
For "without X / with X" on a dark card.
- Vertical bars, one draggable vertical divider. Left bars gray, right bars blue, same data.
- Pill handle, draggable and usable with arrow keys.
- Mono tags "WITHOUT ..." and "WITH ..." beside the handle, with chevrons.
- Faint dashed guides with axis numbers. One accent color only.
- SVG with two clip paths and one `setPosition()` function.
- If `bar-comparison-slider.html` exists in the project, start from it.

## Tinted category rows
For lists of distinct categories, not statuses.
- One hue per row. Icon and label use the exact same solid color.
- Row background: that hue at 8–15% alpha. Icon circle: same hue, slightly stronger.
- Full-width row, 20px radius, 8–12px between rows, even space around the circle.
- Bold label. 28–34px is allowed only in large pickers; scale down for dense lists.
- "Other" row uses grays. Keep the number of hues small.
- Check that label contrast passes on the wash.