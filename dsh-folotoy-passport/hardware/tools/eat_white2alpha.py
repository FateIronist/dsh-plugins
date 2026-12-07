#!/usr/bin/env python3
"""优化版 role-eat_rice.png(白底) → 边缘洪泛白转透明 → 4×256 RGBA 供流水线使用。
只输出 alpha 修复后的中间 PNG,量化打包复用 gen_new_assets.py。"""
import numpy as np
from PIL import Image
from collections import deque

SRC = '~/Desktop/dsh/plugins/dsh-folotoy-passport/docs/texture/anim/role-eat_rice.png'
DST = '/tmp/fbk-e2e/role-eat_rice_rgba.png'

im = Image.open(SRC).convert('RGB')
a = np.asarray(im).astype(np.int16)
h, w, _ = a.shape
print('src', im.size)

TH = 248  # 三个通道都 >=TH 视为白

def is_white(p):
    return p[0] >= TH and p[1] >= TH and p[2] >= TH

# 洪泛:从所有边框白像素出发
seen = np.zeros((h, w), bool)
q = deque()
for x in range(w):
    for y in (0, h - 1):
        if is_white(a[y, x]) and not seen[y, x]:
            seen[y, x] = True; q.append((y, x))
for y in range(h):
    for x in (0, w - 1):
        if is_white(a[y, x]) and not seen[y, x]:
            seen[y, x] = True; q.append((y, x))
while q:
    y, x = q.popleft()
    for dy, dx in ((1,0),(-1,0),(0,1),(0,-1)):
        ny, nx = y+dy, x+dx
        if 0 <= ny < h and 0 <= nx < w and not seen[ny, nx] and is_white(a[ny, nx]):
            seen[ny, nx] = True; q.append((ny, nx))

print('背景像素占比 %.1f%%' % (100.0 * seen.mean()))
rgba = np.dstack([np.asarray(im), np.where(seen, 0, 255).astype(np.uint8)])
out = Image.fromarray(rgba, 'RGBA')
out.save(DST)

# 逐帧检查:边框应全透明,角色内部不应有大透明洞
for i in range(4):
    f = out.crop((i*256, 0, (i+1)*256, 256))
    fa = np.asarray(f.getchannel('A'))
    print(f'帧{i}: 透明 {100.0*(fa==0).mean():.1f}%  边框透明 {bool((fa[0]==0).all() and (fa[-1]==0).all() and (fa[:,0]==0).all() and (fa[:,-1]==0).all())}')
