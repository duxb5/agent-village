"""Build runtime furniture sprite atlas from raw prop sheets.

Reads PNG sheets in assets/props/sheets/ according to SHEET_SPECS, strips pure-white
backgrounds via edge flood-fill + 1px defringe, tightly crops each prop, and packs
them into assets/props/furniture_atlas.png + assets/props/furniture_atlas.json.

Register sheets in SHEET_SPECS. The default crop grid follows the number
of rows and columns in `names`. Use explicit bounds for uneven spacing.
Rebuild with: py scripts/build_furniture_atlas.py
"""

from __future__ import annotations

import hashlib
import json
import sys
from collections import deque
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
SHEETS_DIR = ROOT / "assets" / "props" / "sheets"
OUT_PNG = ROOT / "assets" / "props" / "furniture_atlas.png"
OUT_JSON = ROOT / "assets" / "props" / "furniture_atlas.json"

SHEET_SPECS = [
    {
        "file": "sheet_01_studio_core.png",
        "names": [
            ["desk_dual", "corkboard", "rug_oval", "plant_monstera"],
            ["cushion_yellow", "bookshelf_tangerine", "floor_lamp", "office_chair"],
        ],
    },
    {
        "file": "sheet_02_hubs_entrance.png",
        "names": [
            ["vault_safe", "padlock_locker", "server_rack", "library_bookshelf"],
            ["reading_table", "shoe_rack", "welcome_mat", "umbrella_stand"],
        ],
    },
    {
        "file": "sheet_03_lounge_garden.png",
        "col_bounds": [(0.0, 0.28), (0.28, 0.49), (0.49, 0.74), (0.74, 1.0)],
        "names": [
            ["sofa_3seat", "armchair", "coffee_table", "tv_console"],
            ["lounge_rug", "shrub_peach", "shrub_yellow", "corner_plant"],
        ],
    },
    {
        "file": "sheet_04_knowledge_utility.png",
        "names": [
            ["calendar_board", "weather_window", "mailbox_red", "mailbox_blue"],
            ["news_rack", "study_desk", "toolbox_red", "timer_terminal"],
        ],
    },
    {
        "file": "sheet_05_studio_standalone.png",
        "names": [
            ["acoustic_panel", "audio_desk", "streamdeck_desk", "chart_board"],
            ["ledger_desk", "hangul_frame", "world_map", "suitcase_yellow"],
        ],
    },
    {
        "file": "sheet_06_benches.png",
        "names": [["workbench_hub", "dual_server", "writing_bench", "floor_pouf"]],
    },
    {
        "file": "sheet_07_room_furniture_plants.png",
        "names": [
            ["wiki_reading_desk", "inbox_sorter", "village_drafting_table", "christmas_tree"],
            ["olive_tree", "camellia_pot", "rubber_plant", "bamboo_pot"],
        ],
    },
]


def grid_bounds(count: int) -> list[tuple[float, float]]:
    return [(i / count, (i + 1) / count) for i in range(count)]


MAX_PROP_DIM = 220  # High enough for crisp 2x zoom, compact enough for fast atlas load
PAD = 8


def cut_white_bg(img_rgb: Image.Image, thresh: int = 236, sat_max: int = 22) -> Image.Image:
    """Edge flood-fill white background removal with 1px halo defringe."""
    im = img_rgb.convert("RGBA")
    w, h = im.size
    px = im.load()
    visited = bytearray(w * h)
    q: deque[tuple[int, int]] = deque()

    def is_bg(r: int, g: int, b: int) -> bool:
        mn = min(r, g, b)
        mx = max(r, g, b)
        return mn >= thresh and (mx - mn) <= sat_max

    for x in range(w):
        for y in (0, h - 1):
            r, g, b, _ = px[x, y]
            if is_bg(r, g, b):
                idx = y * w + x
                if not visited[idx]:
                    visited[idx] = 1
                    q.append((x, y))
    for y in range(h):
        for x in (0, w - 1):
            r, g, b, _ = px[x, y]
            if is_bg(r, g, b):
                idx = y * w + x
                if not visited[idx]:
                    visited[idx] = 1
                    q.append((x, y))

    while q:
        x, y = q.popleft()
        px[x, y] = (255, 255, 255, 0)
        for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
            if 0 <= nx < w and 0 <= ny < h:
                idx = ny * w + nx
                if not visited[idx]:
                    r, g, b, _ = px[nx, ny]
                    if is_bg(r, g, b):
                        visited[idx] = 1
                        q.append((nx, ny))

    # Defringe 1px near-white halo adjacent to transparent pixels
    for y in range(1, h - 1):
        for x in range(1, w - 1):
            r, g, b, a = px[x, y]
            if a > 0 and min(r, g, b) > 210 and (max(r, g, b) - min(r, g, b)) < 25:
                if (
                    px[x - 1, y][3] == 0
                    or px[x + 1, y][3] == 0
                    or px[x, y - 1][3] == 0
                    or px[x, y + 1][3] == 0
                ):
                    px[x, y] = (r, g, b, 60)

    return im


def resize_fit(im: Image.Image, max_dim: int) -> Image.Image:
    w, h = im.size
    if max(w, h) <= max_dim:
        return im
    scale = max_dim / max(w, h)
    return im.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.Resampling.LANCZOS)


def pack_atlas(items: dict[str, Image.Image], max_width: int = 1024) -> tuple[Image.Image, dict]:
    """Shelf-pack props into a single RGBA atlas."""
    ordered = sorted(items.items(), key=lambda kv: kv[1].size[1], reverse=True)
    x = PAD
    y = PAD
    row_h = 0
    placements: dict[str, tuple[int, int, int, int]] = {}
    used_w = 0

    for name, im in ordered:
        pw, ph = im.size
        if x + pw + PAD > max_width and x > PAD:
            x = PAD
            y += row_h + PAD
            row_h = 0
        placements[name] = (x, y, pw, ph)
        x += pw + PAD
        used_w = max(used_w, x)
        row_h = max(row_h, ph)

    atlas_w = max(64, used_w)
    atlas_h = max(64, y + row_h + PAD)
    atlas = Image.new("RGBA", (atlas_w, atlas_h), (0, 0, 0, 0))
    manifest_props = {}
    for name, (px, py, pw, ph) in placements.items():
        atlas.alpha_composite(items[name], (px, py))
        manifest_props[name] = {"x": px, "y": py, "w": pw, "h": ph}

    return atlas, {"version": 1, "width": atlas_w, "height": atlas_h, "props": manifest_props}


def save_verify_sheet(items: dict[str, Image.Image], out_path: Path) -> None:
    """Save dual-background (magenta + charcoal) verification contact sheet."""
    cell = 150
    cols = 4
    rows = (len(items) + cols - 1) // cols
    half_w = cols * cell
    sheet = Image.new("RGB", (half_w * 2, rows * cell), (32, 34, 40))
    d = ImageDraw.Draw(sheet)
    d.rectangle((0, 0, half_w, rows * cell), fill=(255, 0, 255))
    d.rectangle((half_w, 0, half_w * 2, rows * cell), fill=(32, 34, 40))

    for idx, (name, im) in enumerate(items.items()):
        r = idx // cols
        c = idx % cols
        thumb = resize_fit(im, cell - 24)
        tw, th = thumb.size
        ox = (cell - tw) // 2
        oy = (cell - th) // 2
        sheet.paste(thumb, (c * cell + ox, r * cell + oy), thumb)
        sheet.paste(thumb, (half_w + c * cell + ox, r * cell + oy), thumb)
        for offset in (0, half_w):
            d.text((offset + c * cell + 6, (r + 1) * cell - 16), name, fill="white")

    out_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_path)


def main() -> int:
    items: dict[str, Image.Image] = {}
    for spec in SHEET_SPECS:
        sheet_path = SHEETS_DIR / spec["file"]
        if not sheet_path.exists():
            print(f"[skip] missing sheet: {sheet_path}", file=sys.stderr)
            continue
        im = Image.open(sheet_path).convert("RGB")
        w, h = im.size
        row_bounds = spec.get("row_bounds", grid_bounds(len(spec["names"])))
        col_bounds = spec.get("col_bounds", grid_bounds(len(spec["names"][0])))
        for r, (ry0, ry1) in enumerate(row_bounds):
            y0, y1 = int(h * ry0), int(h * ry1)
            for c, (rx0, rx1) in enumerate(col_bounds):
                name = spec["names"][r][c]
                x0, x1 = int(w * rx0), int(w * rx1)
                crop = im.crop((x0, y0, x1, y1))
                rgba = cut_white_bg(crop)
                bbox = rgba.getbbox()
                if not bbox:
                    raise RuntimeError(f"Empty cutout for {name} in {sheet_path}")
                rgba = resize_fit(rgba.crop(bbox), MAX_PROP_DIM)
                items[name] = rgba

    if not items:
        print("No props extracted.", file=sys.stderr)
        return 1

    atlas, manifest = pack_atlas(items)
    OUT_PNG.parent.mkdir(parents=True, exist_ok=True)
    atlas.save(OUT_PNG, optimize=True)
    manifest["revision"] = hashlib.sha256(OUT_PNG.read_bytes()).hexdigest()[:12]
    OUT_JSON.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Built {OUT_PNG.name} ({atlas.size[0]}x{atlas.size[1]}) with {len(items)} props.")

    if len(sys.argv) > 1 and sys.argv[1] == "--verify":
        vpath = Path(sys.argv[2])
        save_verify_sheet(items, vpath)
        print(f"Saved verify sheet: {vpath}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
