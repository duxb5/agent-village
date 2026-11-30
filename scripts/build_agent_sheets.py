"""Build one sprite sheet + manifest per agent from scripts/agent_cast.json.

Each agent sheet has one row per motion (idle, work, think, ... sub). A row is one arca.live
Dororong con loop with its white background removed (same cut as build_subagent_sheet.py).
The cons are third-party art, so outputs stay local and are gitignored:
  assets/sprites/dororong/agent_<agent>.local.png   (cells CELL x CELL, up to MAX_FRAMES per row)
  assets/sprites/dororong/agent_<agent>.local.json  ({cell, rows: {motion: {row, frames, frameMs}}})
The app falls back to the built-in pixel sheet for any agent whose files are missing.

Usage: py -I scripts/build_agent_sheets.py <dir with <pack>_<index>.mp4 files> [agent ...]
       py -I scripts/build_agent_sheets.py --clear-gutters   (existing sheets: clear cell edges only)
"""
from __future__ import annotations

import json
import math
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from build_subagent_sheet import cut_background  # noqa: E402  (own helper, same folder)

CAST = ROOT / "scripts/agent_cast.json"
OUT_DIR = ROOT / "assets/sprites/dororong"
CELL = 128
MAX_FRAMES = 16
# Style gate: pixel-rendered loops have edges snapping to horizontal/vertical. On the 2026-11-26 cast the
# pixel-art sleep con scored 72.5% while every smooth con scored <= 32% (median 24%), and the user found it
# out of place. Mixed artists are otherwise fine.
PIXEL_EDGE_LIMIT = 45.0


GUTTER = 2  # px cleared on every cell edge


def clear_cell_gutters(sheet: Image.Image, cell: int, gutter: int = GUTTER) -> int:
    """Make the outer `gutter` px of every cell transparent; returns how many pixels were cleared.

    Browsers sample a pixel or two past the source rect when they scale a frame, so art that touches a
    cell edge (a con cropped at its border) bleeds into the neighbouring frame as a thin line.
    """
    px = sheet.load()
    w, h = sheet.size
    cleared = 0
    for y in range(h):
        edge_y = y % cell < gutter or y % cell >= cell - gutter
        for x in range(w):
            if (edge_y or x % cell < gutter or x % cell >= cell - gutter) and px[x, y][3]:
                px[x, y] = (0, 0, 0, 0)
                cleared += 1
    return cleared


def axis_edge_ratio(frame: Image.Image) -> float:
    """Percent of strong edges (inside the figure) whose direction is within 8 degrees of an axis."""
    alpha = cut_background(frame.copy()).getchannel("A").load()
    g = frame.convert("L").load()
    w, h = frame.size
    axis = total = 0
    for y in range(1, h - 1):
        for x in range(1, w - 1):
            if alpha[x, y] < 128:
                continue
            gx = (g[x + 1, y - 1] + 2 * g[x + 1, y] + g[x + 1, y + 1]) - (g[x - 1, y - 1] + 2 * g[x - 1, y] + g[x - 1, y + 1])
            gy = (g[x - 1, y + 1] + 2 * g[x, y + 1] + g[x + 1, y + 1]) - (g[x - 1, y - 1] + 2 * g[x, y - 1] + g[x + 1, y - 1])
            if math.hypot(gx, gy) < 180:
                continue
            total += 1
            angle = abs(math.degrees(math.atan2(gy, gx))) % 90
            if angle < 8 or angle > 82:
                axis += 1
    return 100 * axis / max(1, total)


def load_loop(src: Path) -> tuple[list[Image.Image], int]:
    probe = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(src)],
                           capture_output=True, text=True, check=True)
    duration_ms = round(float(probe.stdout.strip()) * 1000)
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run(["ffmpeg", "-v", "error", "-i", str(src), str(Path(tmp) / "f%04d.png")], check=True)
        files = sorted(Path(tmp).glob("f*.png"))
        count = min(MAX_FRAMES, len(files))
        picks = [files[int(i * len(files) / count)] for i in range(count)]
        frames = [cut_background(Image.open(p)).resize((CELL, CELL), Image.LANCZOS) for p in picks]
        pixel_score = axis_edge_ratio(Image.open(files[len(files) // 2]).convert("RGB"))
    if pixel_score > PIXEL_EDGE_LIMIT:
        print(f"STYLE WARNING {src.stem}: pixel-rendered ({pixel_score:.0f}% axis-aligned edges > {PIXEL_EDGE_LIMIT:.0f}%)")
    return frames, max(30, round(duration_ms / len(frames)))


def main() -> int:
    if sys.argv[1:2] == ["--clear-gutters"]:  # fix existing sheets without the source videos
        for png in sorted(OUT_DIR.glob("agent_*.local.png")):
            cell = json.loads(png.with_suffix(".json").read_text(encoding="utf-8"))["cell"]
            img = Image.open(png).convert("RGBA")
            n = clear_cell_gutters(img, cell)
            img.save(png, optimize=True)
            print(f"{png.name}: cleared {n} edge px")
        return 0
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    src_dir = Path(sys.argv[1]).resolve()
    cast = json.loads(CAST.read_text(encoding="utf-8"))
    motions = cast["motions"]
    agents = sys.argv[2:] or list(cast["agents"])
    cache: dict[str, tuple[list[Image.Image], int]] = {}
    for agent in agents:
        picks = cast["agents"][agent]
        missing = [m for m in motions if m not in picks]
        if missing:
            print(f"{agent}: missing motions {missing}")
            return 1
        sheet = Image.new("RGBA", (CELL * MAX_FRAMES, CELL * len(motions)))
        scales = cast.get("scales") or {}
        rows = {}
        for r, motion in enumerate(motions):
            key = picks[motion]
            if key not in cache:
                cache[key] = load_loop(src_dir / f"{key}.mp4")
            frames, frame_ms = cache[key]
            for c, frame in enumerate(frames):
                sheet.alpha_composite(frame, (c * CELL, r * CELL))
            row_info = {"row": r, "frames": len(frames), "frameMs": frame_ms, "source": key}
            if key in scales:
                row_info["scale"] = scales[key]
            rows[motion] = row_info
        clear_cell_gutters(sheet, CELL)
        png = OUT_DIR / f"agent_{agent}.local.png"
        sheet.save(png, optimize=True)
        manifest = {"cell": CELL, "rows": rows}
        (OUT_DIR / f"agent_{agent}.local.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"wrote {png.relative_to(ROOT)} {sheet.size} {png.stat().st_size // 1024} KB")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
