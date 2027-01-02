#!/usr/bin/env python3
"""Generate the hand-drawn kanban progress board (light and dark) for Aidi.

Cards mirror the README Status section; each is tagged with the ADRs behind it.
The board is deterministic: a fixed RNG seed gives byte-stable output across runs,
so regenerating it produces no spurious diff. Style matches examples/walk-the-trees
(wobbly rounded outlines, a handwriting font, the GitHub-ish palette).
"""

import random
from html import escape

# --- palette ---------------------------------------------------------------
THEMES = {
    "light": {
        "bg": "#ffffff", "ink": "#1f2328", "muted": "#59636e", "grey": "#c4ccd4",
        "green": "#1a7f37", "amber": "#9a6700", "red": "#cf222e",
        "done_fill": "#eaf6ee", "prog_fill": "#fdf6e3", "plan_fill": "#f4f6f8",
    },
    "dark": {
        "bg": "#0d1117", "ink": "#f0f6fc", "muted": "#9198a1", "grey": "#4a525c",
        "green": "#3fb950", "amber": "#d29922", "red": "#f85149",
        "done_fill": "#12281b", "prog_fill": "#2a220d", "plan_fill": "#161b22",
    },
}

FONT = "'Chalkboard SE','Comic Sans MS','Comic Neue','Segoe Print',sans-serif"
MONO = "Menlo,Consolas,'DejaVu Sans Mono',monospace"

# --- board content (mirrors the README Status section) ---------------------
COLUMNS = [
    ("Done", "green", "done_fill", [
        # Newest first. Beyond MAX_SLOTS the older ones collapse into a "+N done" placeholder (FIFO).
        ("Plan-review side panel, agent-openable", ["B32", "ADR 0020"]),
        ("grep and find sandboxed under Seatbelt", ["B28"]),
        ("Approval prompt: readable, windowed, wrapped", ["B33", "B34"]),
        ("Defanged evaluation corpora in-tree", ["ADR 0019"]),
        ("PDF reports, every number checked", ["ADR 0018"]),
        ("Disposable Ubuntu VMs: warm, window, shell", ["ADR 0005", "0006", "0014", "0017"]),
        ("XGBoost score for Linux programs", ["ADR 0013"]),
        ("Sandboxed xonsh shell + background tasks", ["ADR 0004", "0012"]),
        ("Agent, permission gate, cases", ["ADR 0003", "0009", "0010"]),
        ("Engine documentation set", ["B1"]),
    ]),
    ("In progress", "amber", "prog_fill", [
        ("Your own IDA Pro in a sandbox (setup still manual)", ["ADR 0015", "B26"]),
        ("VM protection, at MVP level", ["ADR 0016", "B27"]),
    ]),
    ("Planned", "muted", "plan_fill", [
        ("Actions inside a running VM: commands, sample, files", ["ADR 0008", "B3"]),
        ("Isolated network for VMs", ["ADR 0007"]),
        ("WinDbg as a native tool", ["B18"]),
        ("Score for Windows programs", ["B24"]),
        ("Windows VMs", ["B4"]),
        ("Evidence adapters and question packs", []),
    ]),
]

# --- geometry --------------------------------------------------------------
W = 960
MARGIN = 30
GAP = 22
COL_W = (W - 2 * MARGIN - 2 * GAP) // 3
CARD_PAD_X = 13
CARD_PAD_TOP = 22
CARD_LINE = 20
CARD_TAG_H = 20
CARD_GAP = 14
COL_TOP = 134
TITLE_WRAP = 30
# Cap each column at this many rows so the panel never grows tall; overflow collapses into one
# "+N" placeholder (FIFO: the freshest cards stay, older ones roll into the count).
MAX_SLOTS = 6


def wrap(text, width):
    words, lines, cur = text.split(), [], ""
    for w in words:
        if cur and len(cur) + 1 + len(w) > width:
            lines.append(cur)
            cur = w
        else:
            cur = f"{cur} {w}".strip()
    if cur:
        lines.append(cur)
    return lines


def rough_rect(x, y, w, h, rng, j=1.5):
    """A rectangle drawn as four lightly-jittered cubic sides (hand-drawn look)."""
    def jit():
        return rng.uniform(-j, j)
    tl = (x + jit(), y + jit())
    tr = (x + w + jit(), y + jit())
    br = (x + w + jit(), y + h + jit())
    bl = (x + jit(), y + h + jit())

    def side(a, b):
        (ax, ay), (bx, by) = a, b
        c1 = (ax + (bx - ax) / 3 + jit(), ay + (by - ay) / 3 + jit())
        c2 = (ax + 2 * (bx - ax) / 3 + jit(), ay + 2 * (by - ay) / 3 + jit())
        return f"M{ax:.1f} {ay:.1f} C{c1[0]:.1f} {c1[1]:.1f}, {c2[0]:.1f} {c2[1]:.1f}, {bx:.1f} {by:.1f}"

    return " ".join([side(tl, tr), side(tr, br), side(br, bl), side(bl, tl)])


def rough_line(x1, y1, x2, y2, rng, j=1.2):
    c1 = (x1 + (x2 - x1) / 3 + rng.uniform(-j, j), y1 + (y2 - y1) / 3 + rng.uniform(-j, j))
    c2 = (x1 + 2 * (x2 - x1) / 3 + rng.uniform(-j, j), y1 + 2 * (y2 - y1) / 3 + rng.uniform(-j, j))
    return f"M{x1:.1f} {y1:.1f} C{c1[0]:.1f} {c1[1]:.1f}, {c2[0]:.1f} {c2[1]:.1f}, {x2:.1f} {y2:.1f}"


def rough_poly(points, rng, j=1.2):
    """A closed polygon whose sides are lightly jittered cubics (for the dog's ears and tongue)."""
    def side(a, b):
        (ax, ay), (bx, by) = a, b
        c1 = (ax + (bx - ax) / 3 + rng.uniform(-j, j), ay + (by - ay) / 3 + rng.uniform(-j, j))
        c2 = (ax + 2 * (bx - ax) / 3 + rng.uniform(-j, j), ay + 2 * (by - ay) / 3 + rng.uniform(-j, j))
        return f"M{ax:.1f} {ay:.1f} C{c1[0]:.1f} {c1[1]:.1f}, {c2[0]:.1f} {c2[1]:.1f}, {bx:.1f} {by:.1f}"

    return " ".join(side(points[i], points[(i + 1) % len(points)]) for i in range(len(points))) + " Z"


def rough_circle(cx, cy, r, rng, j=1.4):
    """A wobbly circle (four jittered cubic quarters) for the dog's head."""
    k = 0.5523 * r

    def jv(v):
        return v + rng.uniform(-j, j)

    top, right, bottom, left = (jv(cx), jv(cy - r)), (jv(cx + r), jv(cy)), (jv(cx), jv(cy + r)), (jv(cx - r), jv(cy))
    return (
        f"M{top[0]:.1f} {top[1]:.1f} "
        f"C{jv(cx + k):.1f} {jv(cy - r):.1f}, {jv(cx + r):.1f} {jv(cy - k):.1f}, {right[0]:.1f} {right[1]:.1f} "
        f"C{jv(cx + r):.1f} {jv(cy + k):.1f}, {jv(cx + k):.1f} {jv(cy + r):.1f}, {bottom[0]:.1f} {bottom[1]:.1f} "
        f"C{jv(cx - k):.1f} {jv(cy + r):.1f}, {jv(cx - r):.1f} {jv(cy + k):.1f}, {left[0]:.1f} {left[1]:.1f} "
        f"C{jv(cx - r):.1f} {jv(cy - k):.1f}, {jv(cx - k):.1f} {jv(cy - r):.1f}, {top[0]:.1f} {top[1]:.1f} Z"
    )


def card_height(title):
    lines = wrap(title, TITLE_WRAP)
    return CARD_PAD_TOP + len(lines) * CARD_LINE + CARD_TAG_H + 8, lines


def status_quip(done, open_):
    """A one-line status, picked from how much of the board is done so it shifts as items close.

    Deterministic (a pure function of the counts), so the board stays byte-stable between runs."""
    total = done + open_
    ratio = done / total if total else 1.0
    if ratio >= 0.95:
        return "all fetched. treat time!"
    if ratio >= 0.75:
        return "almost a very good boy"
    if ratio >= 0.5:
        return f"{done} fetched, {open_} to go. woof."
    if ratio >= 0.25:
        return "hot on the scent..."
    return "just sniffing around"


def mascot(t, rng, quip):
    """Aidi, the Moroccan mountain dog the project is named for, scribbled in the top-right corner
    with a speech bubble. Same wobbly-ink style as the cards; the bubble carries the status quip."""
    cx, cy, r = 888, 54, 21
    parts = []
    # Floppy ears behind the head, drawn in ink so only the tips show past the head fill.
    for ear in ([(cx - 15, cy - 13), (cx - 29, cy + 3), (cx - 12, cy + 9)],
                [(cx + 15, cy - 13), (cx + 29, cy + 3), (cx + 12, cy + 9)]):
        parts.append(f'<path d="{rough_poly(ear, rng, 1.0)}" fill="{t["ink"]}" stroke="{t["ink"]}" '
                     f'stroke-width="1" stroke-linejoin="round"/>')
    # Head.
    parts.append(f'<path d="{rough_circle(cx, cy, r, rng)}" fill="{t["bg"]}" stroke="{t["ink"]}" '
                 f'stroke-width="1.6" stroke-linejoin="round"/>')
    # Eyes and nose.
    parts.append(f'<circle cx="{cx - 8}" cy="{cy - 3}" r="2.4" fill="{t["ink"]}"/>')
    parts.append(f'<circle cx="{cx + 8}" cy="{cy - 3}" r="2.4" fill="{t["ink"]}"/>')
    parts.append(f'<circle cx="{cx}" cy="{cy + 6}" r="3.1" fill="{t["ink"]}"/>')
    # Mouth, two small strokes down from the nose.
    for dx in (-5, 5):
        parts.append(f'<path d="{rough_line(cx, cy + 9, cx + dx, cy + 12, rng, 0.6)}" stroke="{t["ink"]}" '
                     f'stroke-width="1.2" fill="none" stroke-linecap="round"/>')
    # A cheeky tongue.
    parts.append(f'<path d="{rough_poly([(cx - 2, cy + 12), (cx + 2, cy + 12), (cx + 2, cy + 18), (cx - 2, cy + 18)], rng, 0.5)}" '
                 f'fill="{t["red"]}" stroke="{t["red"]}" stroke-width="0.8" stroke-linejoin="round"/>')
    # Speech bubble to the dog's left, with a two-stroke tail pointing at it.
    bx, by, bw, bh = 612, 34, 232, 38
    parts.append(f'<rect x="{bx}" y="{by}" width="{bw}" height="{bh}" rx="10" fill="{t["plan_fill"]}"/>')
    parts.append(f'<path d="{rough_rect(bx, by, bw, bh, rng, 1.2)}" stroke="{t["ink"]}" stroke-width="1.3" '
                 f'fill="none" stroke-linecap="round" stroke-linejoin="round"/>')
    for ty in (by + 10, by + bh - 12):
        parts.append(f'<path d="{rough_line(bx + bw - 4, ty, cx - 24, cy + 2, rng, 0.8)}" stroke="{t["ink"]}" '
                     f'stroke-width="1.3" fill="none" stroke-linecap="round"/>')
    parts.append(f'<text x="{bx + bw / 2:.1f}" y="{by + bh / 2 + 4:.1f}" font-size="13.5" fill="{t["ink"]}" '
                 f'text-anchor="middle">{escape(quip)}</text>')
    return "".join(parts)


def build(theme_name):
    t = THEMES[theme_name]
    rng = random.Random(20270101)  # fixed seed -> reproducible bytes
    body = []
    max_bottom = COL_TOP

    for ci, (name, accent_key, fill_key, cards) in enumerate(COLUMNS):
        accent = t[accent_key if accent_key != "muted" else "muted"]
        col_x = MARGIN + ci * (COL_W + GAP)
        # column header
        body.append(
            f'<text x="{col_x}" y="{COL_TOP - 34}" font-size="18" fill="{t["ink"]}" '
            f'font-weight="700" text-anchor="start" xml:space="preserve">{escape(name)}'
            f'<tspan fill="{t["muted"]}" font-size="14" font-weight="400"> ({len(cards)})</tspan></text>'
        )
        body.append(
            f'<path d="{rough_line(col_x, COL_TOP - 22, col_x + COL_W, COL_TOP - 22, rng)}" '
            f'stroke="{accent}" stroke-width="2.6" fill="none" stroke-linecap="round"/>'
        )
        # FIFO cap: show at most MAX_SLOTS rows; the freshest cards stay, the rest collapse into a placeholder.
        slots = cards if len(cards) <= MAX_SLOTS else cards[: MAX_SLOTS - 1]
        overflow = len(cards) - len(slots)
        y = COL_TOP
        for title, refs in slots:
            h, lines = card_height(title)
            # faint tinted fill
            body.append(f'<rect x="{col_x:.1f}" y="{y:.1f}" width="{COL_W}" height="{h}" rx="6" fill="{t[fill_key]}"/>')
            # hand-drawn outline
            body.append(
                f'<path d="{rough_rect(col_x, y, COL_W, h, rng)}" stroke="{t["ink"]}" '
                f'stroke-width="1.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>'
            )
            # accent spine on the left edge
            body.append(
                f'<path d="{rough_line(col_x + 3, y + 5, col_x + 3, y + h - 5, rng, 0.8)}" '
                f'stroke="{accent}" stroke-width="3" fill="none" stroke-linecap="round"/>'
            )
            # title
            ty = y + CARD_PAD_TOP
            for li, line in enumerate(lines):
                body.append(
                    f'<text x="{col_x + CARD_PAD_X}" y="{ty + li * CARD_LINE:.1f}" font-size="14.5" '
                    f'fill="{t["ink"]}" font-weight="600" text-anchor="start">{escape(line)}</text>'
                )
            # ADR / backlog tags
            tag_y = y + h - 10
            if refs:
                tag = " \u00b7 ".join(refs)
                tag_fill = t["muted"]
            else:
                tag = "README roadmap"
                tag_fill = t["grey"]
            body.append(
                f'<text x="{col_x + CARD_PAD_X}" y="{tag_y:.1f}" font-size="11.5" fill="{tag_fill}" '
                f'font-family="{MONO}" text-anchor="start">{escape(tag)}</text>'
            )
            y += h + CARD_GAP
        if overflow:
            # One dashed placeholder standing in for the collapsed rows, so the column stays MAX_SLOTS tall.
            word = "done" if name == "Done" else "more"
            ph_h = CARD_PAD_TOP + 6
            body.append(
                f'<path d="{rough_rect(col_x, y, COL_W, ph_h, rng)}" stroke="{t["grey"]}" stroke-width="1.1" '
                f'fill="none" stroke-dasharray="5 4" stroke-linecap="round" stroke-linejoin="round"/>'
            )
            body.append(
                f'<text x="{col_x + COL_W / 2:.1f}" y="{y + ph_h / 2 + 4:.1f}" font-size="13" fill="{t["muted"]}" '
                f'text-anchor="middle">+ {overflow} {word}</text>'
            )
            y += ph_h + CARD_GAP
        max_bottom = max(max_bottom, y)

    # Aidi, the Moroccan mountain dog the project is named for, waves from the header; the quip in
    # its speech bubble tracks how much of the board is done.
    done = next(len(c) for n, _, _, c in COLUMNS if n == "Done")
    open_items = sum(len(c) for n, _, _, c in COLUMNS if n != "Done")
    quip = status_quip(done, open_items)
    body.append(mascot(t, rng, quip))

    height = int(max_bottom + 24)

    # accessibility description
    desc_parts = []
    for name, _, _, cards in COLUMNS:
        items = "; ".join(ti for ti, _ in cards)
        desc_parts.append(f"{name} ({len(cards)}): {items}.")
    desc = "Aidi progress board. " + " ".join(desc_parts) + f" Aidi the dog says: {quip}."

    head = (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {height}" width="{W}" '
        f'height="{height}" font-family="{FONT}" role="img"><title>{escape(desc)}</title>'
        f'<rect width="{W}" height="{height}" rx="10" fill="{t["bg"]}"/>'
        f'<text x="{MARGIN}" y="40" font-size="22" fill="{t["ink"]}" font-weight="700" text-anchor="start">'
        f'What is built, building, and planned</text>'
        f'<text x="{MARGIN}" y="66" font-size="14" fill="{t["muted"]}" font-weight="400" text-anchor="start">'
        f'Newest done first; older completions collapse into the count.</text>'
    )
    return head + "".join(body) + "</svg>\n"


if __name__ == "__main__":
    import sys
    out_dir = sys.argv[1] if len(sys.argv) > 1 else "."
    for name in ("light", "dark"):
        svg = build(name)
        path = f"{out_dir}/kanban-{name}.svg"
        with open(path, "w") as f:
            f.write(svg)
        print(f"wrote {path} ({len(svg)} bytes)")
