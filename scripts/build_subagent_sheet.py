"""Build a character skin sheet from a looping Dororong MP4 (white background).

Source: arca.live Dororong emoticon (yellow kindergarten hat + backpack walk), chosen by the
user for subagent sessions on 2026-11-26. It is third-party art, so the output stays local:
assets/sprites/dororong/subagent_walk.local.png is gitignored and the app falls back to the
main pixel sheet when it is missing.

Also used for the per-agent skins (same arca.live pack 42615, chosen 2026-11-26):
  claude = #65 yellow bear costume dance, codex = #83 pig costume + teal scarf,
  antigravity = #85 blue pastel panda hoodie walk, muse = #86 bunny hoodie eating noodles.

Usage: py -I scripts/build_subagent_sheet.py <loop.mp4> [name]
  name defaults to "subagent_walk"; output is assets/sprites/dororong/<name>.local.png
  (per-agent skins use name "skin_<agent>").
Output: up to 24 frames x 1 row, 200x200 cells, transparent background. Prints the loop length so the
app can play it at the original speed.
"""
from __future__ import annotations

import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "assets/sprites/dororong"
FRAMES = 24  # use every source frame up to 24 so loops stay smooth
CELL = 200


def is_background(px) -> bool:
    r, g, b = px[:3]
    return min(r, g, b) > 168 and max(r, g, b) - min(r, g, b) < 26


GAP_CLOSE_PX = 3  # outline gaps up to ~2x this wide no longer let the fill leak into the body


def _restore_leaks(img: Image.Image, original: Image.Image) -> None:
    """Undo fill that leaked through small outline gaps (faint-line cons, e.g. 45165_40).

    Grow the kept figure by GAP_CLOSE_PX, find what is still reachable from the frame edges, grow that
    back by the same amount, and restore every removed pixel outside that true-outside band."""
    w, h = img.size
    size = 2 * GAP_CLOSE_PX + 1
    grown = img.getchannel("A").point(lambda v: 255 if v else 0).filter(ImageFilter.MaxFilter(size)).load()
    outside = Image.new("L", (w, h), 0)
    out_px = outside.load()
    stack = [(x, y) for x in range(w) for y in (0, h - 1)] + [(x, y) for y in range(h) for x in (0, w - 1)]
    while stack:
        x, y = stack.pop()
        if x < 0 or y < 0 or x >= w or y >= h or out_px[x, y] or grown[x, y]:
            continue
        out_px[x, y] = 255
        stack.extend(((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)))
    band = outside.filter(ImageFilter.MaxFilter(size)).load()
    px, orig = img.load(), original.load()
    for y in range(h):
        for x in range(w):
            if px[x, y][3] == 0 and not band[x, y]:
                px[x, y] = orig[x, y]


def cut_background(img: Image.Image) -> Image.Image:
    """Flood-fill near-white / light-gray (incl. the ground shadow) from the frame edges.
    The dark outline stops the fill, so the white body inside stays opaque."""
    img = img.convert("RGBA")
    original = img.copy()
    w, h = img.size
    px = img.load()
    seen = bytearray(w * h)
    stack = [(x, y) for x in range(w) for y in (0, h - 1)] + [(x, y) for y in range(h) for x in (0, w - 1)]
    while stack:
        x, y = stack.pop()
        if x < 0 or y < 0 or x >= w or y >= h or seen[y * w + x]:
            continue
        seen[y * w + x] = 1
        if not is_background(px[x, y]):
            continue
        px[x, y] = (0, 0, 0, 0)
        stack.extend(((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)))
    _restore_leaks(img, original)
    # Drop isolated specks (<12 px) left from the shadow's soft edge.
    alpha = img.getchannel("A").load()
    visited = bytearray(w * h)
    for sy in range(h):
        for sx in range(w):
            if alpha[sx, sy] == 0 or visited[sy * w + sx]:
                continue
            comp, todo = [], [(sx, sy)]
            while todo:
                x, y = todo.pop()
                if x < 0 or y < 0 or x >= w or y >= h or visited[y * w + x] or alpha[x, y] == 0:
                    continue
                visited[y * w + x] = 1
                comp.append((x, y))
                todo.extend(((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)))
            if len(comp) < 12:
                for x, y in comp:
                    px[x, y] = (0, 0, 0, 0)
    return img


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    src = Path(sys.argv[1]).resolve()
    out = OUT_DIR / f"{sys.argv[2] if len(sys.argv) > 2 else 'subagent_walk'}.local.png"
    probe = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(src)],
                           capture_output=True, text=True, check=True)
    duration_ms = round(float(probe.stdout.strip()) * 1000)
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run(["ffmpeg", "-v", "error", "-i", str(src), str(Path(tmp) / "f%04d.png")], check=True)
        frames = sorted(Path(tmp).glob("f*.png"))
        count = min(FRAMES, len(frames))  # short loops keep every source frame, no duplicates
        picks = [frames[int(i * len(frames) / count)] for i in range(count)]
        sheet = Image.new("RGBA", (CELL * count, CELL))
        for i, path in enumerate(picks):
            frame = cut_background(Image.open(path)).resize((CELL, CELL), Image.LANCZOS)
            sheet.alpha_composite(frame, (i * CELL, 0))
    out.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out, optimize=True)
    print("wrote", out.relative_to(ROOT), sheet.size, f"frames {count}, loop {duration_ms} ms -> frameMs {round(duration_ms / count)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
