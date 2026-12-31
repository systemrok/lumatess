"""Isolated desktop artwork only. No app, wizard, native bridges or device I/O."""
from pathlib import Path
import os
import unittest
from playwright.sync_api import sync_playwright

PUBLIC = Path(__file__).resolve().parents[1] / 'app/public'
ORIGIN = 'https://art.invalid/'
FILES = {'studio.css': 'text/css', 'bloom-cube.js': 'text/javascript',
         'setup-waterfall.js': 'text/javascript', 'setup/white.webp': 'image/webp',
         'setup/yellow.webp': 'image/webp'}


class WaterfallArt(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        pw = sync_playwright().start()
        cls.addClassCleanup(pw.stop)
        cls.browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE') or pw.chromium.executable_path)
        cls.addClassCleanup(cls.browser.close)

    def render(self, edition='windows'):
        p = self.browser.new_page(offline=True, service_workers='block')
        self.addCleanup(p.close)
        p.set_default_timeout(4000)
        errors = []
        self.addCleanup(self.assertEqual, errors, [])
        p.on('pageerror', lambda e: errors.append(str(e)))

        def serve(route):
            path = route.request.url.removeprefix(ORIGIN)
            if route.request.method == 'GET' and path in FILES:
                return route.fulfill(body=(PUBLIC/path).read_bytes(), content_type=FILES[path])
            if route.request.url == ORIGIN:
                return route.fulfill(content_type='text/html', body=f'''<!doctype html>
                    <html data-help-edition="{edition}"><link rel="stylesheet" href="studio.css">
                    <body><main style="display:flex;gap:16px"><div style="width:90px"></div>
                    <div style="width:160px"></div></main></body></html>''')
            errors.append(path)
            route.abort()

        p.route('**/*', serve)
        p.goto(ORIGIN)
        p.evaluate('''async () => {
          const {waterfall} = await import('./setup-waterfall.js');
          const gate=Promise.withResolvers(), decode=Image.prototype.decode;
          const decodes=[];window.settled=()=>Promise.allSettled(decodes);
          Image.prototype.decode=function(){const ready=gate.promise.then(()=>decode.call(this));decodes.push(ready);return ready};
          window.release=gate.resolve;window.fail=()=>gate.reject(new Error('no image'));
          const callbacks=new Map();let id=0;
          window.requestAnimationFrame=f=>{callbacks.set(++id,f);return id};
          window.cancelAnimationFrame=i=>callbacks.delete(i);
          let now=1000;performance.now=()=>now;
          window.tick=ms=>{const pending=[...callbacks.values()];callbacks.clear();now+=ms;pending.forEach(f=>f(now))};
          window.pending=()=>callbacks.size;
          const holders=[...document.querySelector('main').children];
          window.stops=holders.map((el,i)=>waterfall(el,[i?'yellow':'white']));
          window.light=()=>holders.map(el=>{
            const c=el.querySelector('.signal'); if(!c || c.clientWidth<80 || !c.clientHeight)return 0;
            const bytes=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
            let n=0;for(let i=0;i<bytes.length;i+=4)if(bytes[i]>45 && bytes[i+1]>45 &&
              (el===holders[0]?bytes[i+2]>45:bytes[i+2]<bytes[i+1]*.7))n++;
            return n;
          });
        }''')
        return p

    def test_white_and_yellow_while_loading_and_after_failure(self):
        p = self.render()
        self.assertGreater(min(p.evaluate('light()')), 20, 'unlit during decode')
        p.evaluate('fail();settled()')
        self.assertGreater(min(p.evaluate('light()')), 20, 'lost both posters')
        self.assertEqual(p.evaluate('pending()'), 0)
        p.evaluate('stops.forEach(stop=>stop())')
        self.assertEqual(p.locator('.setup-waterfall').count(), 0)

    def test_loop_and_reduced_motion(self):
        for edition in ['windows', 'macos']:
            with self.subTest(edition=edition):
                p = self.render(edition)
                p.evaluate('release()')
                p.wait_for_function('pending()===2', polling=20)
                poster = p.evaluate('light()')
                self.assertGreater(min(poster), 20)
                p.evaluate('tick(11*58)')  # Atlas wraps to its all-black frame zero.
                self.assertGreater(min(p.evaluate('light()')), 0, 'unlit at loop boundary')
                p.evaluate('tick(11*15)')
                self.assertNotEqual(p.evaluate('light()'), poster)
                p.emulate_media(reduced_motion='reduce')
                p.wait_for_function('pending()===0', polling=20)
                self.assertEqual(p.evaluate('light()'), poster)
                p.evaluate('stops.forEach(stop=>stop())')
                self.assertEqual(p.locator('canvas').count(), 0)

    def test_removed_artwork_stays_removed_after_decode(self):
        p = self.render()
        p.evaluate('stops.forEach(stop=>stop());release()')
        p.evaluate('settled()')
        self.assertEqual(p.evaluate('pending()'), 0)
        self.assertEqual(p.locator('main').inner_html().count('canvas'), 0)
