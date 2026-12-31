"""Run the Original receipt fixtures in plain JVMs (no SDK, APK, network or hardware)."""
from pathlib import Path
import os
import subprocess
import tempfile
import unittest


class OriginalSlotTests(unittest.TestCase):
    def test_offline_receipts(self):
        tests = Path(__file__).resolve().parent
        source = tests.parent / 'src/local/lumatess/preview/OriginalSlots.java'
        self.assertTrue(source.is_file(), 'Missing standalone Original slot ledger')
        with tempfile.TemporaryDirectory(dir=os.getenv('TMPDIR')) as root:
            subprocess.run(['javac', '--release', '8', '-Xlint:-options', '-encoding', 'UTF-8',
                            '-d', root, source, tests / 'OriginalSlotsTest.java'], check=True)
            data = Path(root) / 'private'
            data.mkdir()
            for phase in ('write', 'restart', 'pending', 'unverified', 'damage', 'exhaust', 'compete', 'inventory'):
                with self.subTest(phase=phase):
                    subprocess.run(['java', '-ea', '-cp', root, 'local.lumatess.preview.OriginalSlotsTest',
                                    str(data), phase], check=True, timeout=60)


if __name__ == '__main__':
    unittest.main()
