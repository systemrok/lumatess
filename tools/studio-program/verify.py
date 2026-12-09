"""Execute a pinned 2.10 Thumb prefix against modeled firmware callbacks, offline."""
import argparse
import hashlib
import re
import struct
import sys
from pathlib import Path

from unicorn import (Uc, UcError, UC_ARCH_ARM, UC_MODE_THUMB, UC_MODE_MCLASS,
                     UC_PROT_READ, UC_PROT_WRITE, UC_PROT_EXEC, UC_HOOK_CODE)
from unicorn.arm_const import (UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2,
                               UC_ARM_REG_R3, UC_ARM_REG_PC, UC_ARM_REG_LR, UC_ARM_REG_SP)

HERE = Path(__file__).resolve().parent
PREFIX_FILE = HERE.parents[1] / 'app/resources/studio-build/program-2.10.bin'
BASE, SIZE, FRAME = 0x08060000, 4096, 1536
CFG, CTX, PHASE, WAIT = 0x2000dec0, 0x2000d814, 0x2000d800, 0x2000d804
REGISTER, BIND, INIT, CLEAR, PLOT, PRESENT, STOP = (0x08004350, 0x08004370, 0x08004800,
                                                     0x08004804, 0x08004808, 0x0800480c, 0x08004ffc)
SP = 0x20011000


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_bounded(path, limit):
    with Path(path).open('rb') as f:
        data = f.read(limit + 1)
    require(len(data) <= limit, f'{path}: exceeds {limit} bytes')
    return data


def pinned():
    prefix = read_bounded(PREFIX_FILE, SIZE-4)
    pin = read_bounded(HERE/'program-2.10.sha256', 66).decode('ascii').rstrip('\r\n')
    require(re.fullmatch('[0-9a-f]{64}', pin) and hashlib.sha256(prefix).hexdigest() == pin,
            'invalid fixed prefix resource/digest')
    return prefix


class Machine:
    def __init__(self, blob):
        prefix = pinned()
        require(blob.startswith(prefix) and len(prefix)+4 <= len(blob) <= SIZE, 'invalid payload size or prefix')
        self.u = u = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
        rx, rw = UC_PROT_READ | UC_PROT_EXEC, UC_PROT_READ | UC_PROT_WRITE
        u.mem_map(BASE, SIZE, rx)
        u.mem_write(BASE, blob)
        u.mem_map(0x2000d000, 4096, rw)
        u.mem_map(SP-4096, 4096, rw)
        u.mem_map(0x08004000, 4096, rx)
        for addr in (REGISTER, BIND, INIT, CLEAR, PLOT, PRESENT):
            u.mem_write(addr, b'\x70\x47')  # BX LR
        u.hook_add(UC_HOOK_CODE, self._callback, begin=0x08004000, end=0x08004fff)
        u.hook_add(UC_HOOK_CODE, self._deny_code, begin=BASE+len(prefix), end=BASE+SIZE-1)
        u.mem_write(CFG+0x20, b'\x2a')
        self.frame = bytearray(FRAME)

    def word(self, address, value=None):
        if value is None:
            return struct.unpack('<I', self.u.mem_read(address, 4))[0]
        self.u.mem_write(address, struct.pack('<I', value))

    def _deny_code(self, u, address, size, user):
        raise ValueError(f'attempted data execution at {address:#x}')

    def _callback(self, u, addr, size, user):
        r0 = u.reg_read(UC_ARM_REG_R0)
        self.events.append(addr)
        if addr == REGISTER:
            require(r0 == CFG, 'bad registration argument')
        elif addr == BIND:
            require(r0 == CTX, 'bad context argument')
            for slot, target in [(0x690,INIT),(0x684,CLEAR),(0x654,PLOT),(0x694,PRESENT)]:
                self.word(CTX+slot, target|1)
        elif addr == CLEAR:
            require(r0 == 0, 'expected black clear')
            self.frame[:] = bytes(FRAME)
        elif addr == PLOT:
            x,y,z,c = (r0, *(u.reg_read(reg) for reg in (UC_ARM_REG_R1,UC_ARM_REG_R2,UC_ARM_REG_R3)))
            require(max(x,y,z) < 8 and c <= 0xffffff, 'bad plot arguments')
            at = 3*(x + 8*(7-y) + 64*z)
            self.frame[at:at+3] = c.to_bytes(3,'little')
        elif addr == PRESENT:
            require(self.word(CTX+4) == 42, 'missing config handoff')
        elif addr != INIT:
            raise ValueError(f'unexpected firmware address {addr:#x}')

    def call(self, mode):
        u = self.u
        self.events = []
        u.reg_write(UC_ARM_REG_R0,mode)
        u.reg_write(UC_ARM_REG_SP,SP)
        u.reg_write(UC_ARM_REG_LR,STOP|1)
        u.emu_start(BASE|1,STOP,count=2000000,timeout=5000000)
        require(u.reg_read(UC_ARM_REG_PC) == STOP and u.reg_read(UC_ARM_REG_SP) == SP,
                'entry did not return within budget with balanced stack')
        return u.reg_read(UC_ARM_REG_R0)


def verify(bin_path, rgb_path):
    blob = read_bounded(bin_path,SIZE)
    prefix = pinned()
    require(blob.startswith(prefix) and len(blob) >= len(prefix)+4, 'wrong prefix or missing header')
    data = blob[len(prefix):]
    size,n = struct.unpack_from('<HH',data)
    require(4 <= size <= len(data) and 1 <= n <= 1024, 'invalid declared size/loop')
    require(len(data) in (size,(size+3)&~3) and not any(data[size:]), 'unexpected trailing bytes')
    # Count records independently, so extra or missing colliding draws are detected too.
    at, records = 4, 0
    while at < size:
        require(at+6 <= size and records < 8, 'invalid plot header/count')
        lengths = data[at+3:at+6]
        require(min(lengths) >= 1 and max(lengths) <= 64, 'expression length outside 1..64')
        at += 6 + sum(lengths)
        records += 1
    require(at == size, 'record overrun')
    rgb = read_bounded(rgb_path,FRAME*n)
    require(len(rgb) == FRAME*n, f'expected {FRAME*n} RGB bytes')
    m = Machine(blob)
    m.word(PHASE,123); m.word(WAIT,123)
    require(m.call(0) == 1 and m.events == [REGISTER,BIND,INIT] and m.word(PHASE) == m.word(WAIT) == 0, 'init failed')
    for step in range(n+1):
        phase = step % n
        require(m.call(1) == 1 and m.events == [REGISTER,BIND,CLEAR]+[PLOT]*(8*records)+[PRESENT],
                f'phase {phase}: rejected program or incorrect draw sequence')
        expected = rgb[phase*FRAME:(phase+1)*FRAME]
        if expected != m.frame:
            j = next(j for j in range(FRAME) if expected[j] != m.frame[j])
            raise ValueError(f'step {step}, phase {phase}, RGB byte {j}: expected {expected[j]}, got {m.frame[j]}')
        nxt = (phase+1)%n
        require(m.word(PHASE) == nxt and m.word(WAIT) == 1599, 'incorrect phase/hold reload')
        require(m.call(1) == 1 and m.events == [REGISTER,BIND] and m.word(WAIT) == 1598 and m.word(PHASE) == nxt,
                'first hold tick failed')
        m.word(WAIT,1)  # Skip only intervening no-draw ticks; execute the last one.
        require(m.call(1) == 1 and m.events == [REGISTER,BIND] and m.word(WAIT) == 0 and m.word(PHASE) == nxt,
                'last hold tick failed')
    return f'PASS: {n} phases + wrap, {n+1} RGB frames, {records} plot records; native Thumb / modeled firmware ABI'


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('binary',type=Path); parser.add_argument('rgb',type=Path)
    args = parser.parse_args()
    try:
        print(verify(args.binary,args.rgb))
    except (ValueError, OSError, UcError) as err:
        sys.exit(f'FAIL: {err}')
