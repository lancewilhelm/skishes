# /// script
# requires-python = ">=3.12,<3.14"
# dependencies = ["pillow==13.0.0", "numpy==2.5.5", "scipy==1.18.1"]
# ///
"""Traces the bubble letter sheet into the outlines that bubble letter avatars draw.

    uv run scripts/letters/trace.py

It reads scripts/letters/sheet.webp, the artist's capitals and digits on a transparent
background, and writes apps/web/src/avatar/letter-glyphs.ts. It needs potrace on the PATH
(`brew install potrace`). Run it again only when the sheet changes.

Each letter on the sheet is a white sticker border, a gray shadow, a colored body, and white
gloss. The script keeps two shapes per letter: the body outline, with its counters as holes,
and the gloss. The web app paints them in any avatar color.
"""

import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage as ndi

ROOT = Path(__file__).resolve().parents[2]
SHEET = Path(__file__).with_name("sheet.webp")
OUT = ROOT / "apps/web/src/avatar/letter-glyphs.ts"
# The letters on the sheet, in rows from the top left.
ORDER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890"
COLUMNS = 6

img = np.asarray(Image.open(SHEET).convert("RGBA")).astype(int)
rgb, alpha = img[..., :3], img[..., 3]
lightest, darkest = rgb.max(-1), rgb.min(-1)
saturation = lightest - darkest
sticker = alpha > 100
background = ~sticker

# The white border and the gray shadow have little saturation and touch the background, so
# they are outside the body. Counters and gloss are white too, but the body surrounds them.
four = ndi.generate_binary_structure(2, 1)
grays, _ = ndi.label((saturation < 70) | background, structure=four)
outside_ids = np.unique(grays[background])
outside = np.isin(grays, outside_ids[outside_ids > 0])
body = ndi.binary_opening(sticker & ~outside, iterations=1)

bodies, count = ndi.label(body)
areas = ndi.sum(body, bodies, range(1, count + 1))
boxes = ndi.find_objects(bodies)
glyphs = []
for index, area in enumerate(areas, start=1):
    if area < 3000:
        continue
    ys, xs = boxes[index - 1]
    glyphs.append({"id": index, "y0": ys.start, "y1": ys.stop, "x0": xs.start, "x1": xs.stop})
if len(glyphs) != len(ORDER):
    sys.exit(f"expected {len(ORDER)} letters on the sheet, found {len(glyphs)}")

glyphs.sort(key=lambda g: g["y0"] + g["y1"])
rows = [sorted(glyphs[i : i + COLUMNS], key=lambda g: g["x0"]) for i in range(0, len(glyphs), COLUMNS)]
# One scale for every letter: the median body height becomes 100 units. Each row's top is the
# median top of its letters, so round letters keep their overshoot and Q keeps its tail.
scale = 100.0 / float(np.median([g["y1"] - g["y0"] for g in glyphs]))
for row in rows:
    top = float(np.median([g["y0"] for g in row]))
    for g in row:
        g["top"] = top
ordered = [g for row in rows for g in row]

# The border's width: how far the sticker's edge is from the body.
distance = ndi.distance_transform_edt(~body)
edge = sticker & ~ndi.binary_erosion(sticker)
border = float(np.median(distance[edge & (distance < 60)])) * scale

NUMBER = r"-?\d*\.?\d+(?:e-?\d+)?"


def trace(mask: np.ndarray, ox: int, oy: int, g: dict) -> str:
    """Traces a mask with potrace and returns an absolute SVG path in letter units."""
    h, w = mask.shape
    with tempfile.TemporaryDirectory() as folder:
        pbm, svg = os.path.join(folder, "m.pbm"), os.path.join(folder, "m.svg")
        with open(pbm, "wb") as f:
            f.write(f"P4\n{w} {h}\n".encode() + np.packbits(mask.astype(np.uint8), axis=1).tobytes())
        subprocess.run(["potrace", "-b", "svg", "--flat", "-t", "6", "-a", "1.0", "-O", "0.6", "-u", "10", "-o", svg, pbm], check=True)
        text = Path(svg).read_text()
    tx, ty, sx, sy = map(float, re.search(rf"translate\(({NUMBER}),({NUMBER})\)\s*scale\(({NUMBER}),({NUMBER})\)", text).groups())

    def point(x: float, y: float) -> str:
        X = (sx * x + tx + ox - g["x0"]) * scale
        Y = (sy * y + ty + oy - g["top"]) * scale
        return f"{round(X, 1):g} {round(Y, 1):g}"

    out = []
    for d in re.findall(r'<path d="([^"]+)"', text):
        tokens = re.findall(rf"[MmCcLlZz]|{NUMBER}", d)
        i, command, cx, cy, start = 0, "", 0.0, 0.0, (0.0, 0.0)
        while i < len(tokens):
            if tokens[i].isalpha():
                command = tokens[i]
                i += 1
                if command in "Zz":
                    out.append("Z")
                    cx, cy = start
                    continue
            if command in "Mm":
                x, y = float(tokens[i]), float(tokens[i + 1])
                i += 2
                if command == "m":
                    x, y = cx + x, cy + y
                cx, cy, start = x, y, (x, y)
                out.append("M" + point(x, y))
                command = "l" if command == "m" else "L"
            elif command in "Ll":
                x, y = float(tokens[i]), float(tokens[i + 1])
                i += 2
                if command == "l":
                    x, y = cx + x, cy + y
                cx, cy = x, y
                out.append("L" + point(x, y))
            elif command in "Cc":
                v = [float(t) for t in tokens[i : i + 6]]
                i += 6
                if command == "c":
                    v = [v[0] + cx, v[1] + cy, v[2] + cx, v[3] + cy, v[4] + cx, v[5] + cy]
                cx, cy = v[4], v[5]
                out.append("C" + " ".join(point(v[k], v[k + 1]) for k in (0, 2, 4)))
            else:
                raise ValueError(f"unexpected path command {command}")
    return "".join(out)


lines = []
pad = 4
for char, g in zip(ORDER, ordered):
    y0, y1, x0, x1 = g["y0"] - pad, g["y1"] + pad, g["x0"] - pad, g["x1"] + pad
    shape = ndi.binary_fill_holes(bodies[y0:y1, x0:x1] == g["id"])
    sat, dark = saturation[y0:y1, x0:x1], darkest[y0:y1, x0:x1]
    # White inside the body is a counter, where the border's pure white shows through (A, B, O),
    # or gloss, which is white laid over the body and keeps a tint of the body's color.
    whites, n = ndi.label(shape & (sat < 100) & (dark > 160))
    counters = np.zeros_like(shape)
    gloss = np.zeros_like(shape)
    for k in range(1, n + 1):
        part = whites == k
        size = int(part.sum())
        if size < 25:
            continue
        core = ndi.binary_erosion(part, iterations=3)
        probe = core if core.sum() > 8 else part
        if sat[probe].mean() < 14 and dark[probe].mean() > 232 and size > 150:
            counters |= part
        else:
            gloss |= part
    counters = ndi.binary_dilation(counters, iterations=2) & shape
    solid = shape & ~counters
    gloss = ndi.binary_opening(gloss & solid, iterations=1)
    d = trace(solid, x0, y0, g)
    gl = trace(gloss, x0, y0, g) if gloss.any() else ""
    w = round((g["x1"] - g["x0"]) * scale, 1)
    h = round((g["y1"] - g["top"]) * scale, 1)
    key = char if char.isalpha() else f'"{char}"'
    lines.append(f'  {key}: {{ w: {w:g}, h: {h:g}, d: "{d}", g: "{gl}" }},')

OUT.write_text(
    "// Generated by scripts/letters/trace.py from scripts/letters/sheet.webp. Do not edit.\n"
    "// Each letter is drawn on a grid where the cap height is 100 units: `w` and `h` are its\n"
    "// size, `d` is the body's outline with its counters as holes, and `g` is the gloss.\n\n"
    "export interface LetterGlyph {\n  w: number;\n  h: number;\n  d: string;\n  g: string;\n}\n\n"
    f"/** The sticker border's width on the sheet, in the same units. */\nexport const SHEET_BORDER = {round(border, 1):g};\n\n"
    "export const LETTER_GLYPHS: Record<string, LetterGlyph> = {\n" + "\n".join(lines) + "\n};\n"
)
print(f"wrote {OUT.relative_to(ROOT)}: {len(lines)} letters, {OUT.stat().st_size} bytes")
