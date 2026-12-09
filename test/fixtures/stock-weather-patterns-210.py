"""Offline stock Weather selector/shape checks. python -B <this file> <ER_IROM1_2_10.bin>
Requires Capstone; input files are read-only. This does not execute an animation.
"""
import hashlib
import json
import struct
import sys
from pathlib import Path

from capstone import Cs, CS_ARCH_ARM, CS_MODE_MCLASS, CS_MODE_THUMB


def verify(image, factory):
    assert hashlib.sha256(image).hexdigest() == 'b0d793a5b1721824a8956454794e60f05d72bbb28a2210efdd44869462b2c52d'
    base = 0x08003000
    def read(addr, n):
        return image[addr-base:addr-base+n]
    cpu = Cs(CS_ARCH_ARM, CS_MODE_MCLASS | CS_MODE_THUMB)
    def instruction(addr):
        return next(cpu.disasm(read(addr,4), addr))
    def target(table, icon):
        branch = instruction(table + 2*read(table+icon,1)[0])
        if branch.mnemonic == 'bx' and branch.op_str == 'lr':return None
        assert branch.mnemonic == 'b.w'
        return int(branch.op_str[1:], 0)
    for addr, op, arg in [(0x0800ca54,'ldrh.w','r0, [r2, #0x68]'),(0x0800ca58,'bl','#0x800a5dc'),
                         (0x0800cb44,'ldrh.w','r0, [r4, #0x68]'),(0x0800cb4e,'b.w','#0x800a7fc')]:
        i=instruction(addr);assert (i.mnemonic,i.op_str)==(op,arg)
    for start in (0x0800a5dc,0x0800a7fc):
        assert instruction(start).op_str=='r0, #0x13' and instruction(start+2).mnemonic=='bhs'
        assert instruction(start+4).mnemonic=='tbb'
    # Offsets from 0x08000000 for setup / draw. None is the no-op return.
    expected=[(0xba34,None),(0xba34,0xb80c),(0x8da4,0x8d24),(0x70e0,0x41bc),(0x70e0,0x41bc),
              (0xa4d0,0x41bc),(0x4168,0x41bc),(0xa838,0x9518),(0x9600,0x9518),(0x9600,0x9518),
              (0xc1c8,0x9518),(0xa954,0xa8bc),(0x8d0c,0x9518),(0xc4bc,0xc1dc),*[(None,None)]*4,(0xcc00,0xcb80)]
    for icon, pair in enumerate(expected):
        assert tuple(target(t,icon) for t in (0x0800a5e4,0x0800a804))==tuple(n and n+0x08000000 for n in pair),icon
    for pc, text in [(0x0800ba38,b'Sunny setup'),(0x08008da6,b'moon setsup'),(0x08009604,b'Rain setup'),
                     (0x0800a958,b'snow setup'),(0x0800c4c0,b'tornado setup')]:
        i=instruction(pc);assert i.mnemonic=='adr';addr=((pc+4)&~3)+int(i.op_str.split('#')[1],0)
        assert read(addr,len(text)+2)==text+b'\n\0'
    catalog=json.loads((factory/'manifest.json').read_bytes())['animations']
    def reference(id, name, digest):
        row,=[r for r in catalog if r['id']==id and r['name']==name];b=(factory/row['original']).read_bytes()
        assert row['sha256']==hashlib.sha256(b).hexdigest()==digest;return b
    # Corroborate the names of otherwise unnamed shapes, not file or playback equivalence.
    few=reference(3884,'Few Clouds','11462edc26a65e8553f0c114aa994ad04b5eb251914f56d0056d6f0c53644278')
    assert few[0xac8:0xac8+48]==read(0x08015ae4,48)
    for id,name,digest,pc,count in [(3886,'Scattered Clouds','4abf1d0f977d07b6ce6dd55b2171b14036c40a896b9c419314169d6e80af8e30',0x0800a4e6,2),
                                    (3887,'Broken Clouds','b0badb81db050cd620513e5720f1789602ee19a580da3d938b08c08ea339b61a',0x0800417e,4)]:
        b=reference(id,name,digest);assert b[0x7b0:0x7b0+44]==read(0x08015ae4+0x94,44)
        assert instruction(pc).op_str==f'r1, #{count}' and b[0x540:0x542]==bytes([count,0x2c])
    drizzle=reference(5504,'Drizzle','8d228bd6c3d27d9c4cec2a152ecb457507ac1c13157cf96f3073c6015cb1dda9')
    def frames(data):return list(struct.iter_unpack('<hh',data))
    stock=frames(read(0x08015028,687*4));ref=frames(drizzle[0xa54:0xa54+687*4]);assert stock[-1]==(-2,-2)
    assert [pos for pos,_ in stock]==[pos for pos,_ in ref] and sum(pos==-1 for pos,_ in stock)==6
    assert {color for pos,color in stock if pos>=0}=={0} and len({color for pos,color in ref if pos>=0})==6
    print('Verified stock 2.10 setup/draw dispatch for selectors 0–18, diagnostic strings, cloud shape fingerprints and all six Drizzle position lists.')


if __name__=='__main__':
    if not __debug__ or len(sys.argv)!=2:sys.exit('Use unoptimized Python and pass the stock firmware path.')
    verify(Path(sys.argv[1]).read_bytes(),Path(__file__).resolve().parents[2]/'app/resources/factory-pack')
