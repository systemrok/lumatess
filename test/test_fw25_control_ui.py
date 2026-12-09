"""Exercise the shipped Control panel and status text; serve only local fixtures."""
import os
import unittest
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

PUBLIC = Path(__file__).resolve().parents[1] / 'app/public'

import json
PREVIEW_FILES=json.loads((PUBLIC.parents[1]/'tools/preset-previews.json').read_bytes())

class ControlAck(unittest.TestCase):
    def test_light_replies(self):
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE') or pw.chromium.executable_path,chromium_sandbox=True,args=['--no-proxy-server'])
            page = browser.new_page(viewport={'width':390,'height':844},service_workers='block'); calls=[]; reply={}
            def intercept(route):
                path=route.request.url.removeprefix('http://fixture.invalid/')
                if path=='': return route.fulfill(content_type='text/html',body='<link rel="stylesheet" href="/studio.css"><main></main>')
                if path=='studio.css': return route.fulfill(path=PUBLIC/path,content_type='text/css')
                if path in ('bloom-cube.js','studio-preview.js','studio-control.js','studio-play.js','studio-device.js'): return route.fulfill(path=PUBLIC/path,content_type='text/javascript')
                if path=='factory-pack/manifest.json': return route.fulfill(json={'animations':[]})
                if path=='api/off': calls.append((path,route.request.post_data_json));return route.fulfill(json={'ok':True,'responseHex':'00 00 10 00 0d 0a'})
                if route.request.method=='POST' and path!='api/light': calls.append(path); return route.abort()
                if path=='api/light': calls.append(route.request.post_data_json);return route.fulfill(json=reply)
                route.abort()
            page.route('**/*',intercept);page.goto('http://fixture.invalid/')
            page.evaluate('''async html=>{const parsed=new DOMParser().parseFromString(html,'text/html'),root=parsed.getElementById('control');document.body.prepend(parsed.querySelector('header'));document.querySelector('main').append(root);const {mountControl}=await import('/studio-control.js'),{mountHeaderStatus}=await import('/studio-device.js');await (window.ctrl=mountControl(root,{headerStatus:mountHeaderStatus(document),getDevice:()=>({ip:'192.168.2.11',ipAddress:'192.168.2.11',port:9999,name:'Cube'}),listScenes:()=>[]})).show()}''',(PUBLIC/'studio.html').read_text(encoding='utf8'))
            mode=lambda name: page.get_by_role('tab',name=name.title(),exact=True).click(timeout=2000)
            expect(page.get_by_role('tab',name='Lamp')).to_have_attribute('aria-selected','true',timeout=2000)
            for value in ['clock','music','animation','lamp']:
                mode(value)
                expect(page.locator('[data-mode-panel]:visible')).to_have_count(1)
                expect(page.locator(f'[data-mode-panel="{value}"]')).to_be_visible()
            mode('clock'); expect(page.get_by_role('button',name='Analog',exact=True)).to_have_count(0)
            expect(page.locator('#control-clock-time')).to_be_visible()
            for width in (320,390,1280):
                page.set_viewport_size({'width':width,'height':844})
                frame=page.locator('.clock-sample').bounding_box(); clock=page.locator('#control-clock-time').bounding_box()
                slider=page.locator('#header-brightness').bounding_box();self.assertGreaterEqual(frame['y'],slider['y']+slider['height'])
                self.assertLess(abs(frame['x']+frame['width']/2-clock['x']-clock['width']/2),1)
            page.set_viewport_size({'width':390,'height':844})
            expect(page.get_by_label('Color',exact=True)).to_have_count(1)
            expect(page.locator('#panel-lamp').get_by_text('Color',exact=True)).to_have_count(0)
            expect(page.locator('#control-clock-time')).to_have_text(__import__('re').compile(r'\d+:\d+'))
            if os.environ.get('MODE_CAPTURE_DIR'): page.screenshot(path=str(Path(os.environ['MODE_CAPTURE_DIR'])/'clock.png'))
            mode('music'); expect(page.get_by_role('button',name='Test pulse')).to_have_count(0)
            if os.environ.get('MODE_CAPTURE_DIR'): page.screenshot(path=str(Path(os.environ['MODE_CAPTURE_DIR'])/'music.png'))
            mode('lamp')
            self.assertEqual(calls,[])
            # Hold the request in flight so a fast fixture ACK cannot hide a layout jump.
            reply.update(ok=True,responseHex='00 00 10 00 0d 0a')
            page.locator('#lamp-wheel').press('ArrowRight');expect(page.locator('#power-status')).to_contain_text('acknowledged')
            page.evaluate("""() => { const send=window.fetch; window.fetch=async (...args)=>{
              await new Promise(resolve=>window.releasePowerRequest=resolve);
              return send(...args);
            };window.restorePowerFetch=()=>{window.fetch=send}; }""")
            power=page.locator('header #device-power'); power_status=page.locator('#power-status')
            geometry=lambda:page.evaluate("['header','main','#control-mode'].map(s=>document.querySelector(s).getBoundingClientRect().top)")
            for command in (power,page.locator('#device-resume')):
                before=geometry();command.click();expect(power).to_be_disabled()
                self.assertEqual(power_status.inner_text(),'');self.assertEqual(geometry(),before)
                page.evaluate('window.releasePowerRequest()');expect(power).to_be_enabled()
                expect(power_status).to_be_empty();self.assertEqual(geometry(),before)
            page.evaluate('window.restorePowerFetch()')
            for raw,version,accepted in [('00 00 0d 0a','2.5',True),('00 00 0d 0a','2.1',True),('00 00 0d 0a','3.17',True),('00 00 0d 0a',None,False),('00 00 0d','2.5',False),('00 00 10 00 0d 0a',None,True)]:
                reply.clear(); reply.update(ok=True,responseHex=raw,lightAckFirmware=version,lightAckVerified=version is not None)
                # Establish the actual Lamp settings anew after each ambiguous attempt.
                saved=dict(reply)
                reply.update(ok=True,responseHex='00 00 10 00 0d 0a');page.locator('#lamp-wheel').press('ArrowRight')
                expect(power_status).to_contain_text('acknowledged');last=calls[-1];reply.clear();reply.update(saved)
                count=len(calls);page.locator('#device-resume').click();expect(power).to_be_enabled()
                if accepted:expect(page.locator('#selection-mode')).to_have_text('Acknowledged: Lamp')
                else:expect(power_status).to_have_text('On: send status unknown.')
                self.assertEqual(calls[count:],[last]);power.click();expect(power).to_be_enabled()
                self.assertEqual(calls[count+1:],[('api/off',{'ip':'192.168.2.11'})])
            page.evaluate("ctrl.hide();document.querySelector('#control').hidden=true")
            before=len(calls);power.press('Enter');expect(power).to_be_enabled();self.assertEqual(len(calls),before+1);browser.close()
class ModeStarts(unittest.TestCase):
    def setUp(self):
        pw = sync_playwright().start()
        self.addCleanup(pw.stop)
        browser = pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE') or pw.chromium.executable_path,
                                     chromium_sandbox=True, args=['--no-proxy-server'])
        self.addCleanup(browser.close)
        self.page = browser.new_page(timezone_id='America/Los_Angeles', service_workers='block')
        self.page.clock.set_fixed_time('2028-03-01T07:58:59Z')
        self.base = 'http://fixture.invalid/studio/'
        self.writes = []
        self.catalog = {'presets': ['digital', 'glow']}
        self.http_status = 200
        self.reply = {'ok': True, 'preset': 'digital', 'modeAckVerified': True}
        self.page.route('**/*', self.intercept)
        self.page.goto(self.base)
        self.page.evaluate('''async html => {
          const doc = new DOMParser().parseFromString(html,'text/html'), root=doc.getElementById('control');
          document.body.prepend(doc.querySelector('header'));
          document.querySelector('main').append(root);
          const {mountControl} = await import('./studio-control.js');
          window.cube = {ip:'192.0.2.1', ipAddress:'192.0.2.1', port:9999, name:'Cube'};
          window.panel = mountControl(root,{headerStatus:(await import('./studio-device.js')).mountHeaderStatus(document),getDevice:()=>window.cube,listScenes:()=>[]});
          await panel.show();
        }''', (PUBLIC/'studio.html').read_text(encoding='utf8'))
        self.mode = lambda name: self.page.get_by_role('tab',name=name.title(),exact=True).click(timeout=2000)
        self.clock = self.page.get_by_role('button', name='Digital',exact=True)
        self.music = self.page.get_by_role('button', name='Glow',exact=True)
        self.status = self.page.locator('#power-status')

    def intercept(self, route):
        path = route.request.url.removeprefix(self.base)
        if route.request.method != 'GET':
            self.writes.append((route.request.method, path, route.request.post_data_json))
            if path == 'api/studio/modes/start':
                if self.reply is None:
                    self.held = route
                    return
                return route.fulfill(status=self.http_status,json=self.reply)
            if path == 'api/off':
                return route.fulfill(json={'ok':True,'responseHex':'00 00 10 00 0d 0a'})
            return route.abort()
        if path == '':
            return route.fulfill(content_type='text/html', body='<link rel="stylesheet" href="studio.css"><link rel="stylesheet" href="studio-factory.css"><main></main>')
        if path.startswith('preset-previews/') and path.removeprefix('preset-previews/') in PREVIEW_FILES:
            return route.fulfill(path=PUBLIC/path,content_type='image/'+path.rsplit('.',1)[1])
        if path in ('studio.css','studio-factory.css'):
            return route.fulfill(path=PUBLIC/path, content_type='text/css')
        if path in ('bloom-cube.js', 'studio-preview.js', 'studio-control.js', 'studio-play.js', 'studio-device.js'):
            return route.fulfill(path=PUBLIC/path, content_type='text/javascript')
        if path == 'api/studio/modes':
            return route.fulfill(json=self.catalog)
        if path == 'factory-pack/manifest.json':
            return route.fulfill(json={'animations': []})
        route.abort()

    def hold_lamp_writes(self):
        # Synchronous capture at the shipped fetch boundary; the ACK stays in flight
        # until the test releases it. No timing assumption about network interception.
        self.page.evaluate("""() => {const orig=window.fetch;window.lights=[];
          window.fetch=(url,opts)=>{
            if(url!=='api/light')return orig(url,opts);
            lights.push(JSON.parse(opts.body));
            return new Promise(resolve=>window.releaseLight=()=>resolve(new Response(JSON.stringify({ok:true,responseHex:'00 00 10 00 0d 0a'}))));
          }}""")
        return lambda: self.page.evaluate('lights')

    def test_lamp_drag_and_queued_recall_do_not_cross_selection_or_navigation(self):
        p=self.page; wheel=p.locator('#lamp-wheel'); star=p.locator('#lamp-favorite-toggle'); slot=p.locator('#lamp-favorites button').first
        lights=self.hold_lamp_writes(); star.click(); self.assertEqual(lights(),[])
        for invalidate in ["cube.modeSelection='new';panel.refreshDevice()", "cube.macAddress='replacement';panel.refreshDevice()",
                           "panel.selectMode('clock');panel.selectMode('lamp')", "panel.hide();await panel.show()"]:
            box=wheel.bounding_box(); x=box['x']+box['width']/2; y=box['y']+box['height']/2
            before=len(lights()); p.mouse.move(x,y); p.mouse.down()
            p.mouse.move(x+20,y); slot.evaluate('b=>b.click()')  # Recall coalesces behind the first color.
            p.evaluate('async()=>{'+invalidate+'}'); p.mouse.move(x+45,y); p.mouse.up()
            p.evaluate('releaseLight()'); expect(p.locator('#device-power')).to_be_enabled()
            self.assertEqual(len(lights()),before+1)
        # The initiating press, not the release/click, owns a recall's selection.
        box=slot.bounding_box(); p.mouse.move(box['x']+8,box['y']+8); p.mouse.down()
        p.evaluate("cube.ip=cube.ipAddress='192.0.2.2';panel.refreshDevice()"); p.mouse.up()
        self.assertEqual(len(lights()),before+1)
        slot.press('Enter'); self.assertEqual(lights()[-1],{'ip':'192.0.2.2','red':255,'green':106,'blue':0,'intensity':255})
        p.evaluate('releaseLight()'); expect(p.locator('#device-power')).to_be_enabled()
        wheel.scroll_into_view_if_needed();box=wheel.bounding_box();x=box['x']+box['width']/2;y=box['y']+box['height']/2
        before=len(lights()); p.mouse.move(x,y); p.mouse.down();self.assertEqual(len(lights()),before+1);p.evaluate('releaseLight()')
        expect(p.locator('#device-power')).to_be_enabled(); p.locator('#device-power').evaluate('b=>b.click()')
        expect(p.locator('#selection-mode')).to_have_text('Acknowledged: Off')
        p.mouse.move(x+80,y); p.mouse.up(); self.assertEqual(len(lights()),before+1)

    def test_header_lamp_from_other_tab_late_ack_cannot_arm_replacement(self):
        p=self.page;level=p.locator('#header-brightness');on=p.locator('#device-resume');off=p.locator('#device-power')
        lights=self.hold_lamp_writes();p.locator('#lamp-wheel').press('ArrowRight');p.evaluate('releaseLight()')
        expect(on).to_have_attribute('aria-pressed','true');self.mode('animation');level.fill('0');expect(off).to_be_disabled()
        self.assertEqual(lights()[1],dict(lights()[0],intensity=0));level.fill('39')
        p.evaluate("cube.ip=cube.ipAddress='192.0.2.2';panel.refreshDevice();releaseLight()")
        expect(off).to_be_enabled();expect(on).to_have_attribute('aria-pressed','false');expect(off).to_have_attribute('aria-pressed','false')
        level.fill('40');self.assertEqual(len(lights()),2);self.assertEqual(self.writes,[])

    def test_lamp_replace_press_cannot_turn_into_a_recall(self):
        p=self.page; wheel=p.locator('#lamp-wheel'); star=p.locator('#lamp-favorite-toggle')
        lights=[]
        def ack(r):
            lights.append(r.request.post_data_json);r.fulfill(json={'ok':True,'responseHex':'00 00 10 00 0d 0a'})
        p.route('**/api/light',ack)
        for _ in range(6):
            wheel.press('ArrowRight'); star.click()
        wheel.press('ArrowRight'); star.click(); expect(star).to_have_text('Cancel')
        first=p.locator('#lamp-favorites button').first; box=first.bounding_box()
        p.mouse.move(box['x']+10,box['y']+10); p.mouse.down()
        # A second input cancels replacement while the original pointer is held.
        star.press('Enter'); before=len(lights); p.mouse.up()
        expect(p.locator('#device-power')).to_be_enabled(); self.assertEqual(len(lights),before)
        star.click(); first.click(); expect(star).to_contain_text('Remove'); p.locator('#lamp-undo').click()
        self.assertEqual(len(lights),before)  # Explicit replacement and undo are local, too.

    def test_lamp_drains_only_latest_color_and_keeps_brightness(self):
        p=self.page; wheel=p.locator('#lamp-wheel'); star=p.locator('#lamp-favorite-toggle')
        lights=self.hold_lamp_writes()
        star.click(); star.click(); p.locator('#lamp-undo').click(); self.assertEqual(lights(),[])
        p.locator('#header-brightness').fill('43')
        expect(p.get_by_role('img',name='Lamp illustration: #FF6A00, brightness 43 of 255')).to_be_visible()
        opacity=p.locator('#lamp-cube .emitters').evaluate('e=>Number(getComputedStyle(e).opacity)')
        self.assertAlmostEqual(opacity,43/255,places=5)
        wheel.press('ArrowRight'); wheel.press('ArrowDown'); wheel.press('ArrowDown')
        rgb=bytes.fromhex(wheel.get_attribute('aria-valuetext').split('#')[-1]); self.assertEqual(len(lights()),1)
        p.evaluate('releaseLight()'); p.wait_for_function('lights.length===2')
        self.assertEqual(lights()[1],dict(ip='192.0.2.1',red=rgb[0],green=rgb[1],blue=rgb[2],intensity=43))
        p.evaluate('releaseLight()'); expect(p.locator('#device-power')).to_be_enabled()
        p.locator('#lamp-favorites button').first.click(); self.assertEqual(lights()[-1],dict(ip='192.0.2.1',red=255,green=106,blue=0,intensity=43)); p.evaluate('releaseLight()')

    def test_lamp_feedback_follows_write_evidence_not_http_or_error_text(self):
        p=self.page; writes=[]; reply={}; power=p.locator('#device-power'); wheel=p.locator('#lamp-wheel')
        def respond(route):
            writes.append(route.request.url)
            if not reply:return route.abort()
            return route.fulfill(status=200 if reply.get('ok') else 409,json=reply)
        p.route('**/api/light',respond);p.route('**/api/off',respond)
        for button,label,phase,expected in [(wheel,'Lamp','not-sent','not sent.'),(power,'Off','sent-unverified','sent; reply unverified.'),
                (wheel,'Lamp','unsupported','send status unknown.'),(power,'Off',None,'send status unknown.')]:
            reply.clear()
            if phase:reply.update(ok=False,lightOutcome=phase,error='Fixture refusal')
            before=len(writes); button.press('ArrowRight') if button is wheel else button.click();expect(self.status).to_have_text(label+': '+expected,timeout=1500)
            expect(p.locator('#selection-mode')).not_to_contain_text('Acknowledged:');self.assertEqual(len(writes),before+1)
        # An On without a recipe does not submit anything.
        before=len(writes);p.locator('#device-resume').click();self.assertEqual(len(writes),before)
        expect(self.status).to_contain_text('On: not sent.')
        reply.clear();reply.update(ok=True,responseHex='00 00 10 00 0d 0a');wheel.press('ArrowRight')
        expect(p.locator('#selection-mode')).to_have_text('Acknowledged: Lamp')
        reply.clear();reply.update(ok=False,lightOutcome='sent-unverified');p.locator('#device-resume').click()
        expect(self.status).to_have_text('On: sent; reply unverified.');expect(p.locator('#selection-mode')).to_be_empty()

    def test_ambiguous_lamp_write_does_not_drain_or_replay_slider_release(self):
        p=self.page
        p.route('**/api/light',lambda r:r.fulfill(json={'ok':True,'responseHex':'00 00 10 00 0d 0a'}))
        p.locator('#lamp-wheel').press('ArrowRight');expect(p.locator('#device-resume')).to_have_attribute('aria-pressed','true')
        p.evaluate("""()=>{const send=window.fetch;window.attempts=0;window.fetch=(url,...args)=>{
          if(url!=='api/light')return send(url,...args);attempts++;
          return new Promise(resolve=>window.release=()=>resolve(new Response(JSON.stringify({ok:false,lightOutcome:'sent-unverified'}),{status:502})))};
          const slider=document.querySelector('#header-brightness');slider.value=45;slider.dispatchEvent(new Event('input'));
          slider.value=46;slider.dispatchEvent(new Event('input'));release()}""")
        expect(self.status).to_have_text('Lamp: sent; reply unverified.',timeout=1500)
        p.locator('#header-brightness').dispatch_event('change');self.assertEqual(p.evaluate('attempts'),1)

    def test_preflight_failure_only_in_header(self):
        self.reply={'ok':False,'error':'Mode preflight failed'};self.http_status=409
        self.mode('music');self.music.click()
        expect(self.page.locator('header [role=status]')).to_have_text('Not confirmed: Mode preflight failed',timeout=1200)
        expect(self.page.locator('main')).not_to_contain_text('Mode preflight failed')
        self.assertEqual(len(self.writes),1)

    def test_all_mode_panels_share_animation_edges(self):
        for width in (320,390,1024,1280,1600):
            self.page.set_viewport_size({'width':width,'height':844})
            self.mode('animation')
            box=self.page.locator('#panel-animation').bounding_box()
            for name in ('lamp','clock','music'):
                self.mode(name)
                panel=self.page.locator('#panel-'+name).bounding_box()
                for key in ('x','width'):
                    self.assertAlmostEqual(panel[key],box[key],delta=1,msg=f'{width}px {name} {key}: {panel[key]} vs Animation {box[key]}')
                self.assertLessEqual(self.page.evaluate('document.documentElement.scrollWidth'),width)
        self.assertEqual(self.writes,[])

    def test_segmented_keyboard_navigation_and_mobile_fit_send_nothing(self):
        for width in (320,1024):
            self.page.set_viewport_size({'width':width,'height':844})
            tabs=self.page.get_by_role('tablist',name='Pages').get_by_role('tab')
            self.assertEqual(tabs.all_inner_texts(),['Lamp','Clock','Music','Animation','Weather','Settings'])
            tabs.first.click();tabs.first.press('End');tabs.last.press('ArrowRight')
            expect(tabs.first).to_have_attribute('aria-selected','true')
            for t in tabs.all():
                box=t.bounding_box();self.assertGreaterEqual(box['height'],44)
                self.assertLessEqual(box['x']+box['width'],width)
                self.assertTrue(t.evaluate('b=>b.scrollWidth<=b.clientWidth'))
            for name in ['clock','music']:
                self.mode(name)
                panel=self.page.get_by_role('tabpanel');expect(panel).to_have_count(1)
                for text in ['Use the local time on this phone or computer.', 'The preview shows local time',
                             'The device responds to sounds in the room','Test pulse','Start visualizer','Show clock']:
                    expect(panel).not_to_contain_text(text)
        self.assertEqual(self.writes,[])

    def test_clock_data_receipt_does_not_report_playback_or_arm_brightness(self):
        self.reply = {'ok':True, 'preset':'digital', 'modeAckVerified':False, 'uploadAckVerified':True,
                      'uploadPackets':130, 'uploadBytes':66540}
        self.mode('clock');self.clock.click()
        expect(self.status).to_have_text('Clock data acknowledged. Check the Tittle for playback.')
        self.page.locator('#header-brightness').fill('30')
        self.assertEqual(len(self.writes),1)

    def test_bundled_selection_requires_proof_and_transfer_does_not_arm_controls(self):
        self.catalog['policy']='bundled'
        self.page.evaluate('async () => {panel.hide(); await panel.show()}')
        self.mode('music');expect(self.music).to_be_disabled(timeout=1000)
        self.page.evaluate("cube.modeSelection='fixture-proof';panel.refreshDevice()")
        for mode, tile, preset in [('music',self.music,'glow'), ('clock',self.clock,'digital')]:
            self.mode(mode)
            self.reply={'ok':True,'preset':preset,'modeAckVerified':False,'uploadAckVerified':True}
            tile.click();expect(self.status).to_have_text(mode.title()+' data acknowledged. Check the Tittle for playback.')
            self.page.locator('#device-resume').click();expect(self.status).to_contain_text('Choose a mode')
            self.page.locator('#header-brightness').fill('33')
        self.assertEqual([(body['preset'],body['selection']) for _,_,body in self.writes],
                         [('glow','fixture-proof'),('digital','fixture-proof')])

    def test_digital_local_calendar_only_on_click(self):
        self.mode('clock')
        expect(self.page.get_by_role('button',name='Analog',exact=True)).to_have_count(0)
        expect(self.page.get_by_role('button',name='Show clock')).to_have_count(0)
        self.page.locator('#header-brightness').fill('44')
        self.assertEqual(self.writes, [])
        expect(self.clock).to_be_enabled(timeout=2000)
        self.clock.click()
        expect(self.status).to_contain_text('Cube acknowledged')
        self.assertEqual(self.writes, [('POST', 'api/studio/modes/start', {
            'ip':'192.0.2.1', 'preset':'digital', 'brightness':44,
            'local':{'year':2028,'month':2,'day':29,'hour':23,'minute':58,'second':59}})])

    def test_clock_brightness_release_reapplies_last_face_only(self):
        self.mode('clock');slider=self.page.locator('#header-brightness')
        slider.fill('44');self.assertEqual(self.writes,[])
        self.clock.click();expect(self.status).to_contain_text('Cube acknowledged')
        slider.evaluate("s=>{for(const v of [42,38,32]){s.value=v;s.dispatchEvent(new Event('input'))}}")
        self.assertEqual(len(self.writes),1)
        slider.dispatch_event('change')
        self.page.wait_for_function("document.querySelector('#power-status').textContent.includes('acknowledged')")
        self.assertEqual([p['brightness'] for _,_,p in self.writes],[44,32]);self.assertEqual(self.writes[-1][2]['preset'],'digital')
        slider.dispatch_event('change');self.mode('music');self.mode('clock');slider.fill('30');expect(self.clock).to_be_enabled()
        self.assertEqual(len(self.writes),3);self.assertTrue(self.writes[-1][2]['cacheOnly'])

    def test_clock_slider_after_missing_ack_or_refused_start(self):
        self.mode('clock');slider=self.page.locator('#header-brightness')
        self.reply={'ok':False,'code':'mode_ack_unverified','error':'Check the Tittle.'};self.http_status=502
        self.clock.click();expect(self.status).to_contain_text('Not confirmed');slider.dispatch_event('change')
        self.assertEqual(len(self.writes),1)
        self.reply={'ok':False,'code':'identity_unverified','error':'Identity changed.'}
        slider.fill('57');self.assertEqual(len(self.writes),1)
        self.clock.click();expect(self.status).to_contain_text('Identity changed.');self.assertEqual(len(self.writes),2)
        slider.fill('54');self.assertEqual(len(self.writes),2)

    def test_glow_only_on_click_and_only_matching_ack(self):
        self.mode('music')
        expect(self.page.get_by_role('button',name='Glow',exact=True)).to_have_attribute('aria-pressed','true')
        self.page.locator('#header-brightness').fill('70')
        self.page.locator('#control-sensitivity').fill('24')
        expect(self.page.get_by_role('button', name='Start visualizer')).to_have_count(0)
        self.assertEqual(self.writes, [])
        valid = {'ok':True, 'preset':'glow', 'modeAckVerified':True}
        for reply in [{**valid,'preset':'digital'}, {**valid,'modeAckVerified':'true'},
                      {**valid,'ok':False}, {'ok':True,'responseHex':'00 00 10 00 0d 0a'}, valid]:
            self.reply = reply
            count = len(self.writes)
            self.music.click()
            expect(self.music).to_be_enabled()
            expect(self.status).to_contain_text('Cube acknowledged' if reply == valid else 'Not confirmed')
            self.assertEqual(self.writes[count:], [('POST', 'api/studio/modes/start', {
                'ip':'192.0.2.1','preset':'glow','intensity':70,'sensitivity':24})])

    def music_input(self, field, value, event='input'):
        self.page.locator('#header-brightness' if field=='music-level' else '#control-'+field).evaluate(
            '(s,[v,event])=>{s.value=v;s.dispatchEvent(new Event(event))}',[value,event])
        expect(self.page.locator('#level-readout' if field=='music-level' else '#control-'+field+'-value')).to_have_text(str(value))

    def start_glow(self):
        self.mode('music');self.reply={'ok':True,'preset':'glow','modeAckVerified':True}
        self.music.click();expect(self.status).to_contain_text('Cube acknowledged')

    def test_music_drag_sends_before_release_and_coalesces_latest_pair(self):
        self.start_glow();ack=self.reply;self.reply=None
        with self.page.expect_request(self.base+'api/studio/modes/start',timeout=1500):
            self.music_input('music-level',201)
        expect(self.music).to_be_disabled()
        self.music_input('music-level',20);self.music_input('sensitivity',0);self.music_input('music-level',0)
        self.assertEqual(len(self.writes),2)
        self.reply=ack;self.held.fulfill(json=ack);expect(self.music).to_be_enabled()
        self.music_input('music-level',0,'change');self.music_input('sensitivity',0,'change')
        self.assertEqual(self.writes,[('POST','api/studio/modes/start',{
            'ip':'192.0.2.1','preset':'glow','intensity':i,'sensitivity':s,**({'cacheOnly':True} if ix else {})
        }) for ix,(i,s) in enumerate([(255,50),(201,50),(0,0)])])

    def test_music_drops_queued_pair_and_disarms_on_unconfirmed_write(self):
        for status, failure in [(502,{'code':'mode_ack_unverified'}),(409,{'code':'data_required'}),
                                (200,{'ok':True,'preset':'block','modeAckVerified':True})]:
            with self.subTest(failure=failure):
                self.start_glow();count=len(self.writes);self.reply=None
                with self.page.expect_request(self.base+'api/studio/modes/start'):
                    self.music_input('music-level',90)
                self.music_input('sensitivity',33);self.music_input('music-level',65)
                self.held.fulfill(status=status,json=failure);expect(self.status).to_contain_text('Not confirmed')
                self.music_input('sensitivity',33,'change');self.music_input('sensitivity',60)
                self.assertEqual(len(self.writes),count+1)

    def test_drag_started_before_ack_does_not_gain_authority_mid_gesture(self):
        self.mode('music');self.reply=None;level=self.page.locator('#header-brightness')
        with self.page.expect_request(self.base+'api/studio/modes/start'):self.music.click()
        level.dispatch_event('pointerdown');self.music_input('music-level',54)
        self.held.fulfill(json={'ok':True,'preset':'glow','modeAckVerified':True});expect(self.music).to_be_enabled()
        self.music_input('music-level',52);self.music_input('music-level',52,'change')
        self.assertEqual(len(self.writes),1)

    def test_music_pending_start_is_not_an_active_effect(self):
        self.start_glow();self.reply=None
        with self.page.expect_request(self.base+'api/studio/modes/start'):
            self.music.click()
        self.music_input('music-level',0);self.music_input('sensitivity',100)
        self.held.fulfill(json={'ok':True,'preset':'glow','modeAckVerified':True});expect(self.music).to_be_enabled()
        self.music_input('sensitivity',100,'change')
        self.assertEqual(len(self.writes),2)

    def test_music_late_ack_after_tab_or_target_change_cannot_rearm(self):
        for invalidation in [
                "const old=cube;cube=null;panel.refreshDevice();cube=old;panel.refreshDevice()",
                "cube.ip=cube.ipAddress='192.0.2.2';panel.refreshDevice()",
                "cube.modeSelection='replacement';panel.refreshDevice()"]:
            with self.subTest(invalidation=invalidation):
                self.start_glow();ack=self.reply;self.reply=None;before=len(self.writes)
                with self.page.expect_request(self.base+'api/studio/modes/start'):
                    self.music_input('music-level',88)
                self.music_input('music-level',22);self.page.evaluate(invalidation)
                self.reply=ack;self.held.fulfill(json=ack);expect(self.music).to_be_enabled()
                self.music_input('music-level',23);expect(self.music).to_be_enabled()
                self.assertEqual(len(self.writes),before+1)

    def test_mode_click_ignores_inventory_mac_changes(self):
        for mode, tile, preset in [('clock', self.clock, 'digital'), ('music', self.music, 'glow')]:
            self.mode(mode)
            self.page.evaluate("cube.macAddress = cube.macAddress ? '' : '02:00:00:00:00:02'")
            self.reply = {'ok':True, 'modeAckVerified':True, 'preset':preset}
            tile.click(); expect(self.status).to_contain_text('Cube acknowledged', timeout=1500)
        self.assertEqual([body['preset'] for _,_,body in self.writes], ['digital','glow'])

    def test_explicit_off_then_resume_only_acknowledged_music_on_same_selection(self):
        off=self.page.locator('#device-power');on=self.page.locator('#device-resume')
        off.click();expect(off).to_be_enabled();self.assertEqual([u for _,u,_ in self.writes],['api/off'])
        on.click();expect(self.status).to_contain_text('Choose a mode');self.assertEqual(len(self.writes),1)
        self.music_input('sensitivity',77);self.start_glow();self.mode('animation')
        off.click();expect(off).to_be_enabled();on.click();expect(off).to_be_enabled()
        self.assertEqual(self.writes[-1],('POST','api/studio/modes/start',dict(self.writes[1][2],cacheOnly=True)))
        self.page.evaluate("cube.modeSelection='different-proof';panel.refreshDevice()")
        count=len(self.writes);on.click();expect(self.status).to_contain_text('Choose a mode');self.assertEqual(len(self.writes),count)

    def test_show_cannot_move_a_resume_recipe_to_a_replaced_peer(self):
        self.start_glow();self.page.evaluate("async()=>{panel.hide();cube.ip=cube.ipAddress='192.0.2.2';await panel.show()}")
        self.page.locator('#device-resume').click();expect(self.status).to_contain_text('Choose a mode',timeout=900)
        self.assertEqual(len(self.writes),1)

    def test_clock_resume_keeps_face_and_brightness_but_not_old_time(self):
        self.mode('clock');self.page.locator('#header-brightness').fill('33');self.clock.click();expect(self.status).to_contain_text('acknowledged')
        self.page.locator('#device-power').click();expect(self.page.locator('#selection-mode')).to_have_text('Acknowledged: Off')
        self.page.clock.set_fixed_time('2028-03-01T08:00:12Z');self.page.locator('#device-resume').click()
        expect(self.page.locator('#selection-mode')).to_have_text('Acknowledged: Clock')
        self.assertEqual(self.writes[-1][2],dict(self.writes[0][2],cacheOnly=True,local=dict(year=2028,month=3,day=1,hour=0,minute=0,second=12)))

    def test_header_level_follows_acknowledged_music_even_on_settings(self):
        slider=self.page.locator('header').get_by_role('slider',name='Brightness',exact=True)
        expect(slider).to_have_count(1,timeout=300)
        expect(self.page.locator('main input[type=range][max="255"]')).to_have_count(0)
        on=self.page.locator('#device-resume');off=self.page.locator('#device-power')
        expect(on).to_have_attribute('aria-pressed','false');expect(off).to_have_attribute('aria-pressed','false')
        slider.fill('71');self.assertEqual(self.writes,[])
        self.mode('music');preview=self.music.locator('.preset-art img');self.assertAlmostEqual(preview.evaluate('e=>Number(getComputedStyle(e).opacity)'),71/255,places=4)
        self.start_glow();expect(on).to_have_attribute('aria-pressed','true');self.mode('clock')
        self.page.evaluate("panel.hide();document.querySelector('main').hidden=true")
        slider.fill('0');expect(on).to_have_attribute('aria-pressed','true')
        self.assertEqual(self.writes[-1][2],dict(ip='192.0.2.1',preset='glow',intensity=0,sensitivity=50,cacheOnly=True))
        off.click();expect(off).to_have_attribute('aria-pressed','true');slider.fill('109')
        self.assertEqual(len(self.writes),3);on.click();expect(on).to_have_attribute('aria-pressed','true');self.assertEqual(self.writes[-1][2]['intensity'],109)
        self.page.evaluate("cube.modeSelection='new';panel.refreshDevice()")
        expect(on).to_have_attribute('aria-pressed','false');expect(off).to_have_attribute('aria-pressed','false')
        slider.fill('30');self.assertEqual(len(self.writes),4)

    def test_music_power_off_disarms_sliders(self):
        self.start_glow();power=self.page.locator('#device-power');power.click()
        expect(self.page.locator('#selection-mode')).to_have_text('Acknowledged: Off');self.music_input('music-level',0)
        self.assertEqual([url for _,url,_ in self.writes],['api/studio/modes/start','api/off'])

    def test_cached_music_adjustments_bind_proof_and_stop_on_cache_miss(self):
        self.catalog={'policy':'desktop-cached','presets':['glow']}
        self.page.evaluate('async () => {panel.hide(); await panel.show()}');self.mode('music')
        expect(self.music).to_be_disabled();self.music_input('sensitivity',90);self.assertEqual(self.writes,[])
        expect(self.page.locator('#control-music-hint')).not_to_contain_text('MAC',timeout=1000)
        self.page.evaluate("cube.modeSelection='fixture-proof';panel.refreshDevice()")
        self.start_glow();self.http_status=409;self.reply={'ok':False,'code':'data_required'}
        self.music_input('music-level',19);expect(self.status).to_contain_text('No upload or retry')
        expect(self.music).to_be_enabled();self.music_input('music-level',2)
        self.assertEqual(self.writes,[('POST','api/studio/modes/start',{
            'ip':'192.0.2.1','preset':'glow','selection':'fixture-proof','intensity':i,'sensitivity':90,**({'cacheOnly':True} if i==19 else {})
        }) for i in [255,19]])

    def test_picker_card_selection_and_immediate_music_sample_without_start(self):
        self.mode('music')
        emitters=self.music.locator('.preset-art img');expect(emitters).to_have_count(1,timeout=1000)
        self.music_input('music-level',0);self.music_input('sensitivity',100)
        self.assertEqual(emitters.evaluate("e=>[getComputedStyle(e).opacity,document.querySelector('#control-sensitivity').value]"),['0','100'])
        self.music_input('music-level',255);self.music_input('sensitivity',0)
        self.assertEqual(emitters.evaluate("e=>[getComputedStyle(e).opacity,document.querySelector('#control-sensitivity').value]"),['1','0'])
        self.assertEqual(self.writes,[])

    def test_android_adapter_distinguishes_transfer_receipts_from_mode_acks(self):
        # Exercise the checkout's actual standalone adaptation and native bridge, not an APK build.
        import runpy
        android=PUBLIC.parents[1]/'platforms/android-test'
        adapted=runpy.run_path(str(android/'studio_assets.py'))['public_bytes']('studio-control.js')
        base='https://offline.lumatess.invalid/';page=self.page.context.browser.new_page(service_workers='block');native=[]
        def bridge(op,body):
            native.append((op,body))
            if len(native)==1:return {'ok':True,'modeAckVerified':False,'uploadAckVerified':True,'preset':'glow'}
            if len(native)==3:return {'ok':False,'code':'data_required'}
            return {'ok':True,'modeAckVerified':True,'preset':body.get('preset')}
        page.expose_function('nativeFixture',bridge)
        page.add_init_script("""window.AndroidStudio={legacy:()=>'{"names":{}}',modeCatalog:()=>'["glow"]',
          request:async(id,op,b)=>window.androidReply(id,await nativeFixture(op,JSON.parse(b)))}""")
        def serve(route):
            url=route.request.url
            if url==base:return route.fulfill(content_type='text/html',body='<script src="android.js"></script><main></main>')
            if url==base+'android.js':return route.fulfill(content_type='text/javascript',path=android/'studio/android.js')
            if url in (base+'bloom-cube.js',base+'studio-preview.js'):return route.fulfill(content_type='text/javascript',path=PUBLIC/url.rsplit('/',1)[-1])
            if url==base+'studio-device.js':return route.fulfill(content_type='text/javascript',path=PUBLIC/'studio-device.js')
            if url==base+'studio-control.js':return route.fulfill(content_type='text/javascript',body=adapted)
            route.abort()
        page.route('**/*',serve);page.goto(base)
        page.evaluate('''async html=>{const parsed=new DOMParser().parseFromString(html,'text/html');document.body.prepend(parsed.querySelector('header'));const root=parsed.getElementById('control');
          document.querySelector('main').append(root);const {mountControl}=await import('./studio-control.js');
          const panel=mountControl(root,{headerStatus:(await import('./studio-device.js')).mountHeaderStatus(document),getDevice:()=>({ip:'192.0.2.1',ipAddress:'192.0.2.1',port:9999,modeSelection:'android-proof'})});
          await panel.show();panel.selectMode('music')}''',(PUBLIC/'studio.html').read_text(encoding='utf8'))
        expect(page.locator('#control-effect button')).to_have_count(1)
        expect(page.get_by_role('button',name='Sparks',exact=True)).to_have_count(0);self.assertEqual(native,[])
        glow=page.get_by_role('button',name='Glow',exact=True);glow.click()
        expect(page.locator('#power-status')).to_have_text('Music data acknowledged. Check the Tittle for playback.')
        page.locator('#header-brightness').fill('31');self.assertEqual(len(native),1)
        glow.click();expect(page.locator('#power-status')).to_contain_text('acknowledged the Glow')
        page.locator('#control-sensitivity').evaluate("s=>{s.value=0;s.dispatchEvent(new Event('input'))}")
        expect(page.locator('#power-status')).to_contain_text('No upload or retry');expect(glow).to_be_enabled()
        page.locator('#header-brightness').fill('23')
        self.assertEqual(native,[('studio/modes/start',{'ip':'192.0.2.1','selection':'android-proof',
            'preset':'glow','intensity':i,'sensitivity':s,**({'cacheOnly':True} if s==0 else {})}) for i,s in [(255,50),(31,50),(31,0)]])

    def test_gallery_artwork_and_layout(self):
        import hashlib, json
        names = ['lifting','motion','sand-min','sand','analog','digital','rotation','glow','illusion',
                 'block','ripple','soundtrack','sparks','color-spectrum','spectrum','column','heartbeat','seesaw','box']
        self.catalog = {'presets': names}
        self.page.evaluate('async () => {panel.hide(); await panel.show()}')
        artwork = []
        for group, selected in [('clock','Digital'),('music','Glow')]:
            self.mode(group)
            panel = self.page.get_by_role('tabpanel')
            grid = panel.get_by_role('group',name='Clock face' if group=='clock' else 'Visualizer effect')
            tiles = grid.get_by_role('button')
            settings = panel.locator('.preset-settings')
            expect(settings).to_be_visible(timeout=1500)
            expect(panel.locator('#control-'+group+'-chosen')).to_have_count(0)
            expect(grid.get_by_role('button',name=selected,exact=True)).to_have_attribute('aria-pressed','true')
            for tile in tiles.all():
                img=tile.locator('[aria-hidden=true] img');img.evaluate('i=>i.decode()')
                artwork.append(img.get_attribute('src'))
            tile=tiles.first
            for width in (320,390,480,481,600,680,681,768,1000,1001,1280,1600):
                self.page.set_viewport_size({'width':width,'height':844})
                columns,height = (2,124) if width<=480 else (3,130) if width<=680 else (4,144) if width<=1000 else (6,144)
                metrics = grid.evaluate("""g=>{const s=getComputedStyle(g);return {
                    columns:s.gridTemplateColumns.split(' '),gap:s.gap,padding:[s.paddingTop,s.paddingBottom],
                    nested:(()=>{for(let n=g;n && n!==document.body;n=n.parentElement)
                      if(['auto','scroll'].includes(getComputedStyle(n).overflowY))return true;return false})()}}""")
                self.assertEqual(len(metrics['columns']),columns);self.assertEqual(metrics['gap'],'10px')
                self.assertEqual(metrics['padding'],['4px','4px']);self.assertFalse(metrics['nested'])
                box=grid.bounding_box();card=tile.bounding_box();caption=tile.locator('.preset-caption').bounding_box()
                self.assertAlmostEqual(card['width'],(box['width']-10*(columns-1))/columns,delta=.1)
                self.assertEqual(card['height'],height);self.assertEqual(caption['height'],40)
                controls=settings.bounding_box();self.assertGreaterEqual(controls['y'],box['y']+box['height'])
                self.assertLessEqual(self.page.evaluate('document.documentElement.scrollWidth'),width)
            for slider in settings.get_by_role('slider').all(): slider.fill('37')
            self.assertEqual(self.writes,[])
        self.assertEqual(len(artwork),19);self.assertEqual(len(set(artwork)),19)
        self.assertEqual(artwork,['preset-previews/'+slug+'.png' for slug in names])

    def test_all_picker_tiles_start_once_in_reference_order(self):
        names = {'clock':['Lifting','Motion','Sand(min)','Sand','Analog','Digital','Rotation'],
                 'music':['Glow','Illusion','Block','Ripple','Soundtrack','Sparks','Color Spectrum',
                          'Spectrum','Column','Heartbeat','Seesaw','Box']}
        slug = lambda n:n.lower().replace(' ','-').replace('(min)','-min')
        self.catalog = {'presets': [slug(n) for group in names.values() for n in group][::-1]+['unknown']}
        self.page.evaluate('async () => {panel.hide(); await panel.show()}')
        self.page.set_viewport_size({'width':390,'height':844})
        for group, labels in names.items():
            self.mode(group)
            picker=self.page.get_by_role('group',name='Clock face' if group=='clock' else 'Visualizer effect',exact=True)
            tiles=picker.get_by_role('button');expect(tiles).to_have_count(len(labels),timeout=2000)
            self.assertEqual(len(picker.evaluate('e=>getComputedStyle(e).gridTemplateColumns.split(" ")')),2)
            self.assertEqual(len(self.writes),0 if group=='clock' else len(names['clock']))
            for ix,name in enumerate(labels):
                tile=tiles.nth(ix);expect(tile).to_have_accessible_name(name)
                before=len(self.writes)
                preset=slug(name);self.reply={'ok':True,'preset':preset,'modeAckVerified':True}
                if group=='clock':
                    expected={'brightness':255,'local':{'year':2028,'month':2,'day':29,'hour':23,'minute':58,'second':59}}
                else:
                    expect(self.page.get_by_label('Brightness',exact=True)).to_have_value('255')
                    expected={'intensity':255,'sensitivity':50}
                tile.click();expect(tile).to_have_attribute('aria-pressed','true')
                expect(tile.locator('.preset-check')).to_be_visible()
                expect(picker.locator('button[aria-pressed=true]')).to_have_count(1)
                expect(picker.locator('button[aria-pressed=true] .preset-caption strong')).to_have_text(name)
                expect(self.status).to_contain_text('Cube acknowledged')
                self.assertEqual(self.writes[before:],[('POST','api/studio/modes/start',{'ip':'192.0.2.1','preset':preset,**expected})])

    def test_music_pair_is_shared_across_effects_and_navigation(self):
        self.catalog={'presets':['sparks','block']}
        self.page.evaluate('async () => {panel.hide(); await panel.show()}');self.mode('music')
        level=self.page.get_by_label('Brightness',exact=True)
        mic=self.page.get_by_label('Microphone sensitivity',exact=True)
        for slider,maximum in [(level,'255'),(mic,'100')]:
            expect(slider).to_have_attribute('min','0');expect(slider).to_have_attribute('max',maximum)
        level.fill('0');mic.fill('100')
        self.assertEqual(self.writes,[])
        for preset in ['sparks','block','sparks']:
            self.reply={'ok':True,'preset':preset,'modeAckVerified':True}
            self.page.get_by_role('button',name=preset.title(),exact=True).click()
            expect(self.status).to_contain_text('Cube acknowledged')
            expect(level).to_have_value('0');expect(mic).to_have_value('100')
            self.mode('lamp');self.mode('music')
        self.assertEqual(self.writes,[('POST','api/studio/modes/start',{
            'ip':'192.0.2.1','preset':preset,'intensity':0,'sensitivity':100
        }) for preset in ['sparks','block','sparks']])

    def test_catalog_and_qualified_device_gate_each_start(self):
        for catalog, digital, glow in [({'presets':['glow']},False,True), ({'presets':['digital']},True,False),
                                       ({'presets':['analog','unknown']},False,False), ({'presets':'glow'},False,False)]:
            self.catalog = catalog
            self.page.evaluate('async () => {panel.hide(); await panel.show()}')
            self.mode('clock')
            expect(self.clock).to_have_count(int(digital))
            if digital: expect(self.clock).to_be_enabled()
            self.mode('music')
            expect(self.music).to_have_count(int(glow))
        self.catalog = {'presets':['digital','glow']}
        self.page.evaluate('async () => {cube.port=9998; panel.hide(); await panel.show()}')
        expect(self.music).to_be_disabled()
        self.mode('clock')
        expect(self.clock).to_be_disabled()
        self.page.evaluate('cube.port=9999;panel.refreshDevice()')
        expect(self.clock).to_be_enabled()
        self.page.evaluate("cube.ipAddress='192.0.2.2'")  # stale UI at the instant of click
        self.clock.click()
        expect(self.clock).to_be_disabled()
        self.assertEqual(self.writes, [])

    def test_final_clock_ack_missing_is_an_observation_prompt_not_an_automatic_retry(self):
        self.mode('clock'); self.http_status=504
        message='All clock data sent; final acknowledgement not received. Check the Tittle.'
        self.reply={'ok':False,'code':'clock_final_ack_missing','modeAckVerified':False,'error':message}
        self.clock.click(); expect(self.status).to_have_text(message)
        self.assertEqual(len(self.writes),1)

    def test_unacknowledged_clock_is_not_reported_as_playing_or_retried(self):
        self.catalog={'presets':['digital','motion']};self.page.evaluate('async () => {panel.hide(); await panel.show()}')
        self.mode('clock');self.http_status=502
        for name in ('Digital','Motion'):
            tile=self.page.get_by_role('button',name=name,exact=True)
            self.reply={'ok':False,'modeAckVerified':False,'code':'mode_ack_unverified',
                        'error':'Mode reply unverified. This clock can start without an acknowledgement. Check the Tittle. No retry or upload.'}
            before=len(self.writes);tile.click();expect(self.status).to_contain_text('Not confirmed: Mode reply unverified.')
            expect(self.status).to_contain_text('Check the Tittle.');expect(self.clock).to_be_enabled();self.assertEqual(len(self.writes),before+1)

    def test_pending_start_never_queues_another_mode(self):
        self.reply = None
        self.mode('clock')
        with self.page.expect_request(self.base+'api/studio/modes/start'):
            self.clock.click()
        expect(self.clock).to_be_disabled()
        self.clock.dispatch_event('click')
        self.mode('music')
        expect(self.music).to_be_disabled()
        self.music.dispatch_event('click')
        self.held.fulfill(json={'ok':True,'preset':'digital','modeAckVerified':True})
        expect(self.music).to_be_enabled()
        expect(self.status).to_have_text('')  # late reply belongs to the old panel
        self.assertEqual(len(self.writes), 1)

if __name__=='__main__': unittest.main()
