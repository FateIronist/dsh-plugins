#!/usr/bin/env python3
"""吃米饭(4帧角色) + 雨天室内窗口(静态背景) → FBK v1 16色I4。
调色板全局一份:透明像素填主色后参与量化,映射后强制回 0 号位(恒透明)。"""
import struct, json, os
from PIL import Image

MAGIC = 0x4B424621
BASE = '~/Desktop/dsh/plugins/dsh-folotoy-passport/hardware'
SRC = f'{BASE}/texture/anim'
OUT = f'{BASE}/lfsroot/anim'

def to565(r, g, b):
    return ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3)

def quantize_global(frames_rgb, colors):
    """frames_rgb: [Image(RGB)] 共享调色板量化,返回 (palette15, [index map])"""
    stacked = Image.new('RGB', (frames_rgb[0].width, frames_rgb[0].height * len(frames_rgb)))
    for i, f in enumerate(frames_rgb):
        stacked.paste(f, (0, i * f.height))
    q = stacked.quantize(colors=colors, method=Image.MEDIANCUT, dither=Image.NONE)
    pal = q.getpalette()[:colors * 3]
    maps = []
    for i in range(len(frames_rgb)):
        maps.append(list(q.crop((0, i * frames_rgb[0].height,
                                frames_rgb[0].width, (i + 1) * frames_rgb[0].height)).getdata()))
    return pal, maps

def pack_fbk(path, w, h, frames_idx, pal15, fps, flags):
    pal = struct.pack('<H', 0) + b''.join(struct.pack('<H', to565(*pal15[i*3:i*3+3])) for i in range(15))
    hdr = struct.pack('<IBBBBHHHH', MAGIC, 1, 2, fps, 0, w, h, len(frames_idx), 16)
    body = bytearray()
    for idx in frames_idx:
        for y in range(h):
            row = idx[y*w:(y+1)*w]
            for x in range(0, w, 2):
                body.append((row[x] << 4) | row[x+1])
    with open(path, 'wb') as fp:
        fp.write(hdr + pal + bytes(body))
    return os.path.getsize(path)

def preview(path, w, h, frames_idx, pal15):
    """渲染首帧到 PNG 供人工检查"""
    pal = [(0, 0, 0)] + [tuple(pal15[i*3:i*3+3]) for i in range(15)]
    im = Image.new('RGB', (w, h))
    px = im.load()
    idx = frames_idx[0]
    for y in range(h):
        for x in range(w):
            px[x, y] = pal[idx[y*w+x]]
    im.save(path)

# ---------- 吃米饭:1024x256 → 4×256x256(源图须已去边,见 tools/defringe.py) ----------
src = Image.open(f'{SRC}/role-eat_rice.png')
frames_rgba = [src.crop((i*256, 0, (i+1)*256, 256)) for i in range(4)]
# alpha>=128 为不透明;透明像素填主色参与量化,映射后强制回 0
opaque_colors = []
for f in frames_rgba:
    for r, g, b, a in f.getdata():
        if a >= 128:
            opaque_colors.append((r, g, b))
from collections import Counter
fill = Counter(opaque_colors).most_common(1)[0][0]
print(f'吃米饭 不透明像素 {len(opaque_colors)},填充色 {fill}')
frames_rgb = []
masks = []
for f in frames_rgba:
    rgb = Image.new('RGB', f.size, fill)
    rgb.paste(f.convert('RGB'), mask=f.getchannel('A').point(lambda a: 255 if a >= 128 else 0))
    frames_rgb.append(rgb)
    masks.append([1 if a >= 128 else 0 for a in f.getchannel('A').getdata()])

pal15, maps = quantize_global(frames_rgb, 15)
frames_idx = []
for m, idx in zip(masks, maps):
    frames_idx.append([idx[i] + 1 if m[i] else 0 for i in range(len(m))])

size = pack_fbk(f'{OUT}/吃米饭.fbk', 256, 256, frames_idx, pal15, fps=4, flags=1)
json.dump({"name": "吃米饭", "desc": "大肥鱼坐着吃一锅米饭,咀嚼循环(16色)",
           "is_default": False}, open(f'{OUT}/吃米饭.json', 'w'), ensure_ascii=False)
preview('/tmp/fbk-e2e/eat_preview.png', 256, 256, frames_idx, pal15)
print(f'吃米饭.fbk {size} B + json + 预览')

# ---------- 雨天室内窗口:已在 lfsroot12,不重跑 ----------
if os.environ.get('RERUN_RAIN'):
    src = Image.open(f'{SRC}/back-rain_window.png').convert('RGB').resize((240, 320), Image.LANCZOS)
    pal15, maps = quantize_global([src], 15)
    bg_idx = [i + 1 for i in maps[0]]          # 0 号位保留,实际像素 1..15
    size = pack_fbk(f'{OUT}/雨天室内窗口.fbk', 240, 320, [bg_idx], pal15, fps=0, flags=0)
    json.dump({"name": "雨天室内窗口", "desc": "雨夜室内望向霓虹城市窗台,静态(16色)",
               "is_default": False, "type": "背景"}, open(f'{OUT}/雨天室内窗口.json', 'w'), ensure_ascii=False)
    preview('/tmp/fbk-e2e/rain_preview.png', 240, 320, [bg_idx], pal15)
    print(f'雨天室内窗口.fbk {size} B + json + 预览')
