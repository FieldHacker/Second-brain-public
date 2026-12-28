"""Builds app/icon.ico: black hole, redrawn per size (small sizes simplified so they stay crisp).
Run: python3 tools/make-icon.py"""
from PIL import Image, ImageDraw, ImageFilter
import math
SS = 8
def draw(size):
    S = size * SS
    k = S / 256
    small = size <= 32
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    bg = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(bg)
    # background disc (radial look via stacked circles)
    n = 24
    for i in range(n):
        t = i / (n - 1)
        r = 124 * (1 - t)
        c = tuple(int(a + (b - a) * t) for a, b in zip((5, 6, 15), (42, 26, 61)))
        d.ellipse([(128 - r) * k, (128 - r) * k, (128 + r) * k, (128 + r) * k], fill=c + (255,))
    # glow
    glow = Image.new('RGBA', (S, S), (0, 0, 0, 0)); g = ImageDraw.Draw(glow)
    gr = 100 if small else 92
    for i in range(20):
        t = i / 19; r = gr * (1 - t)
        g.ellipse([(128 - r) * k, (128 - r) * k, (128 + r) * k, (128 + r) * k], fill=(255, 150, 60, int(14 * (1 if small else 1))))
    bg = Image.alpha_composite(bg, glow)
    d = ImageDraw.Draw(bg)
    # disk ring: thicker and brighter at small sizes
    ry = 30 if small else 28
    w = 22 if size <= 24 else (18 if small else 10)
    def ring(front):
        layer = Image.new('RGBA', (S, S), (0, 0, 0, 0)); ld = ImageDraw.Draw(layer)
        ld.ellipse([(128 - 112) * k, (132 - ry) * k, (128 + 112) * k, (132 + ry) * k], outline=(255, 176, 70, 255), width=int(w * k))
        if not front:
            return layer
        m = Image.new('L', (S, S), 0); ImageDraw.Draw(m).rectangle([0, 128 * k, S, S], fill=255)
        layer.putalpha(Image.composite(layer.getchannel('A'), Image.new('L', (S, S), 0), m)); return layer
    bg = Image.alpha_composite(bg, ring(False))
    d = ImageDraw.Draw(bg)
    # lensed arc over the top
    aw = int((16 if size <= 24 else 12 if small else 8) * k)
    d.arc([68 * k, 66 * k, 188 * k, 190 * k], 180, 360, fill=(255, 211, 138, 255), width=aw)
    # shadow + photon ring
    sr = 48 if small else 45
    d.ellipse([(128 - sr) * k, (128 - sr) * k, (128 + sr) * k, (128 + sr) * k], fill=(0, 0, 0, 255), outline=(255, 241, 208, 255), width=int((6 if small else 3) * k))
    bg = Image.alpha_composite(bg, ring(True))
    # circular mask
    mask = Image.new('L', (S, S), 0); ImageDraw.Draw(mask).ellipse([2 * k, 2 * k, 254 * k, 254 * k], fill=255)
    bg.putalpha(Image.composite(bg.getchannel('A'), Image.new('L', (S, S), 0), mask))
    return bg.resize((size, size), Image.LANCZOS)
sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
imgs = [draw(s) for s in sizes]
imgs[-1].save('app/icon.ico', format='ICO', sizes=[(s, s) for s in sizes], append_images=imgs[:-1])
imgs[0].resize((128,128), Image.NEAREST).save('/tmp/i16.png'); imgs[3].resize((128,128), Image.NEAREST).save('/tmp/i32.png'); imgs[-1].save('/tmp/i256.png')
