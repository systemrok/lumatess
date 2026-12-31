# /// script
# requires-python = ">=3.11"
# dependencies = ["Pillow==13.0.0", "playwright==1.66.0"]
# ///
"""Offline Studio checks. Run with `uv run test/run_ui_qa.py` from the checkout."""
import argparse
import os
from pathlib import Path
import shutil
import sys
import unittest


# Explicit modules only: broad discovery can invoke builds or setup tests.
SUITES = ('test_desktop_modes_ui', 'test_rc35_cold_picker_ui',
          'test_picker_preview_ui', 'test_rc35_preset_art_pixels', 'test_ui_qa_runner')


def preflight():
    try:
        from PIL import Image, ImageChops, ImageDraw, features
        from playwright.sync_api import sync_playwright
    except (ImportError, OSError) as error:
        raise RuntimeError(f'Pillow and Playwright are required: {error}. '
                           'Run `uv run test/run_ui_qa.py` from the checkout.') from error
    if not features.check('webp'):
        raise RuntimeError('Install Pillow with WebP support to check animated previews.')
    if not shutil.which('node'):
        raise RuntimeError('Node.js is required on PATH for the desktop fixtures.')
    with sync_playwright() as pw:
        browser = os.getenv('CHROMIUM_EXECUTABLE') or pw.chromium.executable_path
    # Match the desktop picker fixture on Windows without overriding an explicit path.
    if not os.getenv('CHROMIUM_EXECUTABLE') and not Path(browser).is_file() and os.getenv('ProgramFiles(x86)'):
        browser = str(Path(os.environ['ProgramFiles(x86)']) / 'Microsoft/Edge/Application/msedge.exe')
    if not Path(browser).is_file():
        raise RuntimeError(f'Browser not found: {browser}. Set CHROMIUM_EXECUTABLE to Chromium or Edge.')
    os.environ['CHROMIUM_EXECUTABLE'] = browser
    print(f'Python: {sys.executable} | Pillow: {Image.__version__} | Chromium: {browser}', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='validate dependencies without collecting tests')
    args = parser.parse_args()
    try:
        preflight()
    except RuntimeError as error:
        parser.exit(2, f'UI QA preflight failed ({sys.executable}): {error}\n')
    if not args.check:
        suite = unittest.defaultTestLoader.loadTestsFromNames(SUITES)
        result = unittest.TextTestRunner(verbosity=2).run(suite)
        sys.exit(0 if result.wasSuccessful() and result.testsRun else 1)
