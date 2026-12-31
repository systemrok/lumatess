"""Rendered gallery regression. Run directly with Playwright, Pillow and Chromium.
Set CHROMIUM_EXECUTABLE for a system browser; GALLERY_CAPTURES saves phone screenshots.
Only file: gallery assets are used. No Android bridge or device connection.
"""
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest

from PIL import Image
from playwright.sync_api import sync_playwright

ANDROID = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ANDROID))
from build import assets


def check_baked_stage(test, source):
    """The optical renderer supplies the enclosure; the browser must not draw a second one."""
    im = source.convert('RGB')
    w,h = im.size
    # Empty border of the approved dark gallery, with the metallic base lower down.
    edge = im.getpixel((0, 0))
    test.assertLess(max(abs(a-b) for a,b in zip(edge, (14,25,30))), 10)
    base = im.crop((int(.15*w),int(.70*h),int(.85*w),int(.95*h))).convert('L')
    test.assertGreater(base.getextrema()[1], 45)


class GalleryOutline(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        if os.environ.get('GALLERY_EXTRACTED'):
            cls.gallery = Path(os.environ['GALLERY_EXTRACTED']).resolve(strict=True)
        else:
            cls.gallery = Path(temp.name) / 'gallery'
            assets(cls.gallery)
        pw = sync_playwright().start()
        cls.addClassCleanup(pw.stop)
        edge = Path('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
        cls.browser = pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE') or
                                         (str(edge) if edge.exists() else None), chromium_sandbox=True)
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        context = self.browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2,
                                           is_mobile=True, has_touch=True, reduced_motion='reduce', offline=True)
        self.addCleanup(context.close)
        self.page = context.new_page()
        errors = []
        self.page.on('pageerror', lambda e: errors.append(str(e)))
        self.page.on('requestfailed', lambda req: errors.append(req.url))
        self.addCleanup(self.assertEqual, errors, [])
        self.page.goto((self.gallery / 'index.html').as_uri())

    def capture(self, label):
        dest = os.environ.get('GALLERY_CAPTURES')
        if dest:
            Path(dest).mkdir(parents=True, exist_ok=True)
            self.page.screenshot(path=Path(dest) / (label + '.png'))

    def check_preview(self, container, label, kind):
        img = container.locator('img')
        img.evaluate('i => i.decode()')
        self.assertTrue(img.get_attribute('src').endswith(kind + '.webp'))
        self.capture(label)
        self.assertEqual('none', container.evaluate("e => getComputedStyle(e,'::after').backgroundImage"))
        self.assertEqual('normal', img.evaluate("e => getComputedStyle(e).mixBlendMode"))
        self.assertEqual('rgb(14, 25, 30)', container.evaluate('e => getComputedStyle(e).backgroundColor'))

    def exercise(self, view, title):
        self.page.locator('[data-view="' + view + '"]').click()
        card = self.page.get_by_role('button', name=title, exact=True)
        with self.subTest(state='card'):
            self.check_preview(card.locator('.thumb'), view + '-cards', 'poster')
        card.click()
        stage = self.page.locator('#stage')
        with self.subTest(state='still'):
            self.check_preview(stage, view + '-still', 'poster')
        self.page.locator('#motion').click()
        with self.subTest(state='motion'):
            self.check_preview(stage, view + '-motion', 'motion')
            shot = stage.locator('img').screenshot
            first = shot()
            for _ in range(8):
                self.page.wait_for_timeout(125)
                if shot() != first:
                    break
            else:
                self.fail('Motion preview never changed on screen')

    def test_originals_contain_the_bloom_enclosure(self):
        files = sorted((self.gallery / 'originals').glob('*.webp'))
        self.assertEqual(len(files), 16)  # All eight Originals: poster and motion.
        for path in files:
            with self.subTest(asset=path.name), Image.open(path) as source:
                for frame in sorted({0, source.n_frames // 2, source.n_frames - 1}):
                    source.seek(frame)
                    check_baked_stage(self, source)

    def test_missing_preview_has_no_cube(self):
        card = self.page.get_by_role('button', name='Passion', exact=False).filter(has=self.page.locator('.missing'))
        card.click()
        for container in (card.locator('.thumb'), self.page.locator('#stage')):
            self.assertEqual(container.locator('img').count(), 0)
            self.assertEqual(container.evaluate("e => getComputedStyle(e,'::after').backgroundImage"), 'none')

    def test_library_selector(self):
        page = self.page
        # Use serialized inputs, not the page's potentially reordered arrays.
        script = (self.gallery / 'catalog.js').read_text('ascii')
        catalog = json.loads(script.removeprefix('window.LUMATESS_CATALOG=').removesuffix(';\n'))
        factory_order = page.evaluate("""rows => {
            const {compare} = new Intl.Collator('en', {sensitivity: 'base'});
            return rows.sort((a,b) => compare(a.group,b.group) || compare(a.title,b.title) || a.animationId-b.animationId);
        }""", catalog['factory'])
        self.assertEqual(len(factory_order), 138)
        names = list(dict.fromkeys(r['group'] for r in factory_order))
        def button(name):
            return page.get_by_role('button', name=name, exact=True)
        def xyz(element):
            box = element.bounding_box()
            return tuple(box[key] for key in ('x', 'y', 'width'))
        def check_rows(rows):
            self.assertEqual(page.locator('.card strong').all_text_contents(), [r['title'] for r in rows])
            self.assertEqual(page.locator('#count').inner_text(), f'{len(rows)} animations')
        for width in (320, 390, 1280):
            with self.subTest(width=width):
                page.set_viewport_size({'width': width, 'height': 820})
                button('Factory').click()
                trigger = button('Filter')
                self.assertTrue(trigger.is_visible(), 'Factory needs the inline Filter control')
                controls = [button(n) for n in ('Factory', 'Originals', 'My scenes', 'Filter')]
                boxes = [c.bounding_box() for c in controls]
                for box, other in zip(boxes, boxes[1:]):
                    self.assertLessEqual(box['x'] + box['width'], other['x'])
                    self.assertAlmostEqual(box['y'] + box['height']/2, other['y'] + other['height']/2, delta=1)
                for control in controls:
                    self.assertEqual(control.evaluate("e => {const r=document.createRange();r.selectNodeContents(e);return r.getClientRects().length}"), 1)
                self.assertGreaterEqual(boxes[0]['x'], 0)
                self.assertLessEqual(boxes[-1]['x'] + boxes[-1]['width'], width)
                first = page.locator('.card').first
                factory = xyz(first)
                self.assertEqual(boxes[-1]['x'] + boxes[-1]['width'], page.locator('#cards').bounding_box()['width'] + factory[0])
                check_rows(factory_order)
                self.capture(f'selector-{width}-factory')
                trigger.focus()
                trigger.press('Enter')
                menu = page.get_by_role('menu')
                options = menu.get_by_role('menuitemradio')
                self.assertEqual(options.all_text_contents(), ['All categories', *names])
                self.assertEqual(xyz(first), factory)
                self.assertTrue(options.first.evaluate('e => e === document.activeElement'))
                self.capture(f'selector-{width}-filter')
                page.keyboard.press('ArrowDown')
                page.keyboard.press('Enter')
                check_rows([r for r in factory_order if r['group'] == names[0]])
                self.assertTrue(trigger.evaluate('e => e === document.activeElement'))
                trigger.click()
                self.assertEqual(options.nth(1).get_attribute('aria-checked'), 'true')
                options.first.click()
                check_rows(factory_order)
                for group in names[1:]:
                    trigger.click()
                    menu.get_by_role('menuitemradio', name=group, exact=True).click()
                    check_rows([r for r in factory_order if r['group'] == group])
                button('Originals').click()
                button('Factory').click()
                check_rows(factory_order)  # Reselecting Factory starts at All categories.
                trigger.click()
                page.keyboard.press('Escape')
                self.assertFalse(menu.is_visible())
                self.assertTrue(trigger.evaluate('e => e === document.activeElement'))
                trigger.click()
                page.locator('#collection-title').click()
                self.assertFalse(menu.is_visible())
                trigger.click()
                self.assertTrue(page.evaluate('window.closeGalleryDetail()'))
                self.assertTrue(trigger.evaluate('e => e === document.activeElement'))
                self.assertFalse(page.evaluate('window.closeGalleryDetail()'))
                trigger.click()
                button('Originals').click()
                check_rows(catalog['originals'])
                self.assertFalse(menu.is_visible())
                self.assertFalse(trigger.is_visible())
                self.assertEqual(xyz(first), factory)
                self.capture(f'selector-{width}-originals')
                button('My scenes').click()
                self.assertFalse(trigger.is_visible())
                self.assertEqual(page.get_by_text('Coming soon', exact=True).bounding_box()['y'], factory[1])
                self.assertFalse(page.locator('#credit').is_visible())
                self.capture(f'selector-{width}-personal')
                print(f'{width}px: Factory = Originals (x,y,width) {factory}; My scenes y={factory[1]}')

    def test_factory_collation_ties_use_numeric_id(self):
        # Override only this page's catalog, not the generated or extracted assets.
        self.page.route('**/catalog.js', lambda route: route.fulfill(content_type='text/javascript', body="""
            window.LUMATESS_CATALOG = {factory: [
                {animationId: 2188, title: 'écho', group: 'Café'},
                {animationId: 94, title: 'ECHO', group: 'cafe'}
            ]};"""))
        self.page.reload()
        self.assertEqual(self.page.locator('.card strong').all_text_contents(), ['ECHO', 'écho'])

    def test_factory(self):
        self.exercise('factory', 'virgo')

    def test_originals(self):
        self.exercise('originals', 'Magnetic Sand')


if __name__ == '__main__':
    unittest.main()
