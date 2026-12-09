"""Native Edge/Chromium gestures against the source shell; all network traffic intercepted."""
import unittest
from playwright.sync_api import expect
import test_unified_picker_layout as shell


class Gestures(unittest.TestCase):
    setUpClass = classmethod(shell.PickerLayout.setUpClass.__func__)
    A, B = '10.88.254.22', '10.88.254.23'

    def setUp(self):
        self.errors, self.probes = [], []
        ctx = self.browser.new_context(service_workers='block',has_touch=True); self.addCleanup(ctx.close)
        self.p = ctx.new_page(); self.p.set_default_timeout(3000)
        self.p.add_init_script(f"localStorage.setItem('lumatess.studio.current-device.v1',JSON.stringify({{ip:'{self.A}'}}))")
        self.p.on('pageerror', lambda e: self.errors.append(str(e)))
        ctx.route('**/*', self.route)
        with self.p.expect_request('**/api/probe'): self.p.goto(shell.URL + '#clock')
        # Count synchronously at the fetch boundary: a negative assertion must not race Playwright routing.
        self.p.evaluate('''() => { const send=window.fetch; window.posts=[]; window.fetch=async(url,o)=>{
            if(o?.method!=='POST' || ['api/probe','api/saved-tittles'].includes(url))return send(url,o);
            posts.push([url,JSON.parse(o.body)]);const receipt=send(url,o);
            await new Promise(resolve=>window.release=resolve);return receipt;} }''')
        self.clock = self.button('Digital'); self.off = self.p.locator('#device-power')

    def tearDown(self): self.assertEqual(self.errors, [])

    def route(self, r):
        url = r.request.url
        if url.endswith('/api/saved-tittles') and r.request.method in ('GET','POST'):
            return r.fulfill(json={'tittles':[self.device(self.A), self.device(self.B)]})
        if url.endswith('/api/probe'): self.probes.append(r); return
        if r.request.method == 'POST' and url.endswith(('/api/off','/api/light','/api/studio/modes/start','/api/studio/device/play')):
            body=r.request.post_data_json
            return r.fulfill(json={'ok':True,'preset':body.get('preset'),'modeAckVerified':True,
                                  'responseHex':'00 00 10 00 0d 0a','id':body.get('id'),'outcome':'selected-cached','uploadPackets':0})
        shell.PickerLayout.route(self, r)

    def device(self, ip): return dict(ipAddress=ip, source='device-status', name='Fixture', modeSelection=ip)
    def button(self, name): return self.p.get_by_role('button', name=name, exact=True)
    def posts(self): return self.p.evaluate('posts')
    def ack_probe(self, ip=None):
        self.probes.pop().fulfill(json={'ok':True,'device':self.device(ip or self.A)})
        expect(self.off).to_be_enabled()
    def ack_mode(self, preset):
        self.assertEqual(self.posts()[-1][1]['preset'],preset); self.p.evaluate('release()')
        expect(self.off).to_be_enabled()
    def tab(self, name): self.p.get_by_role('tab', name=name, exact=True).click()
    def down_on(self, b):
        b.scroll_into_view_if_needed(); box=b.bounding_box()
        self.p.mouse.move(box['x']+box['width']/2,box['y']+box['height']/2); self.p.mouse.down()

    def test_space_held_across_startup_probe_requires_fresh_press(self):
        expect(self.clock).to_be_disabled(); self.clock.focus(); expect(self.clock).to_be_focused()
        self.p.keyboard.down('Space'); self.ack_probe(); self.p.keyboard.up('Space')
        self.assertEqual(self.posts(), [])
        with self.p.expect_request('**/modes/start'): self.clock.press('Space')
        self.ack_mode('digital'); self.assertEqual([b['preset'] for _,b in self.posts()], ['digital'])

    def test_enter_repeats_across_probe_and_after_ack_are_not_clicks(self):
        self.clock.focus(); self.p.keyboard.down('Enter'); self.ack_probe(); self.p.keyboard.down('Enter')
        self.p.keyboard.up('Enter'); self.assertEqual(self.posts(), [])
        with self.p.expect_request('**/modes/start'): self.p.keyboard.down('Enter')
        self.ack_mode('digital'); self.p.keyboard.down('Enter'); self.p.keyboard.up('Enter')
        self.assertEqual(len(self.posts()), 1)

    def test_animation_pointer_held_across_probe_then_fresh_click(self):
        self.tab('Animation'); card=self.button('virgo'); self.down_on(card); self.ack_probe(); self.p.mouse.up()
        self.assertEqual(self.posts(), [])
        card.click(); self.assertEqual(self.posts(), [['api/studio/device/play',dict(ip=self.A,id=94,brightness=255)]])

    def held_range(self, selector, initial):
        self.ack_probe(); self.tab('Music'); glow=self.button('Glow')
        with self.p.expect_request('**/modes/start'): glow.click()
        slider=self.p.locator(selector); slider.focus(); self.p.keyboard.down('ArrowLeft')
        expect(slider).to_have_value(str(initial-1)); self.ack_mode('glow')
        self.p.keyboard.down('ArrowLeft'); self.p.keyboard.up('ArrowLeft'); expect(slider).to_have_value(str(initial-2))
        self.assertEqual(len(self.posts()), 1, self.posts())
        with self.p.expect_request('**/modes/start'): slider.press('ArrowLeft')
        self.ack_mode('glow'); self.assertEqual(len(self.posts()), 2)
        self.assertEqual(self.posts()[-1][1]['intensity' if initial==255 else 'sensitivity'], initial-3)
    def test_held_brightness_key_never_inherits_glow_ack(self): self.held_range('#header-brightness',255)
    def test_held_sensitivity_key_never_inherits_glow_ack(self): self.held_range('#control-sensitivity',50)

    def test_power_pointer_cannot_resume_new_recipe(self):
        self.ack_probe(); self.tab('Music'); on=self.p.locator('#device-resume'); self.down_on(on)
        with self.p.expect_request('**/modes/start'): self.button('Glow').evaluate('b=>b.click()')
        self.ack_mode('glow'); self.p.mouse.up(); self.assertEqual(len(self.posts()), 1)
        on.click(); self.assertEqual(self.posts()[-1][1]['cacheOnly'], True)

    def test_preset_pointer_cannot_cross_power_cycle(self):
        self.ack_probe(); self.down_on(self.clock)
        with self.p.expect_request('**/api/off'): self.off.evaluate('b=>b.click()')
        self.p.evaluate('release()'); expect(self.off).to_be_enabled()
        self.p.mouse.up(); self.assertEqual([u for u,_ in self.posts()], ['api/off'])
        self.clock.evaluate('b=>b.click()'); self.assertEqual(len(self.posts()), 2)

    def test_pointer_held_across_verified_device_replacement(self):
        self.ack_probe(); self.down_on(self.clock)
        with self.p.expect_request('**/api/probe'): self.p.locator('#active-device').select_option(self.B)
        expect(self.off).to_be_disabled(); self.ack_probe(self.B); self.p.mouse.up()
        self.assertEqual(self.posts(), []); self.clock.click(); self.assertEqual(self.posts()[-1][1]['ip'],self.B)

    def test_focus_loss_cancels_space_and_next_click_only_activation_works(self):
        self.ack_probe(); self.clock.focus(); self.p.keyboard.down('Space'); self.off.focus(); self.clock.focus()
        self.p.keyboard.up('Space'); self.assertEqual(self.posts(), [])
        self.clock.evaluate('b=>b.click()'); self.assertEqual(len(self.posts()), 1)

    def test_range_repeat_after_refocus_cannot_poison_next_pointer(self):
        self.ack_probe(); self.tab('Music'); self.button('Glow').click(); slider=self.p.locator('#header-brightness')
        slider.focus(); self.p.keyboard.down('ArrowLeft'); self.button('Glow').focus(); self.ack_mode('glow')
        slider.focus(); self.p.keyboard.down('ArrowLeft'); self.p.keyboard.up('ArrowLeft')
        self.assertEqual(len(self.posts()),1); self.down_on(slider); self.p.mouse.up()
        self.assertEqual(len(self.posts()),2); self.assertEqual(self.posts()[-1][1]['intensity'],int(slider.input_value()))

    def test_held_range_keeps_live_adjustment_authority_across_its_own_ack(self):
        self.ack_probe(); self.tab('Music'); self.button('Glow').click(); self.ack_mode('glow')
        slider=self.p.locator('#header-brightness'); slider.focus()
        for _ in range(3): self.p.keyboard.down('ArrowLeft')
        self.assertEqual([b['intensity'] for _,b in self.posts()],[255,254]); self.p.evaluate('release()')
        self.p.wait_for_function('posts.length===3'); self.ack_mode('glow'); self.p.keyboard.down('ArrowLeft')
        self.p.keyboard.up('ArrowLeft'); self.assertEqual([b['intensity'] for _,b in self.posts()],[255,254,252,251])

    def test_pointer_drag_held_across_clock_ack_cannot_commit_on_release(self):
        self.ack_probe(); self.clock.click(); slider=self.p.locator('#header-brightness'); self.down_on(slider)
        self.ack_mode('digital'); box=slider.bounding_box(); self.p.mouse.move(box['x']+8,box['y']+box['height']/2)
        self.p.mouse.up(); self.assertEqual(len(self.posts()),1)
        slider.press('ArrowRight'); self.assertEqual(len(self.posts()),2)

    def test_cancelled_touch_does_not_poison_fresh_pressless_range_edit(self):
        self.ack_probe(); self.tab('Music'); self.button('Glow').click(); slider=self.p.locator('#header-brightness')
        box=slider.bounding_box(); touch=self.p.context.new_cdp_session(self.p)
        touch.send('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[{'x':box['x']+20,'y':box['y']+box['height']/2}]})
        self.ack_mode('glow'); touch.send('Input.dispatchTouchEvent',{'type':'touchCancel','touchPoints':[]}); touch.detach()
        self.assertEqual(len(self.posts()),1); slider.fill('113'); self.assertEqual(len(self.posts()),2)
        self.assertEqual(self.posts()[-1][1]['intensity'],113)

    def test_lamp_wheel_hold_cannot_inherit_an_animation_ack(self):
        self.ack_probe(); self.tab('Animation'); self.button('virgo').click(); self.tab('Lamp')
        wheel=self.p.locator('#lamp-wheel'); wheel.focus(); self.p.keyboard.down('ArrowRight')
        self.p.evaluate('release()'); expect(self.off).to_be_enabled()
        self.p.keyboard.down('ArrowRight'); self.p.keyboard.up('ArrowRight')
        self.assertEqual([u for u,_ in self.posts()],['api/studio/device/play'])
        wheel.press('ArrowRight'); self.assertEqual(self.posts()[-1][0],'api/light')


if __name__=='__main__': unittest.main()
