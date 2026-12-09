"""Focused native negative tests in addition to the independent JS parity fixture."""
import os
import struct
import subprocess
import tempfile
import unittest
from pathlib import Path
from verify import (Machine, pinned, verify, HERE, SIZE, PHASE, WAIT, REGISTER, BIND,
                    INIT, CLEAR, PLOT, PRESENT)


def record(x=b'\x03', y=b'\x02', z=b'\x03'):
    return bytes((100,101,102,len(x),len(y),len(z)))+x+y+z


def blob(body, n=1, length=None):
    return pinned()+struct.pack('<HH',4+len(body) if length is None else length,n)+body


class NativeTests(unittest.TestCase):
    def test_refused_before_clear_or_present(self):
        good = record()
        cases = {
            'short header length': blob(b'', length=3),
            'too long': blob(good, length=SIZE-len(pinned())+1),
            'loop zero': blob(good,0), 'loop overflow': blob(good,1025),
            'ninth record': blob(good*9), 'trailing byte': blob(good+b'\x00'),
            'record overrun': blob(good+good[:-1]), 'empty expression': blob(good+record(z=b'')),
            '65 bytes': blob(good+record(y=b'\x03'+b'\x08'*64)),
            'short literal': blob(good+record(x=b'\x01\xff')), 'unknown op': blob(good+record(z=b'\x02\x03\xff')),
            'binary underflow': blob(good+record(x=b'\x03\x04')), 'unary underflow': blob(good+record(z=b'\x09')),
            'stack depth 17': blob(good+record(y=b'\x03'*17+b'\x04'*16)), 'extra values': blob(good+record(z=b'\x03\x02')),
        }
        for label, image in cases.items():
            with self.subTest(label=label):
                m = Machine(image)
                self.assertEqual(m.call(0),1)
                self.assertEqual(m.call(1),0)
                self.assertEqual(m.events,[REGISTER,BIND]); self.assertEqual(m.word(PHASE),0); self.assertEqual(m.word(WAIT),0)

    def test_longest_valid_expressions_max_records_and_wrap(self):
        expr = b'\x03'*16+b'\x04'*15+b'\x08'*33
        m = Machine(blob(record(expr,expr,expr)*8,1024))
        self.assertEqual(m.call(2),0); self.assertEqual(m.events,[])
        self.assertEqual(m.call(0),1); self.assertEqual(m.events,[REGISTER,BIND,INIT]); m.word(PHASE,1024)
        self.assertEqual(m.call(1),0); self.assertEqual(m.events,[REGISTER,BIND]); m.word(PHASE,1023)
        self.assertEqual(m.call(1),1); self.assertEqual(m.events,[REGISTER,BIND,CLEAR]+[PLOT]*64+[PRESENT]); self.assertEqual(m.word(PHASE),0)

    def test_js_fixture_and_verifier_rejections(self):
        with tempfile.TemporaryDirectory(dir=os.environ.get('STUDIO_TEST_TMP')) as tmp:
            subprocess.run(['node',HERE/'fixture.mjs',tmp],check=True)
            binary,rgb = Path(tmp)/'fixture.bin',Path(tmp)/'fixture.rgb'
            self.assertIn('11 phases + wrap',verify(binary,rgb))
            original=rgb.read_bytes(); changed=bytearray(original); changed[-1]^=1; rgb.write_bytes(changed)
            with self.assertRaisesRegex(ValueError,'phase 10'): verify(binary,rgb)
            rgb.write_bytes(original[:-1]);
            with self.assertRaisesRegex(ValueError,'expected .* RGB bytes'): verify(binary,rgb)
            rgb.write_bytes(original); image=bytearray(binary.read_bytes()); image[0]^=1; binary.write_bytes(image)
            with self.assertRaisesRegex(ValueError,'prefix'): verify(binary,rgb)
            image[0]^=1; binary.write_bytes(image[:-4]);
            with self.assertRaisesRegex(ValueError,'size'): verify(binary,rgb)
            binary.write_bytes(image+b'\x00'*4)
            with self.assertRaisesRegex(ValueError,'trailing'): verify(binary,rgb)

if __name__=='__main__':
    unittest.main(verbosity=2)
