"""Render the approved Drift SVG into browser-independent GIFs and stills.

Manual asset build: python -m pip install -r scripts/requirements-motion.txt
Then run: python scripts/render-drift.py
The daily contribution workflow does not rebuild artwork or need Pillow.
"""

from bisect import bisect_left
import math
from pathlib import Path
import re
import sys
import xml.etree.ElementTree as ET

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
NS = {'svg': 'http://www.w3.org/2000/svg'}
WIDTH, HEIGHT, SCALE = 640, 288, 2
FRAME_MS, SECONDS = 80, 48
# Related layer periods make the complete GIF loop seamless.
PERIODS = [24, 16, 12]


def particles(theme):
    root = ET.parse(ROOT / f'assets/particle-drift-{theme}.svg').getroot()
    live = root.find("svg:g[@class='surface']", NS)
    result = []
    for layer, group in enumerate(live):
        for node in group:
            motion = node.find('svg:animateMotion', NS)
            opacity = node.find('svg:animate', NS)
            circle = node.find('svg:circle', NS)
            xy = [float(value) for value in re.findall(r'-?\d+(?:\.\d+)?', motion.attrib['path'])]
            points = list(zip(xy[::2], xy[1::2]))
            distances = [0.0]
            for a, b in zip(points, points[1:]):
                distances.append(distances[-1] + math.hypot(b[0] - a[0], b[1] - a[1]))
            result.append({
                'points': points, 'distances': distances,
                'period': PERIODS[layer],
                'phase': -float(motion.attrib['begin'][:-1]) / float(motion.attrib['dur'][:-1]),
                'opacity': float(opacity.attrib['values'].split(';')[1]),
                'radius': float(circle.attrib['r']), 'color': circle.attrib['fill'],
            })
    return result


def position(particle, phase):
    distance = phase * particle['distances'][-1]
    index = max(1, min(len(particle['points']) - 1, bisect_left(particle['distances'], distance)))
    a, b = particle['points'][index - 1:index + 1]
    start, end = particle['distances'][index - 1:index + 1]
    fraction = (distance - start) / max(.00001, end - start)
    return a[0] + (b[0] - a[0]) * fraction, a[1] + (b[1] - a[1]) * fraction


def render(theme):
    points = particles(theme)
    background = (13, 17, 23) if theme == 'dark' else (255, 255, 255)
    palette = Image.new('P', (1, 1))
    colors = []
    for i in range(64):
        alpha = i / 63
        foreground = (191, 209, 224) if theme == 'dark' else (50, 93, 128)
        colors.extend(round(a + (b - a) * alpha) for a, b in zip(background, foreground))
    palette.putpalette(colors + [0] * (768 - len(colors)))
    frames = []
    for frame in range(round(SECONDS * 1000 / FRAME_MS)):
        time = frame * FRAME_MS / 1000
        image = Image.new('RGB', (WIDTH * SCALE, HEIGHT * SCALE), background)
        draw = ImageDraw.Draw(image)
        for particle in points:
            phase = (time / particle['period'] + particle['phase']) % 1
            x, y = position(particle, phase)
            edge = min(1, max(0, x / 96), max(0, (800 - x) / 112))
            fade = min(1, phase / .12, (1 - phase) / .12)
            alpha = particle['opacity'] * edge * fade
            rgb = tuple(int(particle['color'][i:i + 2], 16) for i in (1, 3, 5))
            color = tuple(round(a + (b - a) * alpha) for a, b in zip(background, rgb))
            x, y, radius = x * .8 * SCALE, y * .8 * SCALE, particle['radius'] * .8 * SCALE
            draw.ellipse((x - radius, y - radius, x + radius, y + radius), fill=color)
        image = image.resize((WIDTH, HEIGHT), Image.Resampling.LANCZOS)
        if frame == 0:
            image.save(ROOT / f'assets/particle-drift-{theme}.png', optimize=True)
        frames.append(image.quantize(palette=palette, dither=Image.Dither.NONE))
    destination = ROOT / f'assets/particle-drift-{theme}.gif'
    frames[0].save(destination, save_all=True, append_images=frames[1:], duration=FRAME_MS, loop=0, disposal=1, optimize=True)
    with Image.open(destination) as gif:
        assert gif.n_frames == len(frames) and gif.info['loop'] == 0
    print(f'{theme}: {len(frames)} frames, {destination.stat().st_size:,} bytes', flush=True)


def render_transparent():
    """A single transparent asset works even if GitHub overrides the OS theme."""
    points = particles('dark')
    palette = Image.new('P', (1, 1))
    colors = [0, 0, 0]  # Index zero is reserved for transparency.
    for i in range(1, 64):
        fraction = (i - 1) / 62
        colors.extend(round(a + (b - a) * fraction) for a, b in zip((64, 97, 124), (158, 187, 210)))
    palette.putpalette(colors + [0] * (768 - len(colors)))
    frames = []
    for frame in range(round(SECONDS * 1000 / FRAME_MS)):
        time = frame * FRAME_MS / 1000
        image = Image.new('RGBA', (WIDTH * SCALE, HEIGHT * SCALE), (0, 0, 0, 0))
        draw = ImageDraw.Draw(image)
        for particle in points:
            phase = (time / particle['period'] + particle['phase']) % 1
            x, y = position(particle, phase)
            edge = min(1, max(0, x / 96), max(0, (800 - x) / 112))
            fade = min(1, phase / .12, (1 - phase) / .12)
            strength = particle['opacity'] * edge * fade
            if strength <= .02:
                continue
            tint = min(1, strength / .68)
            rgb = tuple(round(a + (b - a) * tint) for a, b in zip((64, 97, 124), (158, 187, 210)))
            x, y = x * .8 * SCALE, y * .8 * SCALE
            radius = particle['radius'] * .8 * SCALE * math.sqrt(min(1, strength * 2))
            draw.ellipse((x - radius, y - radius, x + radius, y + radius), fill=(*rgb, round(min(1, strength * 2) * 255)))
        image = image.resize((WIDTH, HEIGHT), Image.Resampling.LANCZOS)
        if frame == 0:
            image.save(ROOT / 'assets/particle-drift.png', optimize=True)
        encoded = image.convert('RGB').quantize(palette=palette, dither=Image.Dither.NONE)
        transparent = image.getchannel('A').point(lambda alpha: 255 if alpha < 16 else 0)
        encoded.paste(0, mask=transparent)
        frames.append(encoded)
    destination = ROOT / 'assets/particle-drift.gif'
    # Clear each frame to transparent: otherwise moving particles leave trails.
    frames[0].save(destination, save_all=True, append_images=frames[1:], duration=FRAME_MS, loop=0, transparency=0, disposal=2, optimize=False)
    with Image.open(destination) as gif:
        assert gif.n_frames == len(frames) and gif.info['transparency'] == 0
        for index in (0, 100, len(frames) - 1):
            gif.seek(index)
            alpha = gif.convert('RGBA').getchannel('A')
            assert alpha.getpixel((0, 0)) == 0
            assert sum(alpha.histogram()[1:]) < WIDTH * HEIGHT * .03
    print(f'transparent: {len(frames)} frames, {destination.stat().st_size:,} bytes', flush=True)


if __name__ == '__main__':
    if '--opaque' in sys.argv:
        for appearance in ('dark', 'light'):
            render(appearance)
    else:
        render_transparent()
