#!/usr/bin/env python3
"""Draws the LORPcade app icons into tools/site/icons/ (Pillow needed; run by hand, the PNGs are committed so the site build needs nothing).

    python3 tools/make_icons.py

  icon-512.png / icon-192.png            the manifest's "any" icons (full square, the OS may round the corners)
  icon-maskable-512.png / -192.png       the manifest's "maskable" icons: the art sits inside the 80 % safe circle, so Android can crop it to any shape
  apple-touch-icon.png (180)             iOS home screen: opaque (iOS fills transparency with black) and square (iOS rounds it)
  favicon-32.png                         browser tab on browsers that do not take the SVG favicon

The picture: the site's synthwave sun over a grid floor, with the pixel L from the favicon in front.
"""
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

OUT = Path(__file__).resolve().parent / "site" / "icons"
VOID, MAGENTA, CYAN, YELLOW, ORANGE = (13, 2, 33), (255, 46, 151), (45, 226, 255), (255, 225, 77), (255, 122, 26)
S = 2048   # drawn at this size, then scaled down (smooth edges)


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def vgrad(w, h, stops):
    """Vertical gradient from [(position 0..1, colour), ...]."""
    img = Image.new("RGB", (w, h))
    px = ImageDraw.Draw(img)
    for y in range(h):
        t = y / (h - 1)
        for (p0, c0), (p1, c1) in zip(stops, stops[1:]):
            if p0 <= t <= p1:
                px.line([(0, y), (w, y)], fill=lerp(c0, c1, (t - p0) / (p1 - p0) if p1 > p0 else 0))
                break
    return img


def draw_art(scale):
    """The whole icon at S x S. `scale` shrinks the sun + letter about the centre (maskable icons need the art inside the safe zone)."""
    img = vgrad(S, S, [(0, (52, 16, 126)), (0.5, (26, 4, 80)), (1, VOID)])
    horizon = int(S * 0.70)

    # grid floor: lines converge on the middle of the horizon
    floor = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    fd = ImageDraw.Draw(floor)
    fd.rectangle([0, horizon, S, S], fill=(11, 3, 48, 255))
    line = max(3, S // 340)
    for k in range(-14, 15):
        fd.line([(S // 2 + k * S * 0.045, horizon), (S // 2 + k * S * 0.30, S)], fill=MAGENTA + (255,), width=line)
    y, step = horizon, S * 0.012
    while y < S:
        fd.line([(0, y), (S, y)], fill=MAGENTA + (255,), width=line)
        y += step
        step *= 1.32
    fade = vgrad(S, S, [(0, (255, 255, 255)), (horizon / S, (255, 255, 255)), (horizon / S + 0.02, (255, 255, 255)), (1, (90, 90, 90))]).convert("L")
    floor.putalpha(ImageChops.multiply(floor.getchannel("A"), fade))
    img.paste(floor, (0, 0), floor)

    # content group (sun + letter), scaled about the centre
    group = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    r = int(S * 0.30)
    cx, cy = S // 2, int(S * 0.49)
    sun = vgrad(2 * r, 2 * r, [(0, YELLOW), (0.08, YELLOW), (0.5, ORANGE), (0.92, MAGENTA), (1, MAGENTA)]).convert("RGBA")
    mask = Image.new("L", (2 * r, 2 * r), 0)
    md = ImageDraw.Draw(mask)
    md.ellipse([0, 0, 2 * r - 1, 2 * r - 1], fill=255)
    for a, b in ((0.56, 0.60), (0.67, 0.72), (0.79, 0.85)):          # slices cut out of the lower half
        md.rectangle([0, int(2 * r * a), 2 * r, int(2 * r * b)], fill=0)
    mask.paste(0, (0, min(int(2 * r * 0.93), horizon - (cy - r)), 2 * r, 2 * r))   # the horizon cuts the sun off
    glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    glow.paste(MAGENTA + (150,), (cx - r, cy - r), mask)
    group.alpha_composite(glow.filter(ImageFilter.GaussianBlur(S // 40)))
    group.paste(sun, (cx - r, cy - r), mask)

    # the pixel L from the favicon (M2 1h2v5h3v1H2z on an 8x8 grid): a bar and a foot
    cell = int(S * 0.07)
    depth = int(cell * 0.62)
    ox, oy = cx - int(cell * 2.5) - depth // 2, cy - int(cell * 3.3)
    def rects(dx=0, dy=0):
        return [(ox + dx, oy + dy, ox + 2 * cell + dx, oy + 6 * cell + dy), (ox + dx, oy + 4 * cell + dy, ox + 5 * cell + dx, oy + 6 * cell + dy)]
    ld = ImageDraw.Draw(group)
    for i in range(depth, 0, -1):                                     # stacked extrusion, light to dark like the wordmark
        col = lerp((224, 35, 138), (32, 5, 45), i / depth)
        for rc in rects(i, i):
            ld.rectangle(rc, fill=col + (255,))
    face = vgrad(S, S, [(0, (255, 255, 255)), (0.45, (255, 255, 255)), (0.5, (201, 247, 255)), (0.7, CYAN), (1, (21, 159, 214))]).convert("RGBA")
    fm = Image.new("L", (S, S), 0)
    fd2 = ImageDraw.Draw(fm)
    for rc in rects():
        fd2.rectangle(rc, fill=255)
    group.paste(face, (0, 0), fm)

    if scale != 1:
        size = int(S * scale)
        small = group.resize((size, size), Image.LANCZOS)
        group = Image.new("RGBA", (S, S), (0, 0, 0, 0))
        group.paste(small, ((S - size) // 2, (S - size) // 2))
    img = img.convert("RGBA")
    img.alpha_composite(group)

    # horizon line
    hd = ImageDraw.Draw(img)
    hd.rectangle([0, horizon - S // 300, S, horizon + S // 300], fill=MAGENTA + (255,))
    return img.convert("RGB")


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    normal, safe = draw_art(1.0), draw_art(0.74)
    for name, art, px in (("icon-512", normal, 512), ("icon-192", normal, 192), ("icon-maskable-512", safe, 512),
                          ("icon-maskable-192", safe, 192), ("apple-touch-icon", normal, 180), ("favicon-32", normal, 32)):
        art.resize((px, px), Image.LANCZOS).save(OUT / f"{name}.png", optimize=True)
        print(f"  {name}.png  {px}x{px}")


if __name__ == "__main__":
    main()
