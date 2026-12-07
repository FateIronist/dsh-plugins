#!/usr/bin/env python3
"""把 lfs-image 打成 storage.img；凭据从环境变量注入，不提交进仓库。

用法：
  set -a; source .env; set +a   # .env 见 hardware/.env.example
  python3 tools/pack_storage.py

环境变量：
  FOLOTOY_WIFI_NETWORKS   JSON 数组，覆盖 wifi.json 的 networks
  FOLOTOY_WS_URL          覆盖 ws.json 的 url
  FOLOTOY_WS_TOKEN        覆盖 ws.json 的 token（可为空）
  FOLOTOY_WS_DEVICE_NAME  覆盖 ws.json 的 device_name
  FOLOTOY_STORAGE_SIZE    镜像大小（默认 0x500000 = 5MB）

未设置的变量沿用 lfs-image 里的占位值；*.example 不打包。
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent          # hardware/tools
HW = HERE.parent                                # hardware
SRC = HW / 'lfs-image'
OUT = HW / 'storage.img'
SIZE = os.environ.get('FOLOTOY_STORAGE_SIZE', '0x500000')


def override_json(path: Path, env_map: dict[str, str]) -> None:
    data = json.loads(path.read_text(encoding='utf-8'))
    for env_key, field in env_map.items():
        value = os.environ.get(env_key)
        if value:
            data[field] = value
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp) / 'lfsroot'
    shutil.copytree(SRC, root)
    for example in root.rglob('*.example'):
        example.unlink()

    if os.environ.get('FOLOTOY_WIFI_NETWORKS'):
        wifi_path = root / 'wifi.json'
        wifi = json.loads(wifi_path.read_text(encoding='utf-8'))
        wifi['networks'] = json.loads(os.environ['FOLOTOY_WIFI_NETWORKS'])
        wifi_path.write_text(json.dumps(wifi, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')

    override_json(root / 'ws.json', {
        'FOLOTOY_WS_URL': 'url',
        'FOLOTOY_WS_TOKEN': 'token',
        'FOLOTOY_WS_DEVICE_NAME': 'device_name',
    })

    subprocess.run([sys.executable, str(HERE / 'mkimg.py'), str(root), str(OUT), SIZE], check=True)

print(f'打包完成：{OUT}')
