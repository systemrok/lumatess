"""Animation receipts with synthetic device identities and scripted replies; no device I/O."""
import json
import os
from pathlib import Path
import re
import sys
import unittest
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
ANDROID = ROOT / 'platforms/android-test'
sys.path.insert(0, str(ANDROID))
from studio_assets import PUBLIC, public_bytes  # read-only source transformation

A, B = '10.88.254.16', '10.88.254.15'
ROWS = [dict(ipAddress=ip, port=9999, name='Fixture Light', source='device-status', firmwareVersionLabel=fw)
        for ip, fw in [(A, '2.10'), (B, '2.5')]]
RES = ROOT / 'app/resources'
CATALOG = json.loads((RES / 'factory-pack/manifest.json').read_bytes())['animations']
ID = next(r['id'] for r in CATALOG if r['name'] == 'Broken Clouds')
LOCAL = 'https://offline.lumatess.invalid'

class SourceShell(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw = sync_playwright().start()
        cls.browser = cls.pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE') or cls.pw.chromium.executable_path,
            args=['--disable-background-networking', '--no-proxy-server'])

    @classmethod
    def tearDownClass(cls):
        cls.browser.close(); cls.pw.stop()

    def start(self, origin=LOCAL):
        page = self.page = self.browser.new_page(viewport={'width': 800, 'height': 1100}, has_touch=True, service_workers='block')
        self.addCleanup(page.context.close)
        bad = []; self.addCleanup(lambda: self.assertEqual(bad, []))
        page.on('pageerror', lambda err: bad.append(str(err)))
        page.set_default_timeout(2500)
        def route(r):
            url = r.request.url
            path = urlsplit(url).path.lstrip('/')
            if not url.startswith(origin+'/'): bad.append(url); return r.abort()
            if origin!=LOCAL and path.startswith('api/'):
                body=r.request.post_data_json if r.request.post_data else {}
                if path=='api/studio/device/play': self.hosted_calls.append(body); return r.fulfill(json={'ok':True,'originalSlug':body.get('originalSlug'),'outcome':'selected-cached','uploadPackets':0})
                if path=='api/saved-tittles': return r.fulfill(json={'tittles':ROWS})
                if path=='api/studio/modes': return r.fulfill(json={'presets':[]})
                if path=='api/probe': return r.fulfill(json={'device':next(row for row in ROWS if row['ipAddress']==body['ip'])})
            if path == 'android.js': return r.fulfill(path=ANDROID/'studio/android.js', content_type='text/javascript')
            if path in PUBLIC: return r.fulfill(body=public_bytes(path),content_type={'.js':'text/javascript','.html':'text/html','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp'}[Path(path).suffix])
            if path.startswith(('factory-pack/', 'originals/')) and (RES/path).is_file(): return r.fulfill(path=RES/path)
            bad.append(path); r.abort()
        page.route('**/*',route)
        self.hosted_calls=[]
        page.add_init_script('''(() => {
            const rows=ROWS;
            localStorage.setItem('android.prefsImported.v1','1');
            localStorage.setItem('tittleSavedDevices',JSON.stringify(rows));
            window.requests=[]; window.seq=0; window.cancelled=[];
            window.AndroidStudio={modeCatalog:()=>'["analog","glow"]', leaveSettings(){}, request(key,op,raw){
                if(op==='cancel-original' && raw==='{}'){cancelled.push(key);return;}
                const body=JSON.parse(raw); requests.push({op,body});
                if(op==='probe') {const n=++seq; androidReply(key,{ok:true,controlSelection:'selection-'+n,
                    device:{...rows.find(r=>r.ipAddress===body.ip),modeSelection:'mode-'+n,currentMode:'Lamp'}});}
                else if(op==='interfaces') androidReply(key,{interfaces:[]});
                else if(op==='studio/device/play') {window.playKey=key;window.finish=data=>androidReply(key,data);}
                else throw Error('Unexpected native request: '+op);
            }};
        })()'''.replace('ROWS',json.dumps(ROWS)))
        page.goto(origin+'/studio.html#animation')
        self.menu=page.locator('#active-device'); self.status=page.locator('#power-status'); self.filter=page.locator('#factory-category')
        self.cloud=page.get_by_role('button',name='Broken Clouds',exact=True)
        expect(page.locator('#library-count')).to_have_text('138')

    def select(self,ip):
        self.menu.select_option(ip); expect(self.page.locator('#device-power')).to_be_enabled()

class AnimationReceipts(SourceShell):
    def calls(self):
        return self.page.evaluate("requests.filter(r=>r.op==='studio/device/play').map(r=>r.body)")

    def reply(self, data):
        self.page.evaluate('data=>finish(data)',data); expect(self.page.locator('#device-power')).to_be_enabled()

    def test_factory_level_reaches_bridge_only_at_explicit_start(self):
        self.start();self.select(A);level=self.page.get_by_role('slider',name='Brightness',exact=True)
        level.fill('74');self.assertEqual(self.calls(),[]);self.cloud.click()
        self.reply({'ok':True,'id':ID,'outcome':'selected-cached','uploadPackets':0})
        on=self.page.locator('#device-resume');expect(on).to_have_attribute('aria-pressed','true')
        self.assertEqual(self.calls(),[dict(ip=A,id=ID,selection='selection-1',brightness=74)])
        level.fill('0');expect(self.status).to_contain_text('next explicit start');self.assertEqual(len(self.calls()),1)
        self.cloud.click();self.reply({'ok':True,'id':ID,'outcome':'uploaded'})
        self.assertEqual(self.calls()[-1]['brightness'],0);expect(on).to_have_attribute('aria-pressed','false')
        level.fill('50');self.assertEqual(len(self.calls()),2)

    def test_weather_upload_has_persistent_attributed_transfer_receipt(self):
        self.start(); self.select(A); self.filter.select_option('Weather')
        expect(self.page.locator('#library-count')).to_have_text('11')
        self.assertEqual(self.calls(),[]); self.page.clock.install(); self.cloud.click()
        self.reply({'ok':True,'id':ID,'outcome':'uploaded'})  # native shape; no packet count
        expect(self.status).to_contain_text(re.compile('upload acknowledged',re.I),timeout=1500)
        self.page.clock.fast_forward(5000)
        self.filter.select_option(''); expect(self.status).to_contain_text('Broken Clouds')
        self.page.get_by_role('button',name='Details').click()
        dialog=self.page.get_by_role('dialog'); expect(dialog).to_contain_text(A); expect(dialog).to_contain_text('Fixture Light')
        expect(dialog).to_contain_text(re.compile('playback.*not verified',re.I))
        self.assertEqual(self.calls(),[{'ip':A,'id':ID,'selection':'selection-1','brightness':255}])

    def test_pending_no_target_and_evidence_levels(self):
        self.start(); self.filter.select_option('Weather'); self.cloud.click()
        expect(self.cloud).to_have_attribute('aria-pressed','true'); expect(self.status).to_contain_text('Nothing sent',timeout=1200)
        self.assertEqual(self.calls(),[]); self.select(B)
        for reply,summary in [
            ({'ok':False,'factoryOutcome':'not-sent','error':'Selection expired.'}, 'not sent'),
            ({'ok':False,'factoryOutcome':'sent-unverified','error':'Unexpected selection reply.'}, 'sent; reply unverified'),
            ({'ok':False,'error':'Bridge unavailable'}, 'send status unknown'),
            ({'ok':True}, 'send status unknown'),
            ({'ok':True,'id':ID+1,'outcome':'selected-cached','uploadPackets':0}, 'send status unknown'),
            ({'ok':True,'id':ID,'outcome':'uploaded','uploadPackets':0}, 'send status unknown'),
            ({'ok':True,'id':ID,'outcome':'selected-cached','uploadPackets':0,'uploadBytes':128}, 'send status unknown'),
            ({'ok':True,'id':ID,'outcome':'uploaded','kind':'scene'}, 'send status unknown'),
            ({'ok':True,'id':ID,'outcome':'selected-cached','uploadPackets':2}, 'send status unknown'),
            ({'ok':True,'id':ID,'outcome':'selected-cached','uploadPackets':0,'factoryOutcome':'not-sent'}, 'send status unknown'),
            ({'ok':True,'id':ID,'outcome':'selected-cached','uploadPackets':0}, 'cached selection acknowledged'),
        ]:
            with self.subTest(reply=reply):
                n=len(self.calls()); self.cloud.press('Enter'); expect(self.status).to_contain_text('Sending')
                self.cloud.click(); self.page.locator('#library-collection').select_option('originals')
                sand=self.page.get_by_role('button',name='Magnetic Sand'); sand.click(); expect(sand).to_have_attribute('aria-pressed','false')
                self.page.locator('#library-collection').select_option('factory'); self.reply(reply)
                expect(self.status).to_contain_text(summary,timeout=1200)
                self.page.get_by_role('button',name='Details').click(); dialog=self.page.get_by_role('dialog')
                for token in ['Broken Clouds','Fixture Light',B]: expect(dialog).to_contain_text(token)
                self.page.get_by_role('button',name='Close',exact=True).click()
                if summary!='cached selection acknowledged':
                    expect(self.page.locator('#selection-mode')).not_to_contain_text('Acknowledged')
                    self.page.locator('#device-resume').click(); expect(self.status).to_contain_text('Choose a mode')
                self.assertEqual(self.calls()[n:],[{'ip':B,'id':ID,'selection':'selection-1','brightness':255}])

    def test_late_reply_after_reselection_cannot_clear_new_status_or_rearm(self):
        self.start(); self.select(A); self.cloud.click(); self.menu.select_option(B)
        expect(self.status).to_contain_text('connected'); self.menu.select_option(A); expect(self.status).to_contain_text('connected')
        self.reply({'ok':True,'id':ID,'outcome':'selected-cached','uploadPackets':0})
        expect(self.status).to_contain_text('connected'); self.page.locator('#device-resume').click()
        expect(self.status).to_contain_text('Choose a mode'); self.assertEqual(len(self.calls()),1)

    def test_mutated_display_target_requires_another_gesture(self):
        self.start(); self.select(A)
        # Exercise a synchronous identity/session change before any refresh callback.
        self.page.evaluate("""async ip=>{
          const target={ip,ipAddress:ip,port:9999,name:'Fixture Light',modeSelection:'old'};
          const picker=(await import('./studio-factory.js')).createAnimationPicker(document,{
            getTarget:()=>target,headerStatus:(await import('./studio-device.js')).mountHeaderStatus(document)});
          const card=picker.cardFor({name:'Snapshot probe',selection:{id:100}});
          document.body.append(card);picker.refreshTarget();target.modeSelection='new';card.click();
        }""",A)
        expect(self.status).to_contain_text('Device changed',timeout=1200); self.assertEqual(self.calls(),[])

    def test_newer_mode_action_owns_status_even_on_same_verified_target(self):
        self.start(); self.select(A); self.cloud.click(); self.page.locator('#tab-clock').click()
        self.page.get_by_role('button',name='Analog',exact=True).click()
        self.reply({'ok':True,'id':ID,'outcome':'selected-cached','uploadPackets':0})
        expect(self.status).not_to_contain_text('Broken Clouds'); expect(self.page.locator('#selection-mode')).not_to_contain_text('Animation')
        self.page.locator('#device-resume').click(); expect(self.status).to_contain_text('Choose a mode')
        self.assertEqual(len(self.calls()),1)

    def test_standalone_new_all_seven_preview_then_play_only_on_explicit_activation(self):
        self.start(); collection=self.page.locator('#library-collection')
        expect(collection.locator('option[value=originals]')).to_have_text('New',timeout=1200)
        collection.select_option('originals'); rows=json.loads((RES/'originals/manifest.json').read_bytes())['animations']
        cards=self.page.locator('#originals-library button.factory-card'); expect(cards).to_have_count(7)
        self.assertEqual(cards.all_text_contents(),[r['title']+'✓' for r in rows])
        for row in rows:
            card=self.page.get_by_role('button',name=row['title'],exact=True);card.click()
            expect(card).to_have_attribute('aria-pressed','true'); expect(self.status).to_contain_text('No verified device')
            img=card.locator('img');expect(img).to_have_attribute('src',f"originals/{row['slug']}/motion.webp"); img.evaluate('i=>i.decode()')
        self.assertEqual(self.page.evaluate('requests'),[]); self.select(B)
        collection.select_option('factory');self.filter.select_option('Weather');collection.select_option('originals')
        self.page.emulate_media(reduced_motion='reduce'); self.page.locator('#header-brightness').fill('37')
        self.assertEqual(self.page.evaluate('requests.map(r=>r.op)'),['probe'])
        expected=[]
        for row in rows:
            card=self.page.get_by_role('button',name=row['title'],exact=True);card.tap()
            expected.append(dict(ip=B,originalSlug=row['slug'],brightness=37,selection='selection-1'))
            self.assertEqual(self.calls(),expected)
            self.reply(dict(ok=True,originalSlug=row['slug'],kind='scene',outcome='uploaded',
                            uploadPackets=(row['bytes']+511)//512,uploadBytes=row['bytes']))
            expect(self.status).to_contain_text('New: upload acknowledged'); expect(self.status).to_contain_text(row['title'])
            expect(self.page.locator('#device-resume')).to_have_attribute('aria-pressed','false')
        self.page.locator('#device-resume').click(); expect(self.status).to_contain_text('Choose a mode')
        self.assertEqual(self.calls(),expected)

    def test_standalone_reopen_probes_saved_target_but_never_replays_original(self):
        self.start();self.select(A);self.page.locator('#library-collection').select_option('originals')
        tile=self.page.get_by_role('button',name='Magnetic Sand',exact=True); tile.click()
        self.reply(dict(ok=True,originalSlug='magnetic-sand',kind='scene',outcome='selected-cached',uploadPackets=0))
        expect(self.page.locator('#device-resume')).to_have_attribute('aria-pressed','true')
        self.page.reload();expect(self.page.locator('#device-power')).to_be_enabled()
        self.page.locator('#library-collection').select_option('originals');expect(tile).to_have_attribute('aria-pressed','false')
        self.page.locator('#device-resume').click();expect(self.status).to_contain_text('Choose a mode')
        self.assertEqual(self.page.evaluate('requests.map(r=>r.op)'),['probe'])

    def test_standalone_play_rejects_conflicting_or_unknown_fields_before_native(self):
        self.start(); self.select(B)
        self.page.evaluate("""()=>{AndroidStudio.request=(id,op,raw)=>{
          requests.push({op,body:JSON.parse(raw)});androidReply(id,{ok:true})}}""")
        send="([suffix,raw,method])=>fetch('api/studio/device/play'+suffix,{method,body:raw}).then(r=>r.json())"
        slug='spiral-comet'; valid=dict(ip=B,originalSlug=slug)
        invalid=[dict(valid,id=ID),dict(valid,originalSlug='unknown'),dict(valid,originalSlug=None),
                 dict(valid,sceneId='manual'),dict(valid,source='manual'),dict(valid,expectedMac='override'),
                 dict(valid,selection='spoof'),dict(valid,cacheOnly=False),dict(valid,cacheOnly='true'),
                 dict(valid,brightness=-1),dict(valid,brightness=256),dict(valid,brightness='1'),
                 dict(ip=B,id=-1),dict(ip=B,id=True),dict(ip=B),dict(valid,ip=A),None,[]]
        for suffix,raw,method in [('',json.dumps(b),'POST') for b in invalid]+[
                ('?id=9',json.dumps(valid),'POST'),('#x',json.dumps(valid),'POST'),('', '{', 'POST'),('',None,'GET')]:
            with self.subTest(suffix=suffix,raw=raw,method=method):
                response=self.page.evaluate(send,[suffix,raw,method]); self.assertIs(response['ok'],False)
                self.assertEqual(response.get('factoryOutcome'),'not-sent')
        self.assertEqual(self.calls(),[])

    def test_standalone_new_without_control_proof_never_calls_native_play(self):
        self.start();self.page.locator('#library-collection').select_option('originals')
        tile=self.page.get_by_role('button',name='Prism Tide',exact=True)
        self.page.evaluate("""()=>{const reply=androidReply;window.androidReply=(id,d)=>{
            if(d.device)d.controlSelection=' ';reply(id,d)}}""")
        self.select(B); tile.click();expect(self.status).to_contain_text('New: not sent',timeout=1000)
        self.assertEqual(self.calls(),[])

    def test_standalone_new_busy_failure_and_late_receipt(self):
        self.start(); self.select(A); self.page.locator('#library-collection').select_option('originals')
        tile=self.page.get_by_role('button',name='Magnetic Sand',exact=True); slug='magnetic-sand'
        on=self.page.locator('#device-resume'); body=dict(ip=A,selection='selection-1',brightness=255,originalSlug=slug)
        cached=dict(ok=True,outcome='selected-cached',originalSlug=slug,kind='scene',uploadPackets=0)
        for result,summary in [(dict(ok=False,code='busy',error='Another request pending.'),'not sent'),
                               (dict(ok=False,factoryOutcome='sent-unverified',code='unverified_cache',error='Unverified cache.'),'sent; reply unverified'),
                               (dict(ok=False,factoryOutcome='not-sent',code='cube_identity',error='Identity changed.'),'not sent'),
                               (dict(cached,originalSlug='spiral-comet'),'send status unknown'),
                               (dict(cached,kind='factory-binary'),'send status unknown'),
                               ({k:v for k,v in cached.items() if k!='kind'},'send status unknown'),
                               (dict(cached,uploadBytes=5),'send status unknown'),
                               (dict(cached,id=ID),'send status unknown'),
                               (dict(cached,outcome='uploaded',uploadBytes=684,uploadPackets=1),'send status unknown'),
                               (dict(cached,outcome='uploaded',uploadBytes=600,uploadPackets=2),'send status unknown')]:
            with self.subTest(result=result):
                n=len(self.calls());tile.click();expect(on).to_be_disabled(); tile.click()
                self.page.get_by_role('button',name='Spiral Comet',exact=True).click();self.reply(result)
                expect(self.status).to_contain_text('New: '+summary);expect(self.status).to_contain_text('Magnetic Sand')
                on.click();expect(self.status).to_contain_text('Choose a mode');self.assertEqual(self.calls()[n:],[body])
        n=len(self.calls());tile.click();self.menu.select_option(B);expect(self.status).to_contain_text('connected')
        self.assertEqual(self.page.evaluate('cancelled'),[self.page.evaluate('playKey')])
        self.reply(cached);expect(self.status).to_contain_text('connected');on.click();expect(self.status).to_contain_text('Choose a mode')
        self.assertEqual(self.calls()[n:],[body])

    def test_switch_target_cancels_pending_cache_only_resume_by_request_id(self):
        self.start();self.select(A);self.page.locator('#library-collection').select_option('originals')
        tile=self.page.get_by_role('button',name='Prism Tide',exact=True);tile.click()
        cached=dict(ok=True,outcome='selected-cached',kind='scene',originalSlug='prism-tide',uploadPackets=0)
        self.reply(cached);on=self.page.locator('#device-resume');on.click();expect(on).to_be_disabled()
        self.menu.select_option(B);expect(self.status).to_contain_text('connected')
        self.assertEqual(self.page.evaluate('cancelled'),[self.page.evaluate('playKey')])
        self.reply(cached);on.click();expect(self.status).to_contain_text('Choose a mode')
        self.assertEqual([b.get('cacheOnly') for b in self.calls()],[None,True])

    def test_standalone_new_resume_is_explicit_cache_only_and_needs_scene_receipt(self):
        self.start();self.select(B);self.page.locator('#library-collection').select_option('originals')
        body=dict(ip=B,brightness=255,originalSlug='prism-tide',selection='selection-1')
        cached=dict(ok=True,originalSlug='prism-tide',outcome='selected-cached',kind='scene',uploadPackets=0)
        tile=self.page.get_by_role('button',name='Prism Tide',exact=True);tile.click();self.reply(cached)
        expect(self.page.locator('#selection-mode')).to_have_text('Acknowledged: Animation'); self.assertEqual(self.calls(),[body])
        self.page.locator('#header-brightness').fill('96');self.page.locator('#tab-lamp').click();self.assertEqual(self.calls(),[body])
        on=self.page.locator('#device-resume');resume=dict(body,cacheOnly=True,brightness=96)
        on.click();self.reply(cached);expect(on).to_have_attribute('aria-pressed','true')
        on.click();self.reply(dict(cached,id=ID));expect(on).to_have_attribute('aria-pressed','false')
        on.click();expect(self.status).to_contain_text('Choose a mode');self.assertEqual(self.calls(),[body,resume,resume])
        self.page.locator('#tab-animation').click();tile.click();self.reply(cached)
        on.click();self.reply({k:v for k,v in cached.items() if k!='kind'});expect(on).to_have_attribute('aria-pressed','false')
        on.click();expect(self.status).to_contain_text('Choose a mode');self.assertEqual(self.calls(),[body,resume,resume,dict(body,brightness=96),resume])

    def test_verified_touch_dispatches_one_original_not_just_a_preview(self):
        self.start(); self.select(B); self.page.locator('#library-collection').select_option('originals')
        self.assertEqual(self.calls(),[])
        self.page.get_by_role('button',name='Spiral Comet',exact=True).tap()
        self.assertEqual(self.calls(),[dict(ip=B, originalSlug='spiral-comet', selection='selection-1', brightness=255)])
        self.reply(dict(ok=True, kind='scene', originalSlug='spiral-comet',outcome='selected-cached',uploadPackets=0,uploadBytes=0))
        expect(self.status).to_contain_text('New: cached selection acknowledged')

    def test_hosted_android_new_still_plays_one_slug(self):
        self.start('https://server.invalid'); self.select(B); collection=self.page.locator('#library-collection')
        expect(collection.locator('option[value=originals]')).to_have_text('New'); collection.select_option('originals')
        expect(self.page.locator('#originals-library')).not_to_contain_text(re.compile('preview only',re.I))
        self.assertEqual(self.hosted_calls,[]); self.page.get_by_role('button',name='Spiral Comet',exact=True).click()
        expect(self.page.locator('#selection-mode')).to_have_text('Acknowledged: Animation')
        self.assertEqual(self.hosted_calls,[{'ip':B,'brightness':255,'originalSlug':'spiral-comet'}]); self.assertEqual(self.page.evaluate('requests'),[])

    def test_adapter_refusal_before_bridge_is_not_a_transport_failure(self):
        self.start(); send="body=>fetch('api/studio/device/play',{method:'POST',body:JSON.stringify(body)}).then(r=>r.json())"
        for body in [{'ip':A,'id':ID}, {'ip':A,'originalSlug':'spiral-comet'}]:
            self.assertEqual(self.page.evaluate(send,body).get('factoryOutcome'),'not-sent')
        self.assertEqual(self.calls(),[]); self.select(A)
        self.page.evaluate("()=>{AndroidStudio.request=()=>{throw Error('Bridge disconnected')};}")
        self.cloud.click(); expect(self.status).to_contain_text('send status unknown'); expect(self.status).not_to_contain_text('not sent')
        self.assertEqual(self.calls(),[])

    def test_native_write_witness_excludes_status_and_starts_at_selection_write(self):
        # Compiler-free wiring guard; runtime UI tests consume the resulting JSON,
        # not a claim of Java execution or native transport qualification.
        src=ANDROID/'src/local/lumatess/preview'; studio=(src/'LocalStudio.java').read_text('utf8'); link=(src/'TittleLink.java').read_text('utf8')
        self.assertIn('"factoryOutcome"',studio)
        select=next(line for line in link.splitlines() if 'byte[] selection = exchange' in line)
        self.assertIn('progress',select)
        self.assertIn('number(b,"brightness",255)',studio)
        self.assertIn('TittleLink.play(cm,bound,ip,row,data,brightness,current,check,cacheOnly,receipt)',studio)
        self.assertIn('TittlePackets.start(id, version, frameCount, interval, brightness)',select)
        self.assertIn('packet[9] = (byte) intensity;', (src/'TittlePackets.java').read_text('utf8'))
        status=next(line for line in link.splitlines() if 'check.accept(TittleStatus.parse(exchange' in line)
        self.assertNotIn('progress',status)
        ordered=['beforeWrite.check();','progress.accept("unknown")','.write(packet);','.flush();','progress.accept("sent-unverified")']
        positions=[link.index(s) for s in ordered]; self.assertEqual(positions,sorted(positions))

    def test_late_hosted_new_response_cannot_clear_new_target_status(self):
        self.start('https://server.invalid'); self.select(A); self.page.locator('#library-collection').select_option('originals')
        held=[]; self.page.route('**/api/studio/device/play',lambda r:held.append(r))
        tile=self.page.get_by_role('button',name='Magnetic Sand',exact=True)
        with self.page.expect_request('**/api/studio/device/play'): tile.click()
        self.menu.select_option(B); expect(self.status).to_contain_text('connected')
        held[0].fulfill(json={'ok':True,'outcome':'selected-cached','uploadPackets':0}); expect(self.page.locator('#device-power')).to_be_enabled()
        expect(self.status).to_contain_text('connected',timeout=800); expect(self.page.locator('#selection-mode')).not_to_contain_text('Acknowledged')
        self.assertEqual([r.request.post_data_json for r in held],[{'ip':A,'brightness':255,'originalSlug':'magnetic-sand'}])

    def test_current_cached_selection_arms_exactly_one_explicit_cache_only_resume(self):
        self.start(); self.select(B); card=self.page.get_by_role('button',name='3D NET',exact=True)
        id_=next(r['id'] for r in CATALOG if r['name']=='3D NET'); body={'ip':B,'id':id_,'selection':'selection-1','brightness':255}
        card.click(); self.reply({'ok':True,'id':id_,'outcome':'selected-cached','uploadPackets':0})
        expect(self.status).to_contain_text('cached selection acknowledged'); self.assertEqual(self.calls(),[body])
        self.page.locator('#device-resume').click(); self.reply({'ok':True,'id':id_,'outcome':'selected-cached','uploadPackets':0})
        self.assertEqual(self.calls(),[body,dict(body,cacheOnly=True)])

    def test_leaving_animation_while_pending_does_not_install_late_resume(self):
        self.start(); self.select(A); self.cloud.click(); self.page.locator('#tab-lamp').click()
        self.reply({'ok':True,'id':ID,'outcome':'selected-cached','uploadPackets':0})
        expect(self.status).not_to_contain_text('Broken Clouds',timeout=1000)
        expect(self.page.locator('#selection-mode')).not_to_contain_text('Animation')
        self.page.locator('#device-resume').click(); expect(self.status).to_contain_text('Choose a mode')
        self.assertEqual(len(self.calls()),1)

    def test_newer_collection_load_error_survives_old_factory_completion(self):
        self.start(); self.select(B); self.cloud.click()
        self.page.route('**/originals/manifest.json',lambda r:r.fulfill(status=503,body=''))
        self.page.locator('#library-collection').select_option('originals')
        expect(self.status).to_contain_text('New animations unavailable'); self.page.locator('#status-details').click()
        self.reply({'ok':True,'id':ID,'outcome':'selected-cached','uploadPackets':0})
        expect(self.page.get_by_role('dialog')).to_contain_text('New animations unavailable')
        expect(self.status).to_contain_text('New animations unavailable'); self.page.locator('#status-close').click()
        self.page.locator('#device-resume').click(); expect(self.status).to_contain_text('Choose a mode'); self.assertEqual(len(self.calls()),1)

    def test_hosted_preflight_refusal_is_not_confused_with_ambiguous_io(self):
        self.start('https://server.invalid'); self.select(B); sent=[]
        for status,code,summary in [(503,'factory_integrity','not sent'),(409,'busy','not sent'),(502,'invalid_reply','send status unknown')]:
            def refuse(r):
                sent.append(r.request.post_data_json); r.fulfill(status=status,json={'ok':False,'code':code,'error':'Fixture diagnostic.'})
            self.page.route('**/api/studio/device/play',refuse); self.cloud.click(); expect(self.status).to_contain_text(summary,timeout=1000)
            self.page.unroute('**/api/studio/device/play',refuse)
        self.assertEqual(sent,[{'ip':B,'brightness':255,'id':ID}]*3)

if __name__=='__main__': unittest.main()
