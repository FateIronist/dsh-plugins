#!/usr/bin/env python3
"""通用:把指定 root 打成 LittleFS 镜像(大小默认 5MB,可用第三个参数覆盖)"""
import os, sys
from littlefs import LittleFS

ROOT = sys.argv[1]
BLOCK_SIZE = 4096
PART_SIZE = int(sys.argv[3], 0) if len(sys.argv) > 3 else 0x500000

fs = LittleFS(block_size=BLOCK_SIZE, block_count=PART_SIZE // BLOCK_SIZE,
              read_size=128, prog_size=128, lookahead_size=128, block_cycles=512)
# 预建所有目录
for dirpath, dirnames, filenames in os.walk(ROOT):
    rel_dir = os.path.relpath(dirpath, ROOT)
    if rel_dir != '.':
        parts = rel_dir.split(os.sep)
        for i in range(1, len(parts) + 1):
            p = '/'.join(parts[:i])
            try:
                fs.mkdir(p)
            except Exception:
                pass
    for fn in filenames:
        full = os.path.join(dirpath, fn)
        rel = os.path.relpath(full, ROOT).replace(os.sep, '/')
        with open(full, "rb") as fp:
            data = fp.read()
        with fs.open(rel, "wb") as out:
            out.write(data)
        print(f"added {rel} ({len(data)}B)")
img = bytes(fs.context.buffer)
assert len(img) == PART_SIZE
out = sys.argv[2]
with open(out, "wb") as fp:
    fp.write(img)
print(f"{out} {len(img)} bytes")
