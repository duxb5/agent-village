"""Build the extended Dororong motion sheet for Agent Village.

Rows 0-9 are copied verbatim from the original artist sheet
(assets/sprites/dororong/spritesheet_hq2x.png, never modified).
Rows 10-17 are new motions composed from untouched original frames plus
props held in the same outlined-white-paw style as the original R5 heart pose.
Motion references: top-ranked arca.live Dororong emoticon packs
("개인용 도로롱", "실전압축 도로롱 GOAT 콘"), viewed 2026-11-26.

Row map (8 columns; built at 384x416 cells, saved at half size 192x208):
  10 sprint    다다다 run: R1 frames + body jitter + speed lines + dust
  11 reading   skills library: open book, page flip
  12 typing    MCP server room: laptop held, paws tapping
  13 key       auth vault: golden key + blinking sparkle
  14 snack     idle variety: holding an orange
  15 cheer     task done: R7 hop with squash + floating notes
  16 sweat     waiting for approval: sweat drop sliding down
  17 confused  error: R8 frames + red question mark
  18 courier   secretary errand: R1 run frames carrying a document folder on its head
  19 dance     secretary walk home: bouncy tilt + waving pink heart paws
               (motion ref: arca.live animated Dororong con, upright heart-paw walk, 1.2 s loop)
  20 carry_books   secretary from the skills library: book stack on head
  21 carry_disk    secretary from the MCP server room: floppy disk on head
  22 carry_key     secretary from the auth vault: gold key on head
  23 carry_letter  secretary delivering a delegation brief: sealed letter on head

Usage: py -I scripts/build_dororong_motion_sheet.py [--check]
"""
from __future__ import annotations

import sys
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "assets/sprites/dororong/spritesheet_hq2x.png"
OUT = ROOT / "assets/sprites/dororong/spritesheet_motions.png"

CW, CH, COLS = 384, 416, 8
ORIG_ROWS = 10
ORIG_FRAMES = [6, 8, 8, 8, 6, 8, 6, 6, 6, 8]
NEW_ROWS = ["sprint", "reading", "typing", "key", "snack", "cheer", "sweat", "confused", "courier",
            "dance", "carry_books", "carry_disk", "carry_key", "carry_letter"]

INK = (22, 14, 20, 255)  # sampled outline colour of the original art
PAW = (252, 249, 253, 255)
OW = 5  # outline width matching the original R5 heart/paws

BASE_ROW = {"sprint": 1, "reading": 0, "typing": 0, "key": 0, "snack": 0, "cheer": 7, "sweat": 0, "confused": 8, "courier": 1,
            "dance": 1, "carry_books": 1, "carry_disk": 1, "carry_key": 1, "carry_letter": 1}

# Face interior that props must never touch (eyes, cheeks, :3 mouth).
FACE_BOX = (60, 150, 262, 272)


def cell(sheet: Image.Image, row: int, col: int) -> Image.Image:
    return sheet.crop((col * CW, row * CH, (col + 1) * CW, (row + 1) * CH))


def bob_offsets(frames: list[Image.Image]) -> list[int]:
    tops = [f.getbbox()[1] for f in frames]
    return [max(-10, min(10, t - tops[0])) for t in tops]


def outlined_ellipse(d: ImageDraw.ImageDraw, box, fill):
    d.ellipse(box, fill=fill, outline=INK, width=OW)


def outlined_polygon(d: ImageDraw.ImageDraw, pts, fill):
    d.polygon(pts, fill=fill)
    d.line(pts + [pts[0]], fill=INK, width=OW, joint="curve")


def paws(d: ImageDraw.ImageDraw, lx: int, rx: int, y: int, ldy: int = 0, rdy: int = 0):
    # Same proportions as the original R5 heart-holding paws (~30x26 px).
    outlined_ellipse(d, (lx - 16, y - 14 + ldy, lx + 16, y + 13 + ldy), PAW)
    outlined_ellipse(d, (rx - 16, y - 14 + rdy, rx + 16, y + 13 + rdy), PAW)


def sparkle(d: ImageDraw.ImageDraw, cx: int, cy: int, r: int, color=(255, 214, 64, 255)):
    pts = [(cx, cy - r), (cx + r * 0.28, cy - r * 0.28), (cx + r, cy), (cx + r * 0.28, cy + r * 0.28),
           (cx, cy + r), (cx - r * 0.28, cy + r * 0.28), (cx - r, cy), (cx - r * 0.28, cy - r * 0.28)]
    outlined_polygon(d, [(int(x), int(y)) for x, y in pts], color)


def note(d: ImageDraw.ImageDraw, x: int, y: int, color=(86, 72, 160, 255)):
    d.line((x + 17, y, x + 17, y - 58), fill=INK, width=9)
    d.line((x + 17, y - 58, x + 40, y - 40), fill=INK, width=9)
    d.ellipse((x - 20, y - 15, x + 20, y + 15), fill=color, outline=INK, width=OW)


# ---------------------------------------------------------------- row builders

def build_sprint(sheet):
    frames = []
    for i in range(8):
        base = cell(sheet, 1, i)
        f = Image.new("RGBA", (CW, CH))
        jitter = [0, -3, 0, -2, 0, -3, 0, -2][i]
        dx = [0, 1, 0, -1, 0, 1, 0, -1][i]
        # Speed lines behind (art faces left, so behind = right side).
        d = ImageDraw.Draw(f)
        for k, (y, ln) in enumerate([(230, 70), (280, 96), (330, 58)]):
            shift = (i * 14 + k * 23) % 40
            d.line((300 + shift, y, 300 + shift + ln, y), fill=(96, 84, 108, 230), width=9)
        # Dust puffs at the feet.
        for k in range(3):
            r = 9 + ((i + k) % 3) * 4
            x = 330 + k * 18 - (i % 4) * 4
            d.ellipse((x - r, 376 - r, x + r, 376 + r), fill=(214, 204, 196, 170))
        f.alpha_composite(base, (dx, jitter))
        frames.append(f)
    return frames


def held_prop_row(sheet, draw_prop, n=6):
    """R0 idle frames (incl. original blinks) with a prop held under the chin."""
    bases = [cell(sheet, 0, c) for c in range(6)]
    bobs = bob_offsets(bases)
    frames = []
    for i in range(n):
        f = bases[i % 6].copy()
        d = ImageDraw.Draw(f)
        draw_prop(d, i, bobs[i % 6])
        frames.append(f)
    return frames


def prop_book(d, i, b):
    cx, top = 140, 286 + b
    flip = i % 3  # 0: open, 1: page lifting, 2: open (next spread)
    cover = (150, 70, 60, 255)
    outlined_polygon(d, [(cx - 66, top + 6), (cx, top + 14), (cx + 66, top + 6), (cx + 66, top + 64),
                         (cx, top + 72), (cx - 66, top + 64)], cover)
    page = (255, 250, 236, 255)
    outlined_polygon(d, [(cx - 58, top), (cx - 2, top + 8), (cx - 2, top + 62), (cx - 58, top + 54)], page)
    outlined_polygon(d, [(cx + 2, top + 8), (cx + 58, top), (cx + 58, top + 54), (cx + 2, top + 62)], page)
    lines = (176, 164, 150, 255)
    for k in range(3):
        y = top + 18 + k * 11
        if flip != 2 or k != 1:
            d.line((cx - 48, y, cx - 12, y + 5), fill=lines, width=3)
        d.line((cx + 12, y + 5, cx + 48, y), fill=lines, width=3)
    if flip == 1:
        outlined_polygon(d, [(cx - 2, top + 8), (cx + 24, top - 4), (cx + 28, top + 46), (cx - 2, top + 62)], page)
    paws(d, cx - 64, cx + 64, top + 40)


def prop_laptop(d, i, b):
    cx, top = 140, 284 + b
    # Screen lid seen from behind, tilted toward Dororong.
    outlined_polygon(d, [(cx - 62, top), (cx + 62, top), (cx + 56, top + 50), (cx - 56, top + 50)], (196, 204, 216, 255))
    glow = [(94, 234, 212, 255), (56, 189, 248, 255)][i % 2]
    outlined_ellipse(d, (cx - 9, top + 16, cx + 9, top + 34), glow)
    outlined_polygon(d, [(cx - 72, top + 50), (cx + 72, top + 50), (cx + 66, top + 66), (cx - 66, top + 66)], (148, 160, 178, 255))
    up = -8
    paws(d, cx - 52, cx + 52, top + 54, ldy=up if i % 2 == 0 else 0, rdy=0 if i % 2 == 0 else up)
    # "탁탁" tap ticks over the active paw.
    tx = cx - 52 if i % 2 == 0 else cx + 52
    for k in (-1, 0, 1):
        d.line((tx + k * 12, top + 24, tx + k * 16, top + 14), fill=INK, width=4)


def prop_key(d, i, b):
    cx, cy = 140, 316 + b
    gold = (246, 195, 67, 255)
    outlined_ellipse(d, (cx - 66, cy - 24, cx - 18, cy + 24), gold)
    d.ellipse((cx - 50, cy - 8, cx - 34, cy + 8), fill=PAW, outline=INK, width=OW)  # opaque: no alpha hole
    outlined_polygon(d, [(cx - 20, cy - 8), (cx + 64, cy - 8), (cx + 64, cy + 8), (cx - 20, cy + 8)], gold)
    outlined_polygon(d, [(cx + 34, cy + 6), (cx + 46, cy + 6), (cx + 46, cy + 26), (cx + 34, cy + 26)], gold)
    outlined_polygon(d, [(cx + 50, cy + 6), (cx + 62, cy + 6), (cx + 62, cy + 20), (cx + 50, cy + 20)], gold)
    paws(d, cx - 70, cx + 66, cy + 2)
    if i % 3 != 2:
        sparkle(d, cx + 92, cy - 14 - (i % 3) * 4, 13 + (i % 3) * 4)


def prop_orange(d, i, b):
    cx, cy = 140, 322 + b + (-3 if i % 3 == 1 else 0)
    outlined_ellipse(d, (cx - 34, cy - 32, cx + 34, cy + 32), (255, 152, 46, 255))
    d.ellipse((cx - 20, cy - 22, cx - 8, cy - 12), fill=(255, 214, 160, 255))
    outlined_polygon(d, [(cx + 8, cy - 30), (cx + 40, cy - 40), (cx + 26, cy - 24)], (91, 170, 60, 255))
    paws(d, cx - 36, cx + 36, cy + 6)


def build_cheer(sheet):
    hops = [0, -8, -16, -18, -12, -4]
    frames = []
    for i in range(6):
        base = cell(sheet, 7, i)
        f = Image.new("RGBA", (CW, CH))
        if i == 0:  # landing squash
            w, h = int(CW * 1.04), int(CH * 0.95)
            sq = base.resize((w, h), Image.NEAREST)
            f.alpha_composite(sq, ((CW - w) // 2, CH - h))
        else:
            f.alpha_composite(base, (0, hops[i]))
        d = ImageDraw.Draw(f)
        note(d, 44 + (i % 2) * 6, 150 - i * 10)
        note(d, 318 - (i % 2) * 6, 120 - ((i + 3) % 6) * 10, (232, 92, 140, 255))
        frames.append(f)
    return frames


def build_sweat(sheet):
    frames = []
    for i in range(6):
        f = cell(sheet, 0, i).copy()
        d = ImageDraw.Draw(f)
        x, y = 284, 124 + i * 5
        outlined_polygon(d, [(x, y - 26), (x + 15, y), (x + 13, y + 10), (x, y + 16), (x - 13, y + 10), (x - 15, y)],
                         (110, 196, 248, 255))
        d.ellipse((x - 6, y - 2, x + 1, y + 6), fill=(230, 246, 255, 255))
        frames.append(f)
    return frames


def build_confused(sheet):
    frames = []
    for i in range(6):
        f = cell(sheet, 8, i).copy()
        d = ImageDraw.Draw(f)
        ox, oy = 70, 14 + [0, -4, -6, -4, 0, 2][i]
        red = (226, 54, 72, 255)
        for color, w in ((INK, 22), (red, 12)):
            d.arc((ox - 26, oy, ox + 26, oy + 46), start=180, end=410, fill=color, width=w)
            d.line((ox + 4, oy + 42, ox + 2, oy + 62), fill=color, width=w)
        outlined_ellipse(d, (ox - 7, oy + 72, ox + 11, oy + 90), red)
        frames.append(f)
    return frames


def head_carry_row(sheet, draw_item, scale=1.35):
    """Run frames balancing an item on the head. The item is drawn on its own layer, scaled up
    around its bottom-centre so it reads at ~40px on screen, and must end above the face."""
    frames = []
    for i in range(8):
        base = cell(sheet, 1, i)
        jitter = [0, -2, 0, -1, 0, -2, 0, -1][i]
        top = base.getbbox()[1] + jitter
        f = Image.new("RGBA", (CW, CH))
        f.alpha_composite(base, (0, jitter))
        prop = Image.new("RGBA", (CW, CH))
        d = ImageDraw.Draw(prop)
        cx = 168 + [0, 2, 0, -2][i % 4]
        bottom = top + 16
        tilt = [0, 3, 0, -3][i % 4]
        draw_item(d, cx, bottom, tilt)
        box = prop.getbbox()
        assert box[3] < FACE_BOX[1], "head item must stay above the face"
        piece = prop.crop(box)
        big = piece.resize((round(piece.width * scale), round(piece.height * scale)), Image.NEAREST)
        f.alpha_composite(big, (cx - big.width // 2, max(0, box[3] - big.height)))
        frames.append(f)
    return frames


def item_folder(d, cx, bottom, tilt):
    # Two papers peeking out of a manila folder.
    outlined_polygon(d, [(cx - 44, bottom - 46 + tilt), (cx + 30, bottom - 52 - tilt),
                         (cx + 32, bottom - 18), (cx - 42, bottom - 14)], (255, 252, 244, 255))
    for k in range(3):
        y = bottom - 40 + k * 8
        d.line((cx - 32, y + tilt, cx + 18, y - 3 - tilt), fill=(176, 164, 150, 255), width=3)
    outlined_polygon(d, [(cx - 58, bottom - 26 + tilt), (cx - 18, bottom - 30 + tilt), (cx - 10, bottom - 22 + tilt),
                         (cx + 58, bottom - 28 - tilt), (cx + 60, bottom), (cx - 56, bottom + 4)], (242, 196, 109, 255))


def item_books(d, cx, bottom, tilt):
    spines = [((124, 92, 196, 255), -4, 52), ((226, 92, 112, 255), 6, 46), ((72, 160, 120, 255), -2, 50)]
    y = bottom
    for color, shift, half in spines:
        x = cx + shift + tilt
        outlined_polygon(d, [(x - half, y - 16), (x + half, y - 16), (x + half, y), (x - half, y)], color)
        d.line((x - half + 8, y - 8, x + half - 8, y - 8), fill=(255, 246, 220, 255), width=3)
        y -= 16


def item_disk(d, cx, bottom, tilt):
    x0, x1, y0, y1 = cx - 36, cx + 36, bottom - 62 + tilt, bottom
    outlined_polygon(d, [(x0, y0), (x1 - 10, y0), (x1, y0 + 10), (x1, y1), (x0, y1)], (58, 110, 196, 255))
    outlined_polygon(d, [(cx - 20, y0), (cx + 16, y0), (cx + 16, y0 + 20), (cx - 20, y0 + 20)], (214, 220, 230, 255))
    d.rectangle((cx + 2, y0 + 4, cx + 10, y0 + 16), fill=(58, 110, 196, 255))
    outlined_polygon(d, [(cx - 26, y1 - 28), (cx + 26, y1 - 28), (cx + 26, y1), (cx - 26, y1)], (255, 252, 244, 255))


def item_key(d, cx, bottom, tilt):
    gold = (246, 195, 67, 255)
    cy = bottom - 16 + tilt
    outlined_ellipse(d, (cx - 64, cy - 16, cx - 32, cy + 16), gold)
    d.ellipse((cx - 54, cy - 6, cx - 42, cy + 6), fill=(255, 246, 220, 255), outline=INK, width=4)
    outlined_polygon(d, [(cx - 34, cy - 6), (cx + 50, cy - 6), (cx + 50, cy + 6), (cx - 34, cy + 6)], gold)
    outlined_polygon(d, [(cx + 26, cy + 4), (cx + 36, cy + 4), (cx + 36, cy + 16), (cx + 26, cy + 16)], gold)
    outlined_polygon(d, [(cx + 40, cy + 4), (cx + 50, cy + 4), (cx + 50, cy + 12), (cx + 40, cy + 12)], gold)


def item_letter(d, cx, bottom, tilt):
    x0, x1, y0, y1 = cx - 46, cx + 46, bottom - 50 + tilt, bottom
    paper = (255, 252, 244, 255)
    outlined_polygon(d, [(x0, y0), (x1, y0), (x1, y1), (x0, y1)], paper)
    d.line((x0, y0, cx, y0 + 26, x1, y0), fill=INK, width=OW, joint="curve")
    heart(d, cx, y0 + 26, 9, (232, 72, 104, 255))


def heart(d, cx, cy, r, fill, outline=True):
    def shape(rr, color):
        d.ellipse((cx - rr, cy - rr * 0.9, cx, cy + rr * 0.1), fill=color)
        d.ellipse((cx, cy - rr * 0.9, cx + rr, cy + rr * 0.1), fill=color)
        d.polygon([(cx - rr, cy - rr * 0.35), (cx + rr, cy - rr * 0.35), (cx, cy + rr * 1.05)], fill=color)
    if outline:
        shape(r + OW, INK)
    shape(r, fill)


def build_courier(sheet):
    return head_carry_row(sheet, item_folder)


def build_dance(sheet):
    """Upright-feeling bounce walk: tilt sway, double bounce, pink heart paws waving out to the sides."""
    tilts = [-5, -2, 0, 2, 5, 2, 0, -2]
    bounce = [0, -10, -16, -8, 0, -10, -16, -8]
    paw_lift = [0, 18, 34, 18, 0, -18, -34, -18]
    pink = (247, 150, 170, 255)
    frames = []
    for i in range(8):
        base = cell(sheet, 1, i)
        turned = base.rotate(tilts[i], resample=Image.NEAREST, center=(CW // 2, CH - 24))
        f = Image.new("RGBA", (CW, CH))
        f.alpha_composite(turned, (0, bounce[i]))
        d = ImageDraw.Draw(f)
        heart(d, 40, 236 + bounce[i] - paw_lift[i], 32, pink)
        heart(d, 344, 236 + bounce[i] + paw_lift[i], 32, pink)
        frames.append(f)
    return frames


# ---------------------------------------------------------------- gates

def interior_alpha_holes(frame: Image.Image, box=(0, 0, CW, CH)) -> int:
    a = frame.getchannel("A")
    w, h = a.size
    px = a.load()
    seen = bytearray(w * h)
    stack = [(x, y) for x in range(w) for y in (0, h - 1)] + [(x, y) for y in range(h) for x in (0, w - 1)]
    while stack:
        x, y = stack.pop()
        if x < 0 or y < 0 or x >= w or y >= h or seen[y * w + x] or px[x, y] >= 128:
            continue
        seen[y * w + x] = 1
        stack.extend(((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)))
    x0, y0, x1, y1 = box
    return sum(1 for y in range(y0, y1) for x in range(x0, x1) if px[x, y] < 128 and not seen[y * w + x])


def face_diff(frame: Image.Image, original: Image.Image) -> int:
    a, b = frame.crop(FACE_BOX).load(), original.crop(FACE_BOX).load()
    w, h = FACE_BOX[2] - FACE_BOX[0], FACE_BOX[3] - FACE_BOX[1]
    return sum(1 for y in range(h) for x in range(w) if a[x, y] != b[x, y])


def main() -> int:
    sheet = Image.open(SRC).convert("RGBA")
    rows = {
        "sprint": build_sprint(sheet),
        "reading": held_prop_row(sheet, prop_book),
        "typing": held_prop_row(sheet, prop_laptop),
        "key": held_prop_row(sheet, prop_key),
        "snack": held_prop_row(sheet, prop_orange),
        "cheer": build_cheer(sheet),
        "sweat": build_sweat(sheet),
        "confused": build_confused(sheet),
        "courier": build_courier(sheet),
        "dance": build_dance(sheet),
        "carry_books": head_carry_row(sheet, item_books),
        "carry_disk": head_carry_row(sheet, item_disk),
        "carry_key": head_carry_row(sheet, item_key),
        "carry_letter": head_carry_row(sheet, item_letter),
    }
    # Rows whose face stays pixel-identical to the source frame.
    face_sources = {"reading": 0, "typing": 0, "key": 0, "snack": 0, "sweat": 0, "confused": 8}

    out = Image.new("RGBA", (CW * COLS, CH * (ORIG_ROWS + len(NEW_ROWS))))
    out.alpha_composite(sheet.crop((0, 0, CW * COLS, CH * ORIG_ROWS)), (0, 0))
    problems = []
    counts = []
    for r, name in enumerate(NEW_ROWS):
        frames = rows[name]
        counts.append(len(frames))
        for c, f in enumerate(frames):
            out.alpha_composite(f, (c * CW, (ORIG_ROWS + r) * CH))
            holes = interior_alpha_holes(f, FACE_BOX)
            if holes:
                problems.append(f"{name}[{c}] interior alpha holes in face: {holes}")
            if name in face_sources:  # overlay rows: nothing opaque may turn see-through
                src = cell(sheet, BASE_ROW[name], c % ORIG_FRAMES[BASE_ROW[name]]).getchannel("A").load()
                dst = f.getchannel("A").load()
                erased = sum(1 for y in range(CH) for x in range(CW) if src[x, y] >= 128 and dst[x, y] < 128)
                if erased:
                    problems.append(f"{name}[{c}] opaque pixels erased: {erased}")
            if name in face_sources:
                diff = face_diff(f, cell(sheet, face_sources[name], c % 6))
                if diff:
                    problems.append(f"{name}[{c}] face pixels changed: {diff}")

    if problems:
        print("GATE FAIL\n" + "\n".join(problems))
        return 1
    print("frame counts:", ORIG_FRAMES + counts)
    if "--check" not in sys.argv:
        # Runtime copy at half size: the canvas draws sprites at <=~140px, so 192x208 cells are plenty.
        runtime = out.resize((out.width // 2, out.height // 2), Image.LANCZOS)
        # Clear 2 px on every cell edge: scaled drawImage samples past the source rect, so art touching
        # a cell edge would bleed into the neighbouring frame as a thin line (same fix as agent sheets).
        cw, ch = CW // 2, CH // 2
        px = runtime.load()
        for y in range(runtime.height):
            edge_y = y % ch < 2 or y % ch >= ch - 2
            for x in range(runtime.width):
                if edge_y or x % cw < 2 or x % cw >= cw - 2:
                    px[x, y] = (0, 0, 0, 0)
        runtime.save(OUT, optimize=True)
        print("wrote", OUT.relative_to(ROOT), runtime.size, f"cell {CW // 2}x{CH // 2}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
