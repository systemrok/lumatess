"""Refresh checked-in icon assets after changing app/public/lumatess-mark.svg.

Artwork maintenance only: requires Pillow and Playwright Chromium (or set
CHROMIUM_EXECUTABLE). App packaging uses the generated files directly.
"""
import base64
import io
import os
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SIZES = (16, 24, 32, 48, 64, 128, 256)


def render(svg):
    source = base64.b64encode(svg).decode('ascii')
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'))
        try:
            page = browser.new_page(viewport={'width': 2048, 'height': 2048})
            page.route('**/*', lambda route: route.abort())
            page.set_content('<style>body{margin:0}img{display:block}</style>'
                             f'<img width="2048" height="2048" src="data:image/svg+xml;base64,{source}">')
            page.evaluate('document.images[0].decode()')
            pixels = page.screenshot(omit_background=True)
        finally:
            browser.close()
    with Image.open(io.BytesIO(pixels)) as raster:
        if raster.mode != 'RGBA' or raster.getchannel('A').getextrema() != (0, 255):
            raise ValueError('Expected a nonempty icon on transparent ground')
        return raster.resize((1024, 1024), Image.Resampling.LANCZOS)


def main():
    svg = (ROOT / 'app/public/lumatess-mark.svg').read_bytes()
    master = render(svg)
    master.save(ROOT / 'platforms/lumatess.png', optimize=True)
    frames = [master.resize((n, n), Image.Resampling.LANCZOS) for n in SIZES]
    frames[-1].save(ROOT / 'platforms/desktop/lumatess.ico', format='ICO',
                    append_images=frames[:-1], sizes=[frame.size for frame in frames])
    tile = (b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240">'
            b'<rect width="240" height="240" rx="46" fill="#101c22"/>' + svg + b'</svg>')
    (ROOT / '.github/docs/prism-tile.svg').write_bytes(tile)


if __name__ == '__main__':
    main()
