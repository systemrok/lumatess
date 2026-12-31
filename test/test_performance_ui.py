"""Offline, isolated timing and request boundaries. No device or setup operations."""
import re
import unittest
from urllib.parse import urlsplit
from playwright.sync_api import expect
try:
    from . import test_unified_picker_layout as shell
except ImportError:
    import test_unified_picker_layout as shell


class Performance(unittest.TestCase):
    setUpClass=classmethod(shell.PickerLayout.setUpClass.__func__)

    def setUp(self):
        self.errors=[];self.paths=[]
        ctx=self.browser.new_context(viewport={'width':390,'height':844}, service_workers='block',reduced_motion='no-preference')
        self.addCleanup(ctx.close)
        p=self.page=ctx.new_page();p.set_default_timeout(4000)
        p.on('pageerror',lambda e:self.errors.append(str(e)))
        def intercept(route):
            self.paths.append(urlsplit(route.request.url).path)
            shell.PickerLayout.route(self,route)
        ctx.route('**/*',intercept)
        p.add_init_script("""window.idle=[];window.requestIdleCallback=cb=>idle.push(cb);
            window.flushIdle=()=>{for(let i=0;i<100 && idle.length;i++)idle.shift()({timeRemaining:()=>25});};""")
        p.goto(shell.URL)
        expect(p.locator('#control-effect button')).to_have_count(12)
        p.wait_for_load_state('networkidle')

    def tearDown(self):
        self.assertEqual(self.errors,[])

    def test_visible_first_and_idle_posters(self):
        p=self.page
        self.assertFalse([k for k in self.paths if 'preset-previews/' in k])
        p.locator('#tab-music').click()
        expect(p.locator('#control-effect img[src]')).to_have_count(12)
        expect(p.locator('#control-face img[src]')).to_have_count(0)
        p.evaluate('flushIdle()')
        expect(p.locator('#control-face img[src]')).to_have_count(7)
        self.assertFalse([k for k in self.paths if k.endswith('.webp')])
        p.locator('#tab-clock').click();p.locator('#control-face img').first.evaluate('i=>i.decode()')

    def test_viewport_limits_posters(self):
        p=self.page;p.locator('#tab-animation').click()
        cards=p.locator('#factory-tools button.factory-card');expect(cards).to_have_count(138)
        images=p.locator('#factory-tools img[src]');expect(images.first).to_be_visible()
        p.wait_for_timeout(250)
        initial=images.count();self.assertLess(initial,40)
        last=cards.filter(has=p.locator('img')).last
        last.focus();last.locator('img').evaluate('i=>i.decode()')
        self.assertTrue(last.locator('img').evaluate('i=>i.naturalWidth>0'))
        p.mouse.move(0,0);p.locator('#tab-lamp').click();p.locator('#tab-animation').click()
        self.assertGreaterEqual(images.count(),initial)

    def test_skimming_does_not_start_or_resurrect_motion(self):
        p=self.page;p.locator('#tab-music').click();p.mouse.move(1,1)
        tile=p.locator('button[value=illusion]')
        transient=tile.evaluate("""b=>{
            b.dispatchEvent(new PointerEvent('pointerenter',{pointerType:'mouse'}));
            const src=b.querySelector('img').getAttribute('src');
            b.dispatchEvent(new PointerEvent('pointerleave',{pointerType:'mouse'}));
            return src;
        }""")
        self.assertEqual(transient,'preset-previews/illusion.png')
        p.wait_for_timeout(185)
        self.assertFalse([k for k in self.paths if k.endswith('illusion.webp')])
        tile.hover();expect(tile.locator('img')).to_have_attribute('src','preset-previews/illusion.webp')
        p.mouse.move(0,0);expect(tile.locator('img')).to_have_attribute('src','preset-previews/illusion.png')
        tile.dispatch_event('pointerenter',{'pointerType':'mouse'})
        p.evaluate("location.hash='lamp'");p.wait_for_timeout(180)
        expect(p.locator('[data-previewing]')).to_have_count(0)
        p.locator('#tab-music').click();p.keyboard.press('Tab')
        self.assertEqual(tile.evaluate("b=>{b.focus();return b.querySelector('img').getAttribute('src')}"),'preset-previews/illusion.webp')

    def test_lamp_drag_coalesces_paint_not_input(self):
        paints,logical,visual,mutations=self.page.evaluate("""async()=>{
            const wheel=document.querySelector('#lamp-wheel'), b=wheel.getBoundingClientRect();
            const stage=document.querySelector('#lamp-cube'), canvas=stage.querySelector('canvas.signal');
            const ctx=canvas.getContext('2d'),put=ctx.putImageData;let paints=0;
            ctx.putImageData=function(...args){paints++;return put.apply(this,args)};
            let changes=0;
            const observer=new MutationObserver(list=>{changes+=list.length});
            observer.observe(document.querySelector('#lamp-favorites'),{subtree:true,attributes:true,childList:true});
            // A synchronous burst within one frame. Hold a synthetic pointer locally.
            wheel.setPointerCapture=()=>{};
            const point=x=>({isPrimary:true,pointerId:17,button:0,clientX:b.left+x*b.width,clientY:b.top+0.34*b.height});
            wheel.onpointerdown(point(0.12));
            for(let i=1;i<9;i++)wheel.onpointermove(point(i/10));
            wheel.onpointerup(point(0.8));
            const logical=wheel.getAttribute('aria-valuetext').slice(-7);
            await new Promise(resolve=>requestAnimationFrame(resolve));observer.disconnect();
            return [paints,logical,stage.getAttribute('aria-label').slice(-7),changes];
        }""")
        self.assertEqual(paints,1);self.assertEqual(logical,visual);self.assertEqual(mutations,0)

    def test_defer_guide_and_desktop_panels(self):
        p=self.page
        self.assertFalse([k for k in self.paths if k.endswith(('platform-guide-content.js','setup-wizard.js'))])
        p.locator('#platform-help-open').click()
        expect(p.locator('#platform-help article h2')).to_be_visible()
        p.keyboard.press('Escape');expect(p.locator('#platform-help')).to_be_hidden()
        self.assertEqual(sum(k.endswith('platform-guide-content.js') for k in self.paths),1)
        p.locator('#tab-settings').click();p.wait_for_load_state('networkidle')
        self.assertFalse([k for k in self.paths if k.endswith('setup-wizard.js')])

    def test_desktop_early_log_retained_without_native_setup_bridge(self):
        p=self.page;self.paths.clear()
        # No preload bridge, credential form, setup visit or device. Only Logs.
        def desktop(route):
            path=urlsplit(route.request.url).path
            self.paths.append(path)
            if route.request.method!='GET':
                self.errors.append(path);return route.abort()
            if path=='/lumatess/':
                source=(shell.PUBLIC/'studio.html').read_text(encoding='utf8')
                return route.fulfill(content_type='text/html',body=source.replace('data-help-edition="web"','data-help-edition="windows"'))
            if path.endswith('/api/setup/capabilities'):
                return route.fulfill(json={'enabled':True,'networkLog':True})
            if path.endswith('/api/setup/network-log'):
                return route.fulfill(json={'startup':[],'events':[],'discarded':0,'replyDiagnostics':False})
            shell.PickerLayout.route(self,route)
        p.route('**/*',desktop);p.reload();p.wait_for_load_state('networkidle')
        self.assertFalse(any(k.endswith('/setup-wizard.js') for k in self.paths))
        p.evaluate("dispatchEvent(new Event('offline'))")
        p.locator('#tab-settings').click();p.get_by_role('button',name='Logs',exact=True).click()
        expect(p.get_by_role('textbox',name='Log entries')).to_have_value(re.compile('Browser offline hint'))
        self.assertEqual(p.locator('#setup-wizard').count(),0)
        self.assertEqual(sum(k.endswith('/api/setup/capabilities') for k in self.paths),1)
        self.assertEqual(sum(k.endswith('/setup-wizard.js') for k in self.paths),1)
