"""B3-003: run this file directly with Playwright + Pillow. No APK or staging.
Set STUDIO_TEST_CAPTURES to save the measured grid and its CSS-pixel geometry.
"""
import hashlib
import io
import json
import os
import sys
from pathlib import Path
import unittest

from PIL import Image, ImageChops, ImageStat
from playwright.sync_api import expect
from test_shared_shell import ANDROID, ShellFixture

sys.path.insert(0, str(ANDROID))
import studio_assets as studio


class NewGalleryLandscape(ShellFixture):
    # SM-T390 build 49: 1280x800 capture, WebView [0,32][1280,800], 213 dpi.
    device_scale_factor = 213 / 160
    viewport = {'width': round(1280 / device_scale_factor), 'height': round(768 / device_scale_factor)}

    @classmethod
    def setUpClass(cls):
        cls.mapping = studio.mappings()
        cls.media = {'assets/' + dest: src for src, dest in cls.mapping.items()}
        cls.start_browser()

    def read_member(self, key):
        # Serve the Activity's mapped resources and transformed shell in memory.
        if key in self.media:
            return (studio.APP / 'resources' / self.media[key]).read_bytes()
        name = key.removeprefix('assets/studio/')
        if name in studio.PUBLIC:
            return studio.public_bytes(name)
        if name in studio.EXTRAS:
            return (ANDROID / 'studio' / name).read_bytes()
        if name in studio.RESOURCES:
            return (studio.APP / 'resources' / name).read_bytes()
        raise KeyError(key)

    def inside(self, inner, outer, label):
        l, t, r, b = inner
        L, T, R, B = outer
        self.assertTrue(l < r and t < b and L - .5 <= l and T - .5 <= t
                        and r <= R + .5 and b <= B + .5, f'{label}: {inner} outside {outer}')

    def test_new_landscape(self):
        self.check_new_gallery('landscape')

    def test_new_portrait(self):
        self.viewport = {'width': round(800 / self.device_scale_factor), 'height': round(1248 / self.device_scale_factor)}
        self.check_new_gallery('portrait')

    def check_new_gallery(self, orientation):
        p = self.start(True)
        expect(p.locator('html')).to_have_attribute('data-android-standalone', 'true')
        self.assertEqual(p.evaluate('[innerWidth,innerHeight]'), [self.viewport['width'], self.viewport['height']])
        self.assertAlmostEqual(p.evaluate('devicePixelRatio'), self.device_scale_factor)
        self.select()  # verified fixture, so an accidental playback would reach the spy
        self.assertTrue(self.bodies('probe'))
        before = len(self.calls)
        p.locator('#tab-animation').tap()
        p.locator('#library-collection').select_option('originals')
        cards = p.locator('#originals-library .factory-card')
        expect(cards).to_have_count(8)
        p.evaluate('window.scrollTo(0, document.documentElement.scrollHeight)')
        rows = json.loads(self.read_member('assets/studio/originals/manifest.json'))['animations']
        rows.sort(key=lambda row: row['title'].casefold())
        titles = {row['slug']: row['title'] for row in rows}
        self.assertEqual(titles['snow-globe-at-midnight'], 'Snow Globe')
        self.assertEqual(titles['lighthouse-keeper'], 'Lighthouse')
        self.assertEqual(titles['droplight'], 'Droplight')
        self.assertEqual(len(rows), cards.count())
        references = []
        geometry = []
        for i, row in enumerate(rows):
            card = cards.nth(i)
            expect(card).to_have_accessible_name(row['title'])
            expect(card.locator('.preset-caption')).to_have_text(row['title'])
            src = f"originals/{row['slug']}/poster.webp"
            expect(card.locator('img')).to_have_attribute('src', src)
            poster = self.read_member('assets/' + self.mapping[src])
            self.assertEqual(hashlib.sha256(poster).hexdigest(), row['posterSha256'])
            g = card.evaluate('''async card => {
                const img = card.querySelector('img'); await img.decode();
                const frame = img.parentElement, caption = card.querySelector('.preset-caption');
                const range = document.createRange(); range.selectNodeContents(caption.querySelector('strong'));
                const box = r => [r.left,r.top,r.right,r.bottom], rect = el => box(el.getBoundingClientRect());
                return {title:caption.textContent, card:rect(card), frame:rect(frame), image:rect(img),
                    caption:rect(caption), lines:[...range.getClientRects()].map(box),
                    natural:[img.naturalWidth,img.naturalHeight], fit:getComputedStyle(img).objectFit};
            }''')
            geometry.append(g)
            with Image.open(io.BytesIO(poster)) as original:
                self.assertEqual(g['natural'], list(original.size))
                rgb = original.convert('RGB')
                side = min(rgb.size); x = (rgb.width-side)//2; y = (rgb.height-side)//2
                square = (x, y, x+side, y+side)
                # The gallery field has up to three levels of shading per channel.
                # Anything beyond that (including the faint outline) must fit.
                field = Image.new('RGB', rgb.size, (14, 25, 30))
                content = ImageChops.difference(rgb, field).point(lambda v: 255 if v > 3 else 0).getbbox()
                self.inside(content, square, row['title'])
                references.append(rgb.crop(square).resize((32, 32)))
            self.assertEqual(g['fit'], 'cover', row['title'])
            self.inside(g['image'], g['frame'], src)
            self.inside(g['frame'], g['card'], src)
            self.inside(g['caption'], g['card'], row['title'])
            self.assertLessEqual(g['frame'][3], g['caption'][1] + .5)
            self.assertTrue(g['lines'], row['title'])
            for line in g['lines']:
                self.inside(line, g['caption'], row['title'])
            self.inside(g['card'], [0, 0, self.viewport['width'], self.viewport['height']], row['title'])

        # Compare only the caption pixels with and without glyphs; a nonzero DOM
        # rectangle or accessible name alone passed on the broken physical build.
        shot = p.screenshot(scale='css')
        masked = p.screenshot(scale='css', style='#originals-library .preset-caption strong { visibility:hidden !important }')
        rendered = Image.open(io.BytesIO(shot)).convert('RGB')
        delta = ImageChops.difference(rendered, Image.open(io.BytesIO(masked)).convert('RGB'))
        for g, reference in zip(geometry, references):
            # Compare the square painted by the browser, including its bottom edge,
            # against the centered square of the pinned poster.
            l, t, r, b = g['image']
            L, T, R, B = g['frame']
            self.assertAlmostEqual(R-L, B-T, delta=.1)
            for inset in (l-L, t-T, R-r, B-b): self.assertAlmostEqual(inset, (R-L)*.05, delta=.1)
            bitmap = rendered.crop(tuple(round(v) for v in g['image'])).resize(reference.size)
            g['posterRms'] = max(ImageStat.Stat(ImageChops.difference(bitmap, reference)).rms)
            self.assertLess(g['posterRms'], 5, g['title'] + ': painted poster differs from full source')
            crop = delta.crop(tuple(round(v) for v in g['caption'])).convert('L')
            g['paintedTextPixels'] = sum(crop.histogram()[32:])
            self.assertGreater(g['paintedTextPixels'], len(g['title']), g['title'])
        # Keep the shared 110 px minimum and 7 px gap. The eighth card can
        # wrap, but every row must fit and follow alphabetical order without gaps.
        width = p.locator('#originals-library .factory-grid').bounding_box()['width']
        columns = max(1, int((width + 7) // 117))
        tops = sorted({g['card'][1] for g in geometry})
        for i, g in enumerate(geometry):
            self.assertEqual(tops.index(g['card'][1]), i // columns, g['title'])
            self.assertAlmostEqual(g['card'][0], geometry[i % columns]['card'][0], delta=.5)
            self.assertGreaterEqual(g['card'][2] - g['card'][0], 109.5, g['title'])
        self.assertEqual(self.calls[before:], [], 'Browsing called the native device bridge')
        if out := os.getenv('STUDIO_TEST_CAPTURES'):
            dest = Path(out); dest.mkdir(parents=True, exist_ok=True)
            p.screenshot(path=dest/f'new-{orientation}.png', scale='device')
            (dest/f'new-{orientation}.json').write_text(json.dumps({
                'browser': self.browser.version, 'viewport': self.viewport, 'dpr': self.device_scale_factor,
                'cards': geometry, 'nativeCallsOnBrowse': self.calls[before:]}, indent=2), encoding='utf-8')


if __name__ == '__main__':
    unittest.main()
