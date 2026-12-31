"""Regression for collecting the UI suites with an incomplete Python environment."""
from pathlib import Path
import subprocess
import sys
import unittest


class UiPrerequisites(unittest.TestCase):
    def test_missing_dependencies_stop_before_collection(self):
        runner = Path(__file__).with_name('run_ui_qa.py')
        # Ignore user paths and site-packages, regardless of the caller's venv.
        run = subprocess.run([sys.executable, '-I', '-S', str(runner)],
                             capture_output=True, text=True, timeout=15)
        self.assertEqual(run.returncode, 2)
        self.assertIn('Pillow', run.stderr)
        self.assertIn('uv run', run.stderr)
        self.assertNotIn('Traceback', run.stderr)
        self.assertNotIn('Ran ', run.stderr)
