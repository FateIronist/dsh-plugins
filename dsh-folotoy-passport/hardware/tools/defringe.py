#!/usr/bin/env python3
"""defringe:去 AI 抠图残留的亮边(不透明白边像素)。
判定:近透明边界(2px 内)的像素,亮度比邻近不透明像素均值高 60+ 且本身够亮 → 切透明。
用相对亮度而非绝对白色做判据, legit 白色区域(贴着同样白的邻居)不会被误伤。"""
import numpy as np
from PIL import Image


def defringe(rgba):
    a = np.asarray(rgba).copy()
    for _ in range(2):   # 亮边可能连成串,迭代两轮
        alpha = a[..., 3]
        opaque = alpha >= 128
        t = (~opaque).astype(np.uint8)
        for _ in range(2):   # 膨胀 2px
            d = np.zeros_like(t)
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    d |= np.roll(np.roll(t, dy, 0), dx, 1)
            t = d
        near = opaque & (d > 0)
        lum = a[..., :3].mean(axis=2)
        # 3x3 邻域内不透明像素的亮度均值
        cnt = np.zeros_like(lum)
        s = np.zeros_like(lum)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                sh_o = np.roll(np.roll(opaque, dy, 0), dx, 1)
                sh_l = np.roll(np.roll(lum, dy, 0), dx, 1)
                cnt += sh_o
                s += np.where(sh_o, sh_l, 0)
        nb_mean = np.where(cnt > 0, s / np.maximum(cnt, 1), 0)
        cut = near & (cnt > 0) & (lum > nb_mean + 60) & (lum > 130)
        a[..., 3] = np.where(cut, 0, alpha)
    return Image.fromarray(a)


if __name__ == '__main__':
    import sys
    src, dst = sys.argv[1], sys.argv[2]
    im = Image.open(src)
    before = (np.asarray(im.convert('RGBA'))[..., 3] >= 128).sum()
    out = defringe(im.convert('RGBA'))
    after = (np.asarray(out)[..., 3] >= 128).sum()
    out.save(dst)
    print(f'{src} → {dst},切掉 {int(before - after)} 像素')
