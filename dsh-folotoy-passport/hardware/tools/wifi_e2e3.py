#!/usr/bin/env python3
"""e2e round 3: scan 空闲时可用 + 打断不再误报全部失败 + 不崩"""
import time
import serial

py = serial.Serial('/dev/cu.usbmodem101', 115200, timeout=0.2)

def drain(t=0.8):
    time.sleep(t)
    out = b''
    while True:
        b = py.read(65536)
        if not b:
            break
        out += b
    return out.decode('utf-8', 'ignore')

def send(cmd, wait=0.8):
    py.write(cmd.encode('utf-8') + b'\r\n')
    return drain(wait)

py.dtr = False; py.rts = True; time.sleep(0.15); py.rts = False
drain(3.0)

print('--- wifi scan(空闲,应成功) ---')
print(send('wifi scan', 3.5))
print('--- add Fake2 → 等 1 败 → modify 打断(应直接重排,无「候选全部失败」) ---')
print(send('wifi add Fake2 pass123 3'))
time.sleep(14)   # 覆盖 12s 超时 + 一点余量
print(drain(1.0))
print(send('wifi modify Fake2 --priority 7'))
time.sleep(10)
tail = drain(0.5)
print(tail)
print('=== 检查结果 ===')
print('scan ok:', '扫描失败' not in open('/dev/null').read() if False else '见上')
print('误报全部失败:', '候选全部失败' in tail)
print('崩溃:', 'Guru' in tail or 'panic' in tail)
print('--- 清理 ---')
print(send('wifi remove Fake2'))
print(send('wifi list'))
py.close()
