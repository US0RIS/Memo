#!/usr/bin/env python3
"""Build the MemoSpace images and export the interface icons (needs Pillow).

Nothing here is packaged with the plugin. Inputs are in source/."""
import re
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1] / 'examples' / 'shorts-player'
SAFE = (4, 44)          # 40 x 40 inside the 48 x 48 canvas
SCALE, EXPORT = 32, 192  # supersampling, final pixels

# One symbol for both icons: the video being watched and the next ones behind.
# Shapes: ('line', points, stroke), ('box', x0, y0, x1, y1, radius, stroke) or
# ('fill', x0, y0, x1, y1, radius) or ('poly', points, rounding stroke).
def phone_icon():
    blue, soft = (0, 136, 255, 255), (224, 241, 255, 255)
    return [(soft, ('fill', 4, 4, 44, 44, 10)), (blue, ('fill', 11, 12, 27, 36, 4)), (blue, ('line', [(31.5, 17), (31.5, 31)], 3)),
            (blue, ('line', [(36.5, 20.5), (36.5, 27.5)], 3)), ((255, 255, 255, 255), ('poly', [(17, 20.4), (17, 27.6), (22.6, 24)], 1.6))]

def launcher_icon():
    ink = (0, 0, 0, 230)  # black at 90%
    return [(ink, ('box', 6, 6, 26, 42, 5, 4)), (ink, ('line', [(34, 12), (34, 36)], 4)), (ink, ('line', [(42, 18), (42, 30)], 4)),
            (ink, ('poly', [(14, 20.5), (14, 27.5), (19, 24)], 4))]

def draw(shapes):
    out = Image.new('RGBA', (48 * SCALE,) * 2)
    for color, (kind, *a) in shapes:
        mask = Image.new('L', out.size); d = ImageDraw.Draw(mask)
        s = lambda v: v * SCALE
        def path(points, w):
            p = [(s(x), s(y)) for x, y in points]; d.line(p, fill=255, width=round(s(w)) - 1); r = s(w) / 2  # Pillow draws one more pixel
            for x, y in p: d.ellipse((x - r, y - r, x + r - 1, y + r - 1), fill=255)
        if kind == 'fill': d.rounded_rectangle((s(a[0]), s(a[1]), s(a[2]) - 1, s(a[3]) - 1), s(a[4]), fill=255)
        elif kind == 'box':
            h = a[5] / 2; d.rounded_rectangle((s(a[0] - h), s(a[1] - h), s(a[2] + h) - 1, s(a[3] + h) - 1), s(a[4] + h), fill=255)
            d.rounded_rectangle((s(a[0] + h), s(a[1] + h), s(a[2] - h) - 1, s(a[3] - h) - 1), s(max(0, a[4] - h)), fill=0)
        elif kind == 'line': path(a[0], a[1])
        else: d.polygon([(s(x), s(y)) for x, y in a[0]], fill=255); path(a[0] + a[0][:1], a[1])
        out.alpha_composite(Image.composite(Image.new('RGBA', out.size, color), Image.new('RGBA', out.size), mask))
    x0, y0, x1, y1 = (v / SCALE for v in out.getchannel('A').getbbox())
    assert min(x0, y0) >= SAFE[0] and max(x1, y1) <= SAFE[1], ('outside the safe area', x0, y0, x1, y1)
    # Premultiplied averaging keeps edges free of dark fringes.
    return out.convert('RGBa').resize((EXPORT, EXPORT), Image.BOX).convert('RGBA')

def svg(shapes):
    out = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="none" stroke-linecap="round" stroke-linejoin="round">']
    for (r, g, b, a), (kind, *v) in shapes:
        c, o = f'#{r:02X}{g:02X}{b:02X}', '' if a == 255 else ' opacity=".9"'
        pts = lambda p: ' '.join(f'{x},{y}' for x, y in p)
        if kind == 'fill': out.append(f'<rect x="{v[0]}" y="{v[1]}" width="{v[2]-v[0]}" height="{v[3]-v[1]}" rx="{v[4]}" fill="{c}"{o}/>')
        elif kind == 'box': out.append(f'<rect x="{v[0]}" y="{v[1]}" width="{v[2]-v[0]}" height="{v[3]-v[1]}" rx="{v[4]}" stroke="{c}" stroke-width="{v[5]}"{o}/>')
        elif kind == 'line': out.append(f'<polyline points="{pts(v[0])}" stroke="{c}" stroke-width="{v[1]}"{o}/>')
        else: out.append(f'<polygon points="{pts(v[0])}" fill="{c}" stroke="{c}" stroke-width="{v[1]}"{o}/>')
    return '\n'.join(out + ['</svg>', ''])

def glasses_screenshot():
    """The lenses add green light, so gray level becomes the opacity of green."""
    gray = Image.open(HERE / 'source' / 'glasses-gray.png').convert('L')
    assert gray.size == (600, 350)
    out = Image.new('RGBA', gray.size, (0, 240, 0, 0)); out.putalpha(gray)
    return out

def promo(screen):
    k, size = 2, (700, 526)
    photo = Image.open(HERE / 'source' / 'background.jpg').convert('RGB')
    w = max(size[0], round(photo.width * size[1] / photo.height)); h = max(size[1], round(photo.height * w / photo.width))
    photo = photo.resize((w, h), Image.LANCZOS)
    x, y = (w - size[0]) // 2, (h - size[1]) // 2
    pad = 60  # blur real surroundings, not a repeated border
    big = Image.new('RGB', (size[0] + 2 * pad, size[1] + 2 * pad)); big.paste(photo, (pad - x, pad - y))
    for edge in range(pad):  # extend where the photo ends
        if y == 0: big.paste(big.crop((0, pad, big.width, pad + 1)), (0, edge)); big.paste(big.crop((0, pad + size[1] - 1, big.width, pad + size[1])), (0, pad + size[1] + edge))
    out = big.filter(ImageFilter.GaussianBlur(6 * k)).crop((pad, pad, pad + size[0], pad + size[1]))
    out = Image.blend(out, Image.new('RGB', size), 0.5).convert('RGBA')
    shot = screen.convert('RGBa').resize((252 * k, 147 * k), Image.LANCZOS).convert('RGBA')
    out.alpha_composite(shot, (49 * k, 30 * k))
    assert 30 + 147 <= 263 - 72
    return out.convert('RGB')

def main():
    for name, shapes in (('phone-icon', phone_icon()), ('glasses-icon', launcher_icon())):
        draw(shapes).save(HERE / f'{name}.png', optimize=True); (HERE / f'{name}.svg').write_text(svg(shapes))
    screen = glasses_screenshot(); screen.save(HERE / 'glasses-screenshot.png', optimize=True)
    promo(screen).save(HERE / 'promo.png', optimize=True)
    (HERE / 'icons').mkdir(exist_ok=True)
    for name, body in re.findall(r"^  (\w+): '(.*)',$", (APP / 'icons.js').read_text(), re.M):
        (HERE / 'icons' / f'{name}.svg').write_text(f'<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48" fill="none" stroke="#000" stroke-opacity=".9" stroke-width="4" stroke-linecap="round" stroke-linejoin="round">{body}</svg>\n')
    for f in sorted(HERE.glob('*.png')): im = Image.open(f); print(f.name, im.size, im.mode)

main()
