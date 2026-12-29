"""Generate a crisp multi-resolution Windows .ico app icon for MuseCanvas Studio."""
from __future__ import annotations

from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "assets"
ASSETS.mkdir(parents=True, exist_ok=True)
OUT_ICO = ASSETS / "muse-canvas.ico"


def build_icon() -> None:
    size = 512
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # Smooth indigo -> blue -> cyan rounded squircle background
    mask = Image.new("L", (size, size), 0)
    mdraw = ImageDraw.Draw(mask)
    mdraw.rounded_rectangle([24, 24, size - 24, size - 24], radius=112, fill=255)

    grad = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    gdraw = ImageDraw.Draw(grad)
    c1 = (37, 99, 235)   # royal blue #2563EB
    c2 = (99, 102, 241)  # indigo #6366F1
    c3 = (14, 165, 233)  # sky cyan #0EA5E9
    for y in range(size):
        t = y / (size - 1)
        if t < 0.5:
            u = t * 2
            r = int(c1[0] + (c2[0] - c1[0]) * u)
            g = int(c1[1] + (c2[1] - c1[1]) * u)
            b = int(c1[2] + (c2[2] - c1[2]) * u)
        else:
            u = (t - 0.5) * 2
            r = int(c2[0] + (c3[0] - c2[0]) * u)
            g = int(c2[1] + (c3[1] - c2[1]) * u)
            b = int(c2[2] + (c3[2] - c2[2]) * u)
        gdraw.line([(0, y), (size, y)], fill=(r, g, b, 255))

    img.paste(grad, (0, 0), mask)

    # Subtle inner border highlight
    draw.rounded_rectangle([28, 28, size - 28, size - 28], radius=108, outline=(255, 255, 255, 65), width=6)

    # Flow connection lines (node graph motif)
    line_col = (255, 255, 255, 220)
    draw.line([(155, 256), (255, 168)], fill=line_col, width=16)
    draw.line([(155, 256), (255, 344)], fill=line_col, width=16)
    draw.line([(270, 168), (370, 256)], fill=(134, 239, 172, 240), width=16)
    draw.line([(270, 344), (370, 256)], fill=(134, 239, 172, 240), width=16)

    # Left input card node (white)
    draw.rounded_rectangle([88, 206, 192, 306], radius=28, fill=(255, 255, 255, 255))
    draw.rounded_rectangle([110, 232, 170, 246], radius=7, fill=(59, 130, 246, 255))
    draw.rounded_rectangle([110, 260, 154, 274], radius=7, fill=(148, 163, 184, 255))

    # Top-middle image node (warm amber badge)
    draw.rounded_rectangle([216, 118, 316, 218], radius=28, fill=(255, 255, 255, 255))
    draw.rounded_rectangle([238, 140, 294, 196], radius=16, fill=(251, 191, 36, 255))

    # Bottom-middle video node (rose play triangle)
    draw.rounded_rectangle([216, 294, 316, 394], radius=28, fill=(255, 255, 255, 255))
    draw.rounded_rectangle([238, 316, 294, 372], radius=16, fill=(244, 63, 94, 255))
    draw.polygon([(259, 332), (259, 356), (280, 344)], fill=(255, 255, 255, 255))

    # Right output sparkle node (emerald check/play circle)
    draw.ellipse([334, 204, 438, 308], fill=(16, 185, 129, 255), outline=(255, 255, 255, 255), width=10)
    draw.polygon([(374, 234), (374, 278), (410, 256)], fill=(255, 255, 255, 255))

    img.save(
        OUT_ICO,
        format="ICO",
        sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )
    print(f"Generated icon: {OUT_ICO} ({OUT_ICO.stat().st_size} bytes)")


if __name__ == "__main__":
    build_icon()
