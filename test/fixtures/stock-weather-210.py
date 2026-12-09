"""Optional offline evidence replay. Pass the retained 2.10 image and producer RAM, in that order.
Requires Unicorn. No network, external flash, device I/O or file writes.
"""
import hashlib
import struct
import sys
from pathlib import Path

from unicorn import Uc, UC_ARCH_ARM, UC_MODE_MCLASS, UC_MODE_THUMB, UC_HOOK_CODE, UC_PROT_READ, UC_PROT_EXEC
from unicorn.arm_const import UC_ARM_REG_LR, UC_ARM_REG_PC, UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2, UC_ARM_REG_SP


def pinned(path, digest):
    data = Path(path).read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f'Incorrect evidence file: {path}')
    return data


def replay(fw, ram, temp, unit, expected_text):
    base, sram, stop = 0x08003000, 0x20000000, 0x08070000
    cpu = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
    cpu.mem_map(0x08000000, 0x80000)
    cpu.mem_write(base, fw)
    cpu.mem_protect(0x08000000, 0x80000, UC_PROT_READ | UC_PROT_EXEC)
    cpu.mem_map(sram, len(ram))
    cpu.mem_write(sram, ram)
    # Idle response slot; the component RAM snapshot has no initialized communications slot.
    cpu.mem_write(sram + 8, struct.pack('<I', sram + 0x1b000))
    packet = struct.pack('>BIHBBBB4x2s', 0xb0, 2643743, 258, temp, 82, 44, unit, b'\r\n')
    msg = b'+IPD,0,17:' + packet
    cpu.mem_write(sram + 0x1d56, msg)
    cpu.mem_write(sram + 0x58, struct.pack('<H', len(msg)))
    calls, texts = [], []
    read = lambda addr, size: bytes(cpu.mem_read(addr, size))

    def hook(_, pc, size, data):
        if pc in (0x0800ccac, 0x0800a5dc):  # Omit diagnostic output and icon selection only.
            cpu.reg_write(UC_ARM_REG_PC, cpu.reg_read(UC_ARM_REG_LR))
        if pc == 0x080067e4:  # Observe the arguments; let the original reply builder execute.
            calls.append(tuple(cpu.reg_read(r) for r in (UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2)))
        if pc == 0x08008a10:  # Stop at the text-renderer input, not the presented LED buffer.
            texts.append(read(cpu.reg_read(UC_ARM_REG_R0), 24).split(b'\0', 1)[0])
            cpu.emu_stop()

    cpu.hook_add(UC_HOOK_CODE, hook)

    def call(pc):
        cpu.reg_write(UC_ARM_REG_SP, sram + 0x1e000)
        cpu.reg_write(UC_ARM_REG_LR, stop | 1)
        cpu.emu_start(pc | 1, stop, count=150000)

    call(0x0800e7a4)
    assert cpu.reg_read(UC_ARM_REG_PC) == stop and calls == [(3, 0xb0, 0)]
    assert read(sram + 0xd0, 2) == b'\x06\0'
    ack = read(sram + 0x2956, 6)
    assert ack == bytes.fromhex('00 00 b0 00 0d 0a')
    assert read(sram + 0x3da4 + 0x64, 10) == struct.pack('<IHBBBB', 2643743, 258, temp, 82, 44, unit)
    call(0x0800ca14)
    assert texts == [expected_text]
    print(f'temp={temp} flag={unit} ack={ack.hex(" ")} renderer-input={texts[0].decode()}')


if __name__ == '__main__':
    if not __debug__ or len(sys.argv) != 3:
        sys.exit('Use unoptimized Python: stock-weather-210.py <firmware> <producer-ram>')
    image = pinned(sys.argv[1], 'b0d793a5b1721824a8956454794e60f05d72bbb28a2210efdd44869462b2c52d')
    ram = pinned(sys.argv[2], 'fad29df7dbcec9d39449fb5a239bf018237f1fe5cc2217b6aaebe0a900e3c9bd')
    for args in [(120, 0, b'20C82%'), (120, 1, b'68F82%'), (97, 0, b'-3C82%'), (97, 1, b'52455F82%')]:
        replay(image, ram, *args)
