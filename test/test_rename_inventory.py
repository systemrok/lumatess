"""Check package source inventories only; never assemble a release."""
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'platforms/desktop'))
from build_windows import common_sources


class RenameInventory(unittest.TestCase):
    def test_mac_windows_and_docker_include_rename_handler(self):
        member = 'app/src/physical-rename.js'
        self.assertTrue((ROOT/member).is_file())
        self.assertEqual(common_sources().count(member), 1)
        self.assertIn('COPY app/src/ ./app/src/', (ROOT/'deploy/Dockerfile').read_text().splitlines())
