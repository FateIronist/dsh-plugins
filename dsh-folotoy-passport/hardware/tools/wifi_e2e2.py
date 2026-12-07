#!/usr/bin/env python3
"""串口 e2e:重启持久化 + scan + remove 验证"""
import time, sys
import serial

PORT = '/dev/cu.usbmodem101'
py = serial.Serial(PORT, 115200, timeout=0.2)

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

def reset():
    py.dtr = False; py.rts = True; time.sleep(0.15); py.rts = False
    return drain(3.0)

print('=' * 50)
print('--- 重启后 wifi list(持久化验证) ---')
log = reset()
print(log[-600:])
print(send('wifi list'))
print('=' * 50)
print('--- wifi scan(真实 AP) ---')
print(send('wifi scan', 3.5))
print('=' * 50)
print('--- wifi remove TestNet ---')
print(send('wifi remove TestNet'))
print(send('wifi list'))
print('=' * 50)
print('--- 打断日志验证: add 一个假网,等一次失败后 modify,不应出现「候选全部失败」---')
print(send('wifi add Fake2 pass123 3'))
time.sleep(2)  # 让任务跑一会,至少一次失败
print(drain(1.0))
print(send('wifi modify Fake2 --priority 7'))
time.sleep(8)
print(drain(0.5))
print('=' * 50)
print('--- 清理 ---')
print(send('wifi remove Fake2'))
print(send('wifi list'))
py.close()
