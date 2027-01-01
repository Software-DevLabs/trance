#!/usr/bin/env python3
"""
Design-reconstruction analyzer, v4 — built on top of the v3 "measure" overlay.

v3 solved box detection and deduplication (surfaces vs. text). v4 adds a
structured-design-extraction layer on top of those same boxes:

  - stable element IDs + parent/child hierarchy (via containment)
  - per-element type classification (section/card/button/input/icon/text)
  - fill color, border color/width, corner radius, drop-shadow presence
  - typography: estimated font size, font weight (via stroke-width),
    line height, text color, text alignment relative to parent
  - padding (parent edge -> children bbox) and inter-sibling gaps
  - flex-row / flex-column / grid / stack guess for each container's
    children, with a confidence score
  - a confidence score on every single derived field, and `null` wherever
    the signal isn't there

HONEST LIMITATIONS (read before trusting a field blindly):
  - This is classical CV + OCR, not a trained UI-understanding model. It
    measures pixels; it does not know your design system.
  - `font_family` is always null. No raster heuristic reliably tells
    "Inter" from "Helvetica" from a rendered bitmap at UI sizes.
  - `font_weight` is a stroke-width-vs-height ratio, not a real weight
    value (400/600/700). Treat it as "looks bold" vs "looks regular",
    at a stated confidence.
  - Interactive states (hover/active/disabled/selected/toggled) are NOT
    detectable from one static screenshot — there's no second state to
    diff against. The `interaction` block says so explicitly instead of
    guessing; it is not silently omitted.
  - `margin` (space *outside* an element that belongs to the element
    itself, CSS box-model style) is not separable from "gap to the next
    sibling" in a flattened raster image. We report inter-sibling gaps
    and parent->child padding instead, and leave element-level margin
    null with a note, rather than inventing a split that isn't visible.
  - `icon` detection is a best-effort pass for small, roughly-square,
    edge-dense blobs that aren't already claimed as a flat surface or as
    OCR'd text. Multi-color glyphs (e.g. the Google "G" logo) are
    genuinely hard for classical CV; they may be boxed with low
    confidence rather than perfectly classified.
  - Every color/radius/shadow value is a *measurement off this one
    bitmap* (anti-aliasing, compression artifacts, and font rendering
    all add noise) — not a guarantee of the original design tool's
    source values.
"""

import sys
import json
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

try:
    import pytesseract
    from pytesseract import Output
    HAVE_OCR = True
except Exception:
    HAVE_OCR = False

SRC = sys.argv[1] if len(sys.argv) > 1 else "source.png"
OUT_IMG = sys.argv[2] if len(sys.argv) > 2 else "measured.png"
JSON_OUT = sys.argv[3] if len(sys.argv) > 3 else "design.json"

CYAN = (12, 227, 255)
PINK = (255, 0, 153)
GREEN = (80, 230, 120)
WHITE = (255, 255, 255)
DARK_BG = (20, 20, 20)

try:
    FONT = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf", 11)
    FONT_BOLD = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf", 11)
except Exception:
    FONT = ImageFont.load_default()
    FONT_BOLD = FONT


# ================================================================== geometry
def iou(a, b):
    ax, ay, aw, ah = a; bx, by, bw, bh = b
    ix1, iy1 = max(ax, bx), max(ay, by)
    ix2, iy2 = min(ax + aw, bx + bw), min(ay + ah, by + bh)
    iw, ih = max(0, ix2 - ix1), max(0, iy2 - iy1)
    inter = iw * ih
    union = aw * ah + bw * bh - inter
    return inter / union if union else 0


def contains_ratio(outer, inner):
    """Fraction of `inner`'s area that lies inside `outer`."""
    ox, oy, ow, oh = outer; ix, iy, iw, ih = inner
    ix1, iy1 = max(ox, ix), max(oy, iy)
    ix2, iy2 = min(ox + ow, ix + iw), min(oy + oh, iy + ih)
    iw2, ih2 = max(0, ix2 - ix1), max(0, iy2 - iy1)
    inter = iw2 * ih2
    inner_area = iw * ih
    return inter / inner_area if inner_area else 0


def dedupe_same_kind(boxes, iou_thresh=0.75, contain_thresh=0.9, area_ratio_thresh=0.85):
    boxes = sorted(boxes, key=lambda b: b[2] * b[3], reverse=True)
    kept = []
    for b in boxes:
        ba = b[2] * b[3]
        drop = False
        for k in kept:
            ka = k[2] * k[3]
            if iou(b, k) > iou_thresh:
                drop = True
                break
            if contains_ratio(k, b) > contain_thresh and ba / ka > area_ratio_thresh:
                drop = True
                break
        if not drop:
            kept.append(b)
    return kept


def global_dedupe(surfaces, texts, iou_thresh=0.45, contain_thresh=0.85, area_ratio_thresh=0.7):
    """Surfaces are pixel-fill-accurate, so on any conflict a text box loses
    to an overlapping surface box. Two conflicting surfaces keep the larger
    one. Non-conflicting nesting (a paragraph inside a big card) is left
    alone regardless of category."""
    tagged = [("surface", b) for b in surfaces] + [("text", b) for b in texts]
    tagged.sort(key=lambda t: (t[0] != "surface", -(t[1][2] * t[1][3])))

    kept = []
    for kind, b in tagged:
        ba = b[2] * b[3]
        conflict = False
        for kkind, k in kept:
            ka = k[2] * k[3]
            area_ratio = (ba / ka) if ka else 0
            # Both rules require a real AREA-ratio match, not just overlap:
            # a label snugly filling most of a button (area ratio ~0.45)
            # is legitimate nesting, not the same physical element seen
            # twice — only gate the IoU check on area ratio too, or a
            # tightly-padded child gets mistaken for a near-duplicate of
            # its own parent and silently dropped.
            if iou(b, k) > iou_thresh and area_ratio > area_ratio_thresh:
                conflict = True
                break
            if contains_ratio(k, b) > contain_thresh and area_ratio > area_ratio_thresh:
                conflict = True
                break
        if not conflict:
            kept.append((kind, b))

    out_surfaces = [b for kind, b in kept if kind == "surface"]
    out_texts = [b for kind, b in kept if kind == "text"]
    return out_surfaces, out_texts


# ================================================================ surfaces()
def required_fill_ratio(area_frac):
    """Big surfaces are allowed a lower fill ratio than small ones (see
    module docstring in v3 for the full rationale); interpolated curve
    between a strict small-blob ratio and a lenient full-panel ratio."""
    if area_frac >= 0.03:
        return 0.45
    if area_frac <= 0.004:
        return 0.78
    t = (area_frac - 0.004) / (0.03 - 0.004)
    return 0.78 + t * (0.45 - 0.78)


def surface_boxes(bgr, gray, canvas_area, step=18, min_area_frac=0.0022,
                   open_ksize=3, close_ksize=3):
    q = (bgr.astype(np.int32) // step) * step
    key = (q[:, :, 0] << 16) | (q[:, :, 1] << 8) | q[:, :, 2]
    vals, counts = np.unique(key, return_counts=True)
    candidates = vals[counts > canvas_area * min_area_frac]

    k_open = cv2.getStructuringElement(cv2.MORPH_RECT, (open_ksize, open_ksize))
    k_close = cv2.getStructuringElement(cv2.MORPH_RECT, (close_ksize, close_ksize))

    boxes = []
    for k in candidates:
        mask = (key == k).astype(np.uint8)
        if open_ksize > 0:
            mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, k_open)
        if close_ksize > 0:
            mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, k_close)
        num, labels, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=4)
        for i in range(1, num):
            x, y, w, h, area = stats[i]
            if area < canvas_area * min_area_frac:
                continue
            if w < 24 or h < 24:
                continue
            fill_ratio = area / float(w * h)
            if fill_ratio < required_fill_ratio(area / canvas_area):
                continue
            if w > 0.995 * bgr.shape[1] and h > 0.995 * bgr.shape[0]:
                continue
            boxes.append((int(x), int(y), int(w), int(h)))
    return dedupe_same_kind(boxes, iou_thresh=0.8, contain_thresh=0.95, area_ratio_thresh=0.9)


# ============================================================== text_boxes()
def edge_density(raw_edges, box):
    x, y, w, h = box
    region = raw_edges[y:y + h, x:x + w]
    if region.size == 0:
        return 0.0
    return float(np.count_nonzero(region)) / region.size


def text_boxes_contours(gray, canvas_area, density_min=0.045):
    raw_edges = cv2.Canny(gray, 30, 100)
    k_line = cv2.getStructuringElement(cv2.MORPH_RECT, (26, 3))
    line_mask = cv2.dilate(raw_edges, k_line, iterations=1)
    line_mask = cv2.morphologyEx(line_mask, cv2.MORPH_CLOSE, k_line, iterations=1)
    k_para = cv2.getStructuringElement(cv2.MORPH_RECT, (1, 9))
    para_mask = cv2.morphologyEx(line_mask, cv2.MORPH_CLOSE, k_para, iterations=1)

    contours, _ = cv2.findContours(para_mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    boxes = []
    for c in contours:
        x, y, w, h = cv2.boundingRect(c)
        area = w * h
        if area < 220 or area > canvas_area * 0.3:
            continue
        if w < 10 or h < 9:
            continue
        box = (x, y, w, h)
        if edge_density(raw_edges, box) < density_min:
            continue
        boxes.append(box)
    return dedupe_same_kind(boxes, iou_thresh=0.7, contain_thresh=0.9, area_ratio_thresh=0.8)


def remove_underlines(bgr, max_height=3, min_width=14):
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    _, binary = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    k = cv2.getStructuringElement(cv2.MORPH_RECT, (25, 1))
    lines = cv2.morphologyEx(binary, cv2.MORPH_OPEN, k, iterations=1)
    contours, _ = cv2.findContours(lines, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    out = bgr.copy()
    for c in contours:
        x, y, w, h = cv2.boundingRect(c)
        if h <= max_height and w >= min_width:
            sample_y = max(0, y - 3)
            fill = tuple(int(v) for v in bgr[sample_y, max(0, x):x + 1][0]) if w > 0 else (255, 255, 255)
            y0, y1 = max(0, y - 1), min(bgr.shape[0], y + h + 1)
            out[y0:y1, x:x + w] = fill
    return out


class UnionFind:
    def __init__(self, n):
        self.p = list(range(n))

    def find(self, a):
        while self.p[a] != a:
            self.p[a] = self.p[self.p[a]]
            a = self.p[a]
        return a

    def union(self, a, b):
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.p[ra] = rb


def _ocr_words(rgb, conf_min):
    data = pytesseract.image_to_data(rgb, output_type=Output.DICT, config="--psm 11")
    words = []
    n = len(data["text"])
    for i in range(n):
        txt = data["text"][i].strip()
        conf = int(float(data["conf"][i])) if data["conf"][i] not in ("-1", "", None) else -1
        if not txt or conf < conf_min:
            continue
        x, y, w, h = data["left"][i], data["top"][i], data["width"][i], data["height"][i]
        if w < 2 or h < 4:
            continue
        words.append((x, y, w, h))
    return words


def text_boxes_ocr(bgr, canvas_area, conf_min=28, line_gap_merge=14, word_gap_max=50):
    clean = remove_underlines(bgr)
    rgb = cv2.cvtColor(clean, cv2.COLOR_BGR2RGB)
    # Tesseract's confidence drops hard on light-colored link text and on
    # light-on-dark UI (white label on a filled black button). Running OCR
    # a second time on the photographic negative and merging surviving
    # words (deduped by position) catches both without a second detector.
    inv_rgb = cv2.bitwise_not(rgb)
    words = _ocr_words(rgb, conf_min)
    for w in _ocr_words(inv_rgb, conf_min):
        if not any(iou(w, w2) > 0.5 for w2 in words):
            words.append(w)

    uf = UnionFind(len(words))
    for i in range(len(words)):
        ax, ay, aw, ah = words[i]
        for j in range(i + 1, len(words)):
            bx, by, bw, bh = words[j]
            y_overlap = min(ay + ah, by + bh) - max(ay, by)
            if y_overlap < 0.5 * min(ah, bh):
                continue
            gap = max(ax, bx) - min(ax + aw, bx + bw)
            if gap <= word_gap_max:
                uf.union(i, j)

    groups = {}
    for i, b in enumerate(words):
        groups.setdefault(uf.find(i), []).append(b)

    line_boxes = []
    for group in groups.values():
        xs1 = min(b[0] for b in group); ys1 = min(b[1] for b in group)
        xs2 = max(b[0] + b[2] for b in group); ys2 = max(b[1] + b[3] for b in group)
        line_boxes.append((xs1, ys1, xs2 - xs1, ys2 - ys1))

    def merge_pass(boxes, can_merge):
        boxes = sorted(boxes, key=lambda b: (b[1], b[0]))
        out = []
        changed = True
        while changed:
            changed = False
            out = []
            used = [False] * len(boxes)
            for i, b in enumerate(boxes):
                if used[i]:
                    continue
                cur = b
                for j in range(i + 1, len(boxes)):
                    if used[j]:
                        continue
                    if can_merge(cur, boxes[j]):
                        x, y, w, h = cur
                        x2, y2, w2, h2 = boxes[j]
                        nx, ny = min(x, x2), min(y, y2)
                        nx2, ny2 = max(x + w, x2 + w2), max(y + h, y2 + h2)
                        cur = (nx, ny, nx2 - nx, ny2 - ny)
                        used[j] = True
                        changed = True
                out.append(cur)
            boxes = out
        return boxes

    def same_line(a, b):
        ax, ay, aw, ah = a; bx, by, bw, bh = b
        y_overlap = min(ay + ah, by + bh) - max(ay, by)
        if y_overlap < 0.5 * min(ah, bh):
            return False
        gap = max(ax, bx) - min(ax + aw, bx + bw)
        return gap <= 24

    line_boxes = merge_pass(line_boxes, same_line)

    def same_paragraph(a, b):
        ax, ay, aw, ah = a; bx, by, bw, bh = b
        top, bot = (a, b) if ay <= by else (b, a)
        tx, ty, tw, th = top; bx2, by2, bw2, bh2 = bot
        gap = by2 - (ty + th)
        if not (-8 <= gap <= line_gap_merge):
            return False
        x_overlap = min(tx + tw, bx2 + bw2) - max(tx, bx2)
        if x_overlap <= 0.3 * min(tw, bw2):
            return False
        ratio = max(th, bh2) / max(1, min(th, bh2))
        return ratio <= 1.6

    merged = merge_pass(line_boxes, same_paragraph)

    # Pass 3 — same-row stitch: a run of differently-styled text on one
    # visual line (plain text + a colored/underlined link, e.g. "...agree
    # to X's Terms of Service and Privacy Policy.") can still come back as
    # two separate fragments even after passes 1-2, because Tesseract's own
    # internal layout analysis splits blocks by style and the low-confidence
    # words at the style boundary get dropped, leaving an apparent gap
    # bigger than word_gap_max. This pass is deliberately looser (bigger
    # gap, coarser height-ratio tolerance) and runs last, only on whatever
    # same_line/same_paragraph couldn't already explain.
    def same_row_loose(a, b):
        ax, ay, aw, ah = a; bx, by, bw, bh = b
        y_overlap = min(ay + ah, by + bh) - max(ay, by)
        if y_overlap < 0.4 * min(ah, bh):
            return False
        gap = max(ax, bx) - min(ax + aw, bx + bw)
        if gap > 90:
            return False
        ratio = max(ah, bh) / max(1, min(ah, bh))
        return ratio <= 2.6

    merged = merge_pass(merged, same_row_loose)

    return dedupe_same_kind(merged, iou_thresh=0.7, contain_thresh=0.9, area_ratio_thresh=0.8)


def text_boxes(bgr, gray, canvas_area):
    if HAVE_OCR:
        try:
            return text_boxes_ocr(bgr, canvas_area)
        except Exception:
            pass
    return text_boxes_contours(gray, canvas_area)


# ============================================================= bordered_boxes()
def bordered_boxes(gray, canvas_area, min_w=32, min_h=20, max_h_frac=0.55):
    """
    Finds thin-bordered rectangles (outline buttons, input fields, bordered
    cards) whose FILL color matches the surrounding page background. These
    are invisible to surface_boxes(), which can only separate a region from
    its surroundings when the COLOR differs — a white "Continue with
    Google" button on a white page never forms its own connected component
    there, border or no border.

    Instead this traces the border strokes themselves: Hough line segments
    are bucketed into near-horizontal / near-vertical, collinear segments
    are merged, then any matching (top, bottom, left, right) quadruple
    whose four sides roughly close a rectangle becomes a candidate. Each
    candidate is re-confirmed by checking that real Canny edge pixels
    actually run along all four of its sides at a high coverage ratio —
    this is what rejects spurious line-pair combinations (e.g. two
    unrelated horizontal rules that happen to be vertically aligned with
    two unrelated verticals) rather than trusting the Hough geometry alone.
    """
    edges = cv2.Canny(gray, 25, 90)
    lines = cv2.HoughLinesP(edges, 1, np.pi / 180, threshold=22,
                             minLineLength=18, maxLineGap=4)
    if lines is None:
        return []
    H, W = gray.shape[:2]
    lines = lines.reshape(-1, 4)

    horiz, vert = [], []
    for l in lines:
        x1, y1, x2, y2 = [int(v) for v in l]
        dx, dy = x2 - x1, y2 - y1
        length = (dx * dx + dy * dy) ** 0.5
        if length < 16:
            continue
        angle = abs(np.degrees(np.arctan2(dy, dx)))
        if angle < 6 or angle > 174:
            horiz.append(((y1 + y2) / 2.0, min(x1, x2), max(x1, x2)))
        elif 84 < angle < 96:
            vert.append(((x1 + x2) / 2.0, min(y1, y2), max(y1, y2)))

    def merge_1d(items, pos_tol=3):
        """Merge collinear segments that share ~the same cross-axis
        position and overlap (or nearly touch) along their own axis."""
        items = sorted(items, key=lambda t: (round(t[0] / pos_tol), t[1]))
        merged = []
        for pos, a, b in items:
            placed = False
            for i, (mpos, ma, mb) in enumerate(merged):
                if abs(pos - mpos) <= pos_tol and a <= mb + 6 and b >= ma - 6:
                    merged[i] = ((mpos + pos) / 2.0, min(ma, a), max(mb, b))
                    placed = True
                    break
            if not placed:
                merged.append((pos, a, b))
        return merged

    horiz = merge_1d(horiz)
    vert = merge_1d(vert)

    def side_coverage(pos, a, b, axis, tol=2):
        best = 0.0
        for off in range(-tol, tol + 1):
            if axis == "h":
                yy = int(round(pos)) + off
                if yy < 0 or yy >= H:
                    continue
                row = edges[yy, int(a):int(b)]
                cov = np.count_nonzero(row) / max(1, row.size)
            else:
                xx = int(round(pos)) + off
                if xx < 0 or xx >= W:
                    continue
                col = edges[int(a):int(b), xx]
                cov = np.count_nonzero(col) / max(1, col.size)
            best = max(best, cov)
        return best

    boxes = []
    for (ya, xa0, xa1) in horiz:
        for (yb, xb0, xb1) in horiz:
            h = yb - ya
            if h <= min_h or h > H * max_h_frac:
                continue
            span = max(xa1 - xa0, xb1 - xb0)
            if span < min_w:
                continue
            overlap = min(xa1, xb1) - max(xa0, xb0)
            if overlap < 0.75 * span:
                continue
            x0, x1 = (xa0 + xb0) / 2.0, (xa1 + xb1) / 2.0
            w = x1 - x0
            if w < min_w:
                continue
            left_ok = any(abs(vx - x0) <= 6 and vy0 <= ya + 6 and vy1 >= yb - 6
                          for vx, vy0, vy1 in vert)
            right_ok = any(abs(vx - x1) <= 6 and vy0 <= ya + 6 and vy1 >= yb - 6
                           for vx, vy0, vy1 in vert)
            cov_top = side_coverage(ya, x0, x1, "h")
            cov_bot = side_coverage(yb, x0, x1, "h")
            if left_ok and right_ok:
                # straight-sided rectangle: confirm with the vertical sides too
                cov_left = side_coverage(x0, ya, yb, "v")
                cov_right = side_coverage(x1, ya, yb, "v")
                cov = [cov_top, cov_bot, cov_left, cov_right]
                if min(cov) < 0.35 or (sum(cov) / 4.0) < 0.55:
                    continue
            else:
                # No straight vertical edge found — the classic case is a
                # full stadium/pill control (radius == height/2), where the
                # "sides" are pure semicircle and never form a Hough line at
                # all. A naive accept-on-horizontal-match-alone here is a
                # false-positive magnet: two unrelated, vertically-stacked
                # controls that merely share the same left/right x (common
                # in any single-column form) would satisfy a high x-overlap
                # too, with nothing actually connecting their top/bottom
                # edges. The real discriminator: for a true pill, the curve
                # passes through x == x0 (and x == x1) exactly at the
                # vertical MIDPOINT between ya and yb (geometry of a
                # semicircle of radius (yb-ya)/2) — so a genuine edge pixel
                # must exist there. A blank gap between two separate
                # controls has nothing at that exact spot.
                overlap_ratio = overlap / max(1.0, span)
                if overlap_ratio < 0.92 or h > 70 or min(cov_top, cov_bot) < 0.5:
                    continue

                # The detected horizontal segments rarely reach all the way
                # into the curve (Hough stops once the line bends away from
                # straight), so the true corner sits some margin beyond our
                # x0/x1 estimate, not exactly at it — search a band scaled
                # to the candidate height (≈ a plausible corner radius)
                # rather than a fixed few pixels.
                reach = max(10, int(h * 0.7))

                def pill_side_confirmed(px, toward_left):
                    mid = int(round((ya + yb) / 2.0))
                    lo = int(px) - (reach if toward_left else 6)
                    hi = int(px) + (6 if toward_left else reach)
                    lo, hi = max(0, lo), min(W, hi + 1)
                    for dy in range(-6, 7):
                        yy = mid + dy
                        if 0 <= yy < H and np.any(edges[yy, lo:hi]):
                            return True
                    return False

                if not (pill_side_confirmed(x0, toward_left=True) or pill_side_confirmed(x1, toward_left=False)):
                    continue
            boxes.append((int(x0), int(ya), int(w), int(h)))

    return dedupe_same_kind(boxes, iou_thresh=0.6, contain_thresh=0.85, area_ratio_thresh=0.75)


# ================================================================ icon_boxes()
def icon_boxes(gray, raw_edges, claimed, min_side=10, max_side=56, density_min=0.12):
    """Best-effort pass for small, roughly-square, edge-dense blobs that are
    neither a flat-color surface nor OCR'd text. See module docstring:
    multi-color icon glyphs are a genuinely hard case for classical CV, so
    these come back at a capped, modest confidence rather than a confident
    classification."""
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    mask = cv2.dilate(raw_edges, k, iterations=1)
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

    def overlaps_claimed(box):
        return any(iou(box, c) > 0.2 or contains_ratio(c, box) > 0.6 for c in claimed)

    out = []
    for c in contours:
        x, y, w, h = cv2.boundingRect(c)
        if w < min_side or h < min_side or w > max_side or h > max_side:
            continue
        aspect = w / float(h)
        if aspect < 0.45 or aspect > 2.2:
            continue
        box = (int(x), int(y), int(w), int(h))
        if edge_density(raw_edges, box) < density_min:
            continue
        if overlaps_claimed(box):
            continue
        out.append(box)
    return dedupe_same_kind(out, iou_thresh=0.6, contain_thresh=0.85, area_ratio_thresh=0.8)


# ========================================================== color / style
def bgr_to_hex(bgr):
    b, g, r = [int(round(v)) for v in bgr]
    return "#{:02x}{:02x}{:02x}".format(r, g, b)


def color_patch(bgr_mean, confidence):
    b, g, r = [float(v) for v in bgr_mean]
    return {"hex": bgr_to_hex((b, g, r)), "rgb": [round(r), round(g), round(b)]}, round(confidence, 2)


def sample_fill_color(bgr, box, inset_frac=0.22):
    """Median color of an inset interior region (avoids border/shadow
    pixels contaminating the read). Confidence is driven by how uniform
    that interior actually is (low std == a real flat fill)."""
    x, y, w, h = box
    ix = max(1, int(w * inset_frac))
    iy = max(1, int(h * inset_frac))
    x0, y0 = min(x + ix, bgr.shape[1] - 1), min(y + iy, bgr.shape[0] - 1)
    x1, y1 = max(x0 + 1, min(x + w - ix, bgr.shape[1])), max(y0 + 1, min(y + h - iy, bgr.shape[0]))
    region = bgr[y0:y1, x0:x1].reshape(-1, 3)
    if region.size == 0:
        return None, 0.0
    med = np.median(region, axis=0)
    std = float(np.mean(np.std(region, axis=0)))
    confidence = max(0.15, min(0.95, 1.0 - std / 60.0))
    patch, conf = color_patch(med, confidence)
    return patch, conf


def detect_border(bgr, box, fill_med, ring=3):
    """Compares a thin ring just inside the box edge to the already-known
    interior fill color. A border only gets reported if that ring is
    consistently and substantially different from the interior — anything
    weaker is left null rather than guessed."""
    x, y, w, h = box
    if w <= 2 * ring + 2 or h <= 2 * ring + 2 or fill_med is None:
        return None, None, 0.0
    x0, y0, x1, y1 = x, y, x + w, y + h
    top = bgr[y0:y0 + ring, x0:x1].reshape(-1, 3)
    bot = bgr[y1 - ring:y1, x0:x1].reshape(-1, 3)
    left = bgr[y0:y1, x0:x0 + ring].reshape(-1, 3)
    right = bgr[y0:y1, x1 - ring:x1].reshape(-1, 3)
    ring_px = np.concatenate([top, bot, left, right], axis=0)
    if ring_px.size == 0:
        return None, None, 0.0
    ring_med = np.median(ring_px, axis=0)
    fill_bgr = np.array([fill_med["rgb"][2], fill_med["rgb"][1], fill_med["rgb"][0]], dtype=np.float32)
    diff = float(np.linalg.norm(ring_med - fill_bgr))
    if diff < 18:
        return None, None, 0.0
    ring_std = float(np.mean(np.std(ring_px, axis=0)))
    confidence = max(0.2, min(0.85, (diff - 18) / 60.0)) * max(0.4, 1.0 - ring_std / 80.0)
    patch, _ = color_patch(ring_med, confidence)
    # crude width estimate: how many px deep (1..6) the ring color persists
    width_px = None
    for depth in range(1, 7):
        if y0 + depth >= y1 or x0 + depth >= x1:
            break
        probe = bgr[y0 + depth, x0:x0 + 1][0].astype(np.float32)
        if float(np.linalg.norm(probe - fill_bgr)) < diff * 0.4:
            width_px = depth
            break
    return patch, width_px, round(confidence, 2)


def detect_corner_radius(bgr, box, fill_med, tol=32, max_r=28):
    """Walks each corner diagonally in a mask of 'close to this element's
    fill color' and finds where that mask stops — i.e. where the rounded
    corner has been cut away by the background. Reports null instead of 0
    when the four corners disagree (sharp vs. rounded isn't consistent,
    so the measurement isn't trustworthy)."""
    if fill_med is None:
        return None, 0.0
    x, y, w, h = box
    fill_bgr = np.array([fill_med["rgb"][2], fill_med["rgb"][1], fill_med["rgb"][0]], dtype=np.float32)
    H, W = bgr.shape[:2]

    def corner_radius_at(cx, cy, dx, dy):
        r = 0
        for k in range(1, max_r + 1):
            px, py = cx + dx * k, cy + dy * k
            if px < 0 or py < 0 or px >= W or py >= H:
                break
            val = bgr[py, px].astype(np.float32)
            if float(np.linalg.norm(val - fill_bgr)) > tol:
                r = k
                break
        return r

    if w < 2 * max_r or h < 2 * max_r:
        max_r = max(2, min(w, h) // 2 - 1)

    corners = [
        corner_radius_at(x, y, 1, 1),
        corner_radius_at(x + w - 1, y, -1, 1),
        corner_radius_at(x, y + h - 1, 1, -1),
        corner_radius_at(x + w - 1, y + h - 1, -1, -1),
    ]
    nonzero = [c for c in corners if c > 0]
    if not nonzero:
        return 0, 0.6  # consistent sharp corners -> radius 0 at moderate confidence
    spread = (max(corners) - min(corners))
    med = float(np.median(corners))
    confidence = max(0.15, min(0.8, 1.0 - spread / max(1.0, med + 4)))
    return round(med, 1), round(confidence, 2)


def detect_shadow(bgr, box, canvas_shape, band=8):
    """Compares a thin band just outside the box's bottom/right edge
    (where a conventional drop-shadow falls) against a same-size band
    outside the top/left edge. A systematic darkening below/right only is
    reported as a shadow; symmetric darkening (e.g. the box just sits on a
    uniformly darker area) is not."""
    x, y, w, h = box
    H, W = canvas_shape[:2]
    y1, x1 = y + h, x + w

    def band_mean(y0, y1, x0, x1):
        y0, x0 = max(0, y0), max(0, x0)
        y1c, x1c = min(H, y1), min(W, x1)
        if y1c <= y0 or x1c <= x0:
            return None
        return float(np.mean(bgr[y0:y1c, x0:x1c]))

    bottom = band_mean(y1, y1 + band, x, x1)
    top = band_mean(y - band, y, x, x1)
    right = band_mean(y, y1, x1, x1 + band)
    left = band_mean(y, y1, x - band, x)

    if None in (bottom, top, right, left):
        return None, 0.0
    darker_bottom = top - bottom
    darker_right = left - right
    score = max(darker_bottom, darker_right)
    if score > 6:
        return True, round(max(0.2, min(0.75, score / 30.0)), 2)
    if score < -4:
        return False, round(max(0.2, min(0.6, -score / 30.0)), 2)
    return False, 0.3


# ============================================================= typography
def stroke_width_and_color(bgr, box):
    """Otsu-binarizes the crop (polarity auto-chosen so the glyph strokes
    are foreground), then uses a distance transform on the stroke skeleton
    region as a stroke-width estimate (classic stroke-width-transform style
    reasoning, simplified). Returns (stroke_px, ink_color, bg_color)."""
    x, y, w, h = box
    crop = bgr[y:y + h, x:x + w]
    if crop.size == 0:
        return None, None, None
    gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
    _, bw = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    ink_is_white = np.count_nonzero(bw) > bw.size / 2  # bigger region = background
    ink_mask = (bw == 0) if ink_is_white else (bw == 255)
    ink_mask_u8 = ink_mask.astype(np.uint8)
    if np.count_nonzero(ink_mask_u8) < 4:
        return None, None, None
    dist = cv2.distanceTransform(ink_mask_u8, cv2.DIST_L2, 3)
    nz = dist[dist > 0]
    stroke_px = float(np.mean(nz) * 2.0) if nz.size else None

    ink_px = crop[ink_mask]
    bg_px = crop[~ink_mask]
    ink_color = np.median(ink_px, axis=0) if ink_px.size else None
    bg_color = np.median(bg_px, axis=0) if bg_px.size else None
    return stroke_px, ink_color, bg_color


def estimate_line_height(bgr, box):
    """Re-OCRs just this crop to recover individual line tops (lost once
    lines are merged into one paragraph box upstream) and returns the
    median line-to-line pitch. Null if there's only one line."""
    if not HAVE_OCR:
        return None
    x, y, w, h = box
    crop = bgr[y:y + h, x:x + w]
    if crop.size == 0:
        return None
    try:
        data = pytesseract.image_to_data(cv2.cvtColor(crop, cv2.COLOR_BGR2RGB),
                                          output_type=Output.DICT, config="--psm 6")
    except Exception:
        return None
    tops = {}
    n = len(data["text"])
    for i in range(n):
        if not data["text"][i].strip():
            continue
        key = (data["block_num"][i], data["par_num"][i], data["line_num"][i])
        tops.setdefault(key, []).append(data["top"][i])
    line_tops = sorted(min(v) for v in tops.values())
    if len(line_tops) < 2:
        return None
    pitches = [b - a for a, b in zip(line_tops, line_tops[1:]) if b - a > 2]
    if not pitches:
        return None
    return round(float(np.median(pitches)), 1)


def text_align_relative(box, parent_box, tol=8):
    if parent_box is None:
        return None
    bx, by, bw, bh = box
    px, py, pw, ph = parent_box
    left_gap = bx - px
    right_gap = (px + pw) - (bx + bw)
    if abs(left_gap - right_gap) <= tol:
        return "center"
    if left_gap <= tol:
        return "left"
    if right_gap <= tol:
        return "right"
    return "left" if left_gap < right_gap else None


# ================================================================ hierarchy
def build_hierarchy(boxes):
    """Parent = smallest other box that (almost) fully contains this one
    and is meaningfully larger. Returns a parent-index list, -1 = root
    (direct child of the canvas)."""
    n = len(boxes)
    parent = [-1] * n
    for i in range(n):
        bi = boxes[i]
        area_i = bi[2] * bi[3]
        best_j, best_area = -1, None
        for j in range(n):
            if i == j:
                continue
            bj = boxes[j]
            area_j = bj[2] * bj[3]
            if area_j <= area_i * 1.05:
                continue
            if contains_ratio(bj, bi) >= 0.92:
                if best_area is None or area_j < best_area:
                    best_area, best_j = area_j, j
        parent[i] = best_j
    return parent


def children_layout(parent_box, child_boxes, tol=6):
    """Row / column / grid / stack guess for one parent's direct children,
    plus a uniform-gap read when the gaps are actually consistent."""
    if len(child_boxes) < 2:
        return None
    centers_y = [b[1] + b[3] / 2 for b in child_boxes]
    centers_x = [b[0] + b[2] / 2 for b in child_boxes]
    lefts = sorted(b[0] for b in child_boxes)
    tops = sorted(b[1] for b in child_boxes)

    row_aligned = (max(centers_y) - min(centers_y)) <= tol * 2
    col_aligned = (max(centers_x) - min(centers_x)) <= tol * 2

    def gap_stats(sorted_edges, sizes_in_order):
        gaps = []
        items = sorted(zip(sorted_edges, sizes_in_order), key=lambda t: t[0])
        for (pos_a, size_a), (pos_b, _) in zip(items, items[1:]):
            gaps.append(pos_b - (pos_a + size_a))
        return gaps

    if row_aligned and not col_aligned:
        ordered = sorted(child_boxes, key=lambda b: b[0])
        gaps = [b2[0] - (b1[0] + b1[2]) for b1, b2 in zip(ordered, ordered[1:])]
        uniform = bool(gaps) and (np.std(gaps) < max(4, 0.25 * np.mean(np.abs(gaps) + 1e-6))) and min(gaps) >= -2
        return {
            "display": "flex-row",
            "confidence": 0.65,
            "gap_px": round(float(np.median(gaps)), 1) if uniform and gaps else None,
            "align": "center",
        }
    if col_aligned and not row_aligned:
        ordered = sorted(child_boxes, key=lambda b: b[1])
        gaps = [b2[1] - (b1[1] + b1[3]) for b1, b2 in zip(ordered, ordered[1:])]
        uniform = bool(gaps) and (np.std(gaps) < max(4, 0.25 * np.mean(np.abs(gaps) + 1e-6))) and min(gaps) >= -2
        return {
            "display": "flex-column",
            "confidence": 0.6,
            "gap_px": round(float(np.median(gaps)), 1) if uniform and gaps else None,
            "align": "center",
        }
    # crude grid check: distinct x-starts and y-starts both repeat (>=2x2)
    uniq_x = sorted(set(round(v / 8) * 8 for v in lefts))
    uniq_y = sorted(set(round(v / 8) * 8 for v in tops))
    if len(uniq_x) >= 2 and len(uniq_y) >= 2 and len(uniq_x) * len(uniq_y) >= len(child_boxes):
        return {"display": "grid", "confidence": 0.35, "gap_px": None, "align": None}
    return {"display": "stack", "confidence": 0.3, "gap_px": None, "align": None}


def padding_for(parent_box, child_boxes):
    if not child_boxes:
        return None, 0.0
    px, py, pw, ph = parent_box
    x0 = min(b[0] for b in child_boxes)
    y0 = min(b[1] for b in child_boxes)
    x1 = max(b[0] + b[2] for b in child_boxes)
    y1 = max(b[1] + b[3] for b in child_boxes)
    pad = {
        "top": round(y0 - py, 1),
        "right": round((px + pw) - x1, 1),
        "bottom": round((py + ph) - y1, 1),
        "left": round(x0 - px, 1),
    }
    if any(v < 0 for v in pad.values()):
        return None, 0.0
    return pad, 0.55


# ================================================================ classify
def classify_type(box, canvas_area, child_boxes, fill_conf, border_info, radius,
                   ocr_text, is_icon_candidate, combined_child_text):
    x, y, w, h = box
    area = w * h
    area_frac = area / canvas_area
    radius_val, radius_conf = radius
    has_children = bool(child_boxes)

    if is_icon_candidate:
        return "icon", 0.4

    if ocr_text is not None:
        # this box IS itself a text run (not a container around one)
        txt = ocr_text.strip()
        word_count = len(txt.split())
        has_border = border_info[0] is not None
        filled_pill = bool(fill_conf) and fill_conf > 0.5 and area_frac < 0.08
        if 40 <= h <= 72 and word_count <= 4 and (has_border or filled_pill):
            return "button", 0.45
        return "text", 0.55 if word_count <= 14 else 0.4

    if area_frac > 0.2:
        return "section", 0.5

    if combined_child_text is not None and child_boxes:
        # Same height/word-count range fits both a button ("Continue with
        # Google") and a text input ("Enter Email address"). Centering
        # distinguishes them: a button's label sits centered in the pill; a
        # field's placeholder/value hugs the left edge with slack on the
        # right.
        cx0 = min(cb[0] for cb in child_boxes)
        cx1 = max(cb[0] + cb[2] for cb in child_boxes)
        left_pad = cx0 - x
        right_pad = (x + w) - cx1
        centered = abs(left_pad - right_pad) <= max(10, 0.15 * w)
        wide = w / max(1, h) > 4.5
        word_count = len(combined_child_text.split())
        if h <= 76 and word_count <= 6 and centered:
            return "button", 0.45
        if h <= 64 and wide and not centered:
            return "input", 0.4
        if h <= 76 and word_count <= 8:
            return "button", 0.35

    if 30 <= h <= 60 and (radius_val or 0) > 2 and not has_children:
        return "button", 0.35
    if 28 <= h <= 56 and border_info[0] is not None and not has_children:
        return "input", 0.35
    if has_children:
        return "card", 0.4
    return "surface", 0.3


# =================================================================== draw
def text_size(draw, text, font):
    bb = draw.textbbox((0, 0), text, font=font)
    return bb[2] - bb[0], bb[3] - bb[1]


placed_chips = []


def draw_chip(draw, x, y, text, font=FONT, fg=DARK_BG, bg=CYAN, anchor="la", avoid=True):
    tw, th = text_size(draw, text, font)
    pad_x, pad_y = 4, 2
    w, h = tw + pad_x * 2, th + pad_y * 2
    if anchor == "la":
        bx, by = x, y
    elif anchor == "ra":
        bx, by = x - w, y
    elif anchor == "center":
        bx, by = x - w / 2, y - h / 2
    if avoid:
        tries = 0
        step = h + 2
        while tries < 6 and any(
            bx < p[2] and bx + w > p[0] and by < p[3] and by + h > p[1]
            for p in placed_chips
        ):
            by += step
            tries += 1
    draw.rectangle([bx, by, bx + w, by + h], fill=bg)
    draw.text((bx + pad_x, by + pad_y - 1), text, font=font, fill=fg)
    placed_chips.append((bx, by, bx + w, by + h))


def draw_box(draw, box, color=CYAN, width=1):
    x, y, w, h = box
    draw.rectangle([x, y, x + w, y + h], outline=color, width=width)


# ==================================================================== main
TYPE_COLOR = {
    "section": CYAN, "card": CYAN, "button": PINK, "input": PINK,
    "icon": GREEN, "text": GREEN, "surface": CYAN,
}


def main():
    cv_img = cv2.imread(SRC, cv2.IMREAD_COLOR)
    if cv_img is None:
        raise SystemExit(f"could not read {SRC}")
    h_img, w_img = cv_img.shape[:2]
    canvas_area = w_img * h_img
    gray = cv2.cvtColor(cv_img, cv2.COLOR_BGR2GRAY)
    raw_edges = cv2.Canny(gray, 30, 100)

    surfaces_color = surface_boxes(cv_img, gray, canvas_area)
    surfaces_outline = bordered_boxes(gray, canvas_area)
    surfaces = dedupe_same_kind(surfaces_color + surfaces_outline,
                                 iou_thresh=0.55, contain_thresh=0.85, area_ratio_thresh=0.75)
    texts = text_boxes(cv_img, gray, canvas_area)
    surfaces, texts = global_dedupe(surfaces, texts)
    icons = icon_boxes(gray, raw_edges, surfaces + texts)

    # recover the OCR'd string per text box (best-effort, for typography +
    # classification; never shown as a "measurement", just context). Tries
    # the crop both normal and inverted, since light-on-dark labels (white
    # text on a filled button) otherwise come back empty.
    def ocr_readout(crop):
        if not HAVE_OCR or crop.size == 0:
            return None
        variants = []
        try:
            clean = remove_underlines(crop)
        except Exception:
            clean = crop
        for img in (clean, cv2.bitwise_not(clean)):
            try:
                txt = pytesseract.image_to_string(cv2.cvtColor(img, cv2.COLOR_BGR2RGB), config="--psm 6").strip()
            except Exception:
                txt = ""
            variants.append(txt)
        best = max(variants, key=lambda s: sum(ch.isalnum() for ch in s))
        return best if best else None

    ocr_text_by_box = {}
    for b in texts:
        x, y, w, h = b
        ocr_text_by_box[b] = ocr_readout(cv_img[y:y + h, x:x + w])

    all_boxes = surfaces + texts + icons
    box_kind = {}
    for b in surfaces:
        box_kind[b] = "surface"
    for b in texts:
        box_kind[b] = "text"
    for b in icons:
        box_kind[b] = "icon"

    parent_idx = build_hierarchy(all_boxes)
    children_of = {i: [] for i in range(len(all_boxes))}
    for i, p in enumerate(parent_idx):
        if p != -1:
            children_of[p].append(i)

    ids = [f"el_{i+1:04d}" for i in range(len(all_boxes))]

    elements = []
    for i, box in enumerate(all_boxes):
        kind = box_kind[box]
        fill_med, fill_conf = sample_fill_color(cv_img, box) if kind != "text" else (None, 0.0)
        border_color, border_width, border_conf = detect_border(cv_img, box, fill_med) if fill_med else (None, None, 0.0)
        radius_val, radius_conf = detect_corner_radius(cv_img, box, fill_med) if fill_med else (None, 0.0)
        shadow_present, shadow_conf = detect_shadow(cv_img, box, cv_img.shape)

        child_ids = [ids[j] for j in children_of[i]]
        child_boxes = [all_boxes[j] for j in children_of[i]]
        pad, pad_conf = padding_for(box, child_boxes) if kind == "surface" else (None, 0.0)
        layout = children_layout(box, child_boxes) if len(child_boxes) >= 2 else None

        ocr_text = ocr_text_by_box.get(box) if kind == "text" else None
        child_texts = [ocr_text_by_box.get(cb) for cb in child_boxes if box_kind.get(cb) == "text"]
        child_texts = [t for t in child_texts if t]
        combined_child_text = " ".join(child_texts) if child_texts else None
        etype, etype_conf = classify_type(
            box, canvas_area, child_boxes, fill_conf,
            (border_color, border_width), (radius_val, radius_conf),
            ocr_text, kind == "icon", combined_child_text,
        )

        typography = None
        if kind == "text":
            stroke_px, ink_color, bg_color = stroke_width_and_color(cv_img, box)
            line_h = estimate_line_height(cv_img, box)
            font_size_px = round(box[3] * 0.82, 1)
            weight, weight_conf = None, 0.0
            if stroke_px is not None and box[3] > 0:
                ratio = stroke_px / box[3]
                weight = "bold" if ratio > 0.075 else "normal"
                weight_conf = round(max(0.25, min(0.7, abs(ratio - 0.075) / 0.075)), 2)
            parent_box = all_boxes[parent_idx[i]] if parent_idx[i] != -1 else None
            typography = {
                "text_sample": ocr_text,
                "font_size_px": font_size_px,
                "font_size_confidence": 0.4,
                "font_family": None,
                "font_weight": weight,
                "font_weight_confidence": weight_conf,
                "line_height_px": line_h,
                "line_height_confidence": 0.45 if line_h else None,
                "text_color": color_patch(ink_color, 0.5)[0] if ink_color is not None else None,
                "text_color_confidence": 0.5 if ink_color is not None else None,
                "text_align": text_align_relative(box, parent_box),
            }

        elements.append({
            "id": ids[i],
            "type": etype,
            "type_confidence": round(etype_conf, 2),
            "bounds": {"x": box[0], "y": box[1], "width": box[2], "height": box[3]},
            "parent_id": ids[parent_idx[i]] if parent_idx[i] != -1 else None,
            "children_ids": child_ids,
            "style": {
                "background_color": fill_med,
                "background_color_confidence": round(fill_conf, 2) if fill_med else None,
                "border_color": border_color,
                "border_width_px": border_width,
                "border_color_confidence": border_conf if border_color else None,
                "border_radius_px": radius_val,
                "border_radius_confidence": radius_conf if radius_val is not None else None,
                "shadow_present": shadow_present,
                "shadow_confidence": shadow_conf,
            },
            "typography": typography,
            "layout": {
                "padding_px": pad,
                "padding_confidence": pad_conf if pad else None,
                "margin_px": None,
                "margin_note": "not separable from inter-sibling gap on a flattened raster; see spacing.gap_* instead",
            },
            "children_layout": layout,
            "interaction": {
                "state": None,
                "state_confidence": None,
                "note": "interactive states cannot be inferred from a single static screenshot",
            },
        })

    # ---- annotated preview image (visual QA aid, not the primary deliverable)
    pil_img = Image.open(SRC).convert("RGB")
    draw = ImageDraw.Draw(pil_img, "RGBA")
    draw.rectangle([0, 0, w_img - 1, h_img - 1], outline=CYAN, width=2)
    draw_chip(draw, 10, 10, f"canvas {w_img}x{h_img}", font=FONT_BOLD, avoid=False)
    for el, box in zip(elements, all_boxes):
        color = TYPE_COLOR.get(el["type"], CYAN)
        draw_box(draw, box, color=color, width=1)
        x, y, w, h = box
        label = f"{el['id']} {el['type']}"
        y_label = y - 15 if y - 15 > 0 else y + h + 2
        draw_chip(draw, x, y_label, label, bg=color)
    pil_img.save(OUT_IMG)

    root_children = [elements[i] for i, p in enumerate(parent_idx) if p == -1]
    root_boxes = [all_boxes[i] for i, p in enumerate(parent_idx) if p == -1]
    root_layout = children_layout((0, 0, w_img, h_img), root_boxes) if len(root_boxes) >= 2 else None

    result = {
        "canvas": {"width": w_img, "height": h_img},
        "root_layout": root_layout,
        "element_count": len(elements),
        "elements": elements,
        "notes": [
            "font_family is always null: not reliably derivable from a rendered bitmap.",
            "font_weight is a stroke-width heuristic (looks-bold vs looks-regular), not a numeric CSS weight.",
            "interaction.state is always null: no second state exists in a single screenshot to diff against.",
            "margin_px is always null by design; see layout.margin_note and children_layout.gap_px instead.",
            "every *_confidence field reflects signal quality in THIS bitmap, not ground truth.",
        ],
    }
    json.dump(result, open(JSON_OUT, "w"), indent=2)

    by_type = {}
    for el in elements:
        by_type[el["type"]] = by_type.get(el["type"], 0) + 1
    print("elements by type:", by_type)
    print(f"saved {OUT_IMG} / {JSON_OUT}")


if __name__ == "__main__":
    main()