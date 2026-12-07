#!/usr/bin/env python3
"""4帧横条角色图(1024×256 RGBA) → FBK v1 16色I4 + json。
调色板全局一份:透明像素填主色后参与量化,映射后强制回 0 号位(恒透明)。
用法: python3 gen_role_strip.py <src.png> <动画名> <描述> [fps] [--defringe]
输出: hardware/lfs-image/anim/<动画名>.fbk / .json,预览 /tmp/fbk-e2e/<动画名>_preview.png
"""
import json
import os
import struct
import sys
from collections import Counter
from pathlib import Path

from PIL import Image

BASE = Path(__file__).resolve().parents[1]
OUT = BASE / 'lfs-image' / 'anim'
PREVIEW = Path('/tmp/fbk-e2e')
MAGIC = 0x4B424621
W = H = 256
FRAMES = 4


def to565(r, g, b):
    return ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3)


def quantize_global(frames_rgb, colors):
    """frames_rgb: [Image(RGB)] 共享调色板量化,返回 (palette15, [index map])"""
    stacked = Image.new('RGB', (frames_rgb[0].width, frames_rgb[0].height * len(frames_rgb)))
    for i, f in enumerate(frames_rgb):
        stacked.paste(f, (0, i * f.height))
    q = stacked.quantize(colors=colors, method=Image.MEDIANCUT, dither=Image.Dither.NONE)
    pal = q.getpalette()[:colors * 3]
    maps = []
    for i in range(len(frames_rgb)):
        maps.append(list(q.crop((0, i * frames_rgb[0].height,
                                frames_rgb[0].width, (i + 1) * frames_rgb[0].height)).getdata()))
    return pal, maps


def pack_fbk(path, w, h, frames_idx, pal15, fps, flags):
    pal = struct.pack('<H', 0) + b''.join(struct.pack('<H', to565(*pal15[i * 3:i * 3 + 3])) for i in range(15))
    hdr = struct.pack('<IBBBBHHHH', MAGIC, 1, 2, fps, flags, w, h, len(frames_idx), 16)
    body = bytearray()
    for idx in frames_idx:
        for y in range(h):
            row = idx[y * w:(y + 1) * w]
            for x in range(0, w, 2):
                body.append((row[x] << 4) | row[x + 1])
    with open(path, 'wb') as fp:
        fp.write(hdr + pal + bytes(body))
    return os.path.getsize(path)


def preview(path, w, h, frames_idx, pal15):
    """渲染首帧到 PNG 供人工检查"""
    pal = [(0, 0, 0)] + [tuple(pal15[i * 3:i * 3 + 3]) for i in range(15)]
    im = Image.new('RGB', (w, h))
    px = im.load()
    idx = frames_idx[0]
    for y in range(h):
        for x in range(w):
            px[x, y] = pal[idx[y * w + x]]
    im.save(path)


def main():
    argv = [a for a in sys.argv[1:] if not a.startswith('--')]
    if len(argv) < 3:
        raise SystemExit(__doc__)
    src_path, name, desc = argv[0], argv[1], argv[2]
    fps = int(argv[3]) if len(argv) > 3 else 4
    use_defringe = '--defringe' in sys.argv

    src = Image.open(src_path).convert('RGBA')
    if use_defringe:
        from defringe import defringe
        src = defringe(src)
    if src.size != (W * FRAMES, H):
        raise SystemExit(f'源图须为 {W * FRAMES}×{H},实际 {src.size}')

    frames_rgba = [src.crop((i * W, 0, (i + 1) * W, H)) for i in range(FRAMES)]
    # alpha>=128 为不透明;透明像素填主色参与量化,映射后强制回 0
    opaque_colors = []
    for f in frames_rgba:
        for r, g, b, a in f.getdata():
            if a >= 128:
                opaque_colors.append((r, g, b))
    fill = Counter(opaque_colors).most_common(1)[0][0]
    print(f'{name} 不透明像素 {len(opaque_colors)},填充色 {fill}')

    frames_rgb = []
    masks = []
    for f in frames_rgba:
        rgb = Image.new('RGB', f.size, fill)
        rgb.paste(f.convert('RGB'), mask=f.getchannel('A').point(lambda a: 255 if a >= 128 else 0))
        frames_rgb.append(rgb)
        masks.append([1 if a >= 128 else 0 for a in f.getchannel('A').getdata()])

    pal15, maps = quantize_global(frames_rgb, 15)
    frames_idx = [
        [idx[i] + 1 if m[i] else 0 for i in range(len(m))]
        for m, idx in zip(masks, maps)
    ]

    OUT.mkdir(parents=True, exist_ok=True)
    PREVIEW.mkdir(parents=True, exist_ok=True)
    size = pack_fbk(OUT / f'{name}.fbk', W, H, frames_idx, pal15, fps=fps, flags=1)
    meta = {'name': name, 'desc': desc, 'is_default': False, 'type': '角色'}
    with open(OUT / f'{name}.json', 'w', encoding='utf-8') as fp:
        json.dump(meta, fp, ensure_ascii=False)
    preview(PREVIEW / f'{name}_preview.png', W, H, frames_idx, pal15)
    print(f'{name}.fbk {size} B + json + 预览')


if __name__ == '__main__':
    main()
