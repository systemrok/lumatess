"""Exercise the actual shared gallery/controller with device I/O intercepted."""
from pathlib import Path
from urllib.parse import urlsplit
import sys
import unittest
from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_unified_picker_layout as shell


class AnimationBrightness(unittest.TestCase):
    setUpClass = classmethod(shell.PickerLayout.setUpClass.__func__)
    ip = '192.168.8.35'

    def route(self, route):
        path = urlsplit(route.request.url).path
        if path == '/lumatess/':
            html = (shell.PUBLIC/'studio.html').read_text(encoding='utf-8')
            return route.fulfill(content_type='text/html', body=html.replace('data-help-edition="web"', f'data-help-edition="{self.edition}"'))
        device = dict(ipAddress=self.ip, name='Fixture', source='device-status', port=9999)
        if path.endswith('/api/saved-tittles'): return route.fulfill(json={'tittles':[device]})
        if path.endswith('/api/probe'): return route.fulfill(json={'ok':True, 'device':device})
        if path.endswith('/api/studio/device/play'):
            body = route.request.post_data_json
            self.sent.append(body)
            key = 'originalSlug' if 'originalSlug' in body else 'id'
            if self.miss: return route.fulfill(status=409,json={'ok':False,'code':'data_required','error':'Not cached'})
            if getattr(self,'unknown',False):
                return route.fulfill(json=dict(ok=True,kind='scene',originalSlug=body[key],outcome='selected-cached',
                    uploadPackets=0,uploadBytes=0,cacheUnverified=True,**(
                        {'activeVerified':True} if body.get('cacheOnly') else {'brightnessKey':self.ticket})))
            return route.fulfill(json={'ok':True,key:body[key],'outcome':'selected-cached','uploadPackets':0})
        return self.base_route(route)

    def test_factory_and_new_commit_only_for_acknowledged_target(self):
        for edition in ['windows','macos','web']:  # Docker serves the Web edition unchanged.
            with self.subTest(edition=edition):
                self.edition=edition;self.sent=[];self.miss=False
                fixture=shell.PickerLayout();fixture.browser=self.browser
                self.addCleanup(fixture.doCleanups);self.base_route=fixture.route;fixture.route=self.route
                fixture.setUp();p=fixture.page
                p.locator('#tab-animation').click();p.locator('#active-device').select_option(self.ip)
                expect(p.locator('#device-power')).to_be_enabled()
                slider=p.locator('#header-brightness')
                for collection,name in [('factory','Broken Clouds'),('originals','Prism Tide')]:
                    p.locator('#library-collection').select_option(collection);tile=p.get_by_role('button',name=name,exact=True)
                    self.miss=False;slider.fill('74');tile.click();expect(p.locator('#selection-mode')).to_contain_text('acknowledged')
                    initial=self.sent[-1];self.assertEqual(initial['brightness'],74);n=len(self.sent)
                    slider.evaluate("e=>{for(const v of [70,60,48]){e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}}")
                    self.assertEqual(len(self.sent),n);slider.dispatch_event('change')
                    expect(p.locator('#power-status')).to_contain_text('acknowledged Animation')
                    self.assertEqual(self.sent[n:],[dict(initial,cacheOnly=True,brightness=48)])
                    self.miss=True;slider.press('ArrowLeft');expect(p.locator('#power-status')).to_contain_text('Not confirmed')
                    slider.press('ArrowLeft');self.assertEqual(self.sent[n+1:],[dict(initial,cacheOnly=True,brightness=47)])
                self.assertEqual(fixture.errors,[])

    def test_unknown_original_adjusts_only_after_commit_and_rolls_back_on_failure(self):
        # B5-040: the shared Web control also ships in the Docker runtime.
        for edition in ('windows','macos','web'):
            with self.subTest(edition=edition):
                self.check_unverified_original(edition)

    def check_unverified_original(self, edition):
        self.edition=edition;self.sent=[];self.miss=False;self.unknown=True
        self.ticket='00000000-0000-4000-8000-000000000001'
        fixture=shell.PickerLayout();fixture.browser=self.browser
        self.addCleanup(fixture.doCleanups);self.base_route=fixture.route;fixture.route=self.route
        fixture.setUp();p=fixture.page
        p.locator('#tab-animation').click();p.locator('#active-device').select_option(self.ip)
        expect(p.locator('#device-power')).to_be_enabled()
        p.locator('#library-collection').select_option('originals')
        slider=p.locator('#header-brightness');slider.fill('12')
        for row in shell.catalog('originals'):
            self.miss=False
            p.get_by_role('button',name=row['title'],exact=True).click()
            expect(p.locator('#selection-mode')).to_contain_text('cached selection acknowledged')
            initial=dict(ip=self.ip,originalSlug=row['slug'],brightness=12)
            self.assertEqual(self.sent[-1],initial);n=len(self.sent)
            slider.evaluate("e=>{e.value=255;e.dispatchEvent(new Event('input',{bubbles:true}))}")
            self.assertEqual(len(self.sent),n);slider.dispatch_event('change')
            expect(p.locator('#power-status')).to_contain_text('acknowledged Animation')
            expect(p.locator('#device-resume')).to_have_attribute('aria-pressed','false')
            adjust=dict(initial,cacheOnly=True,brightness=255,brightnessKey=self.ticket)
            self.assertEqual(self.sent[n:],[adjust]);slider.fill('12')
            expect(p.locator('#power-status')).to_contain_text('acknowledged Animation')
            self.assertEqual(self.sent[-1],dict(adjust,brightness=12))
            self.miss=True;slider.press('End')
            expect(p.locator('#power-status')).to_contain_text('Not confirmed')
            expect(slider).to_have_value('12');expect(p.locator('#device-resume')).to_have_attribute('aria-pressed','false')
            self.assertEqual(self.sent[n:],[adjust,dict(adjust,brightness=12),adjust])
        self.assertEqual(fixture.errors,[])
