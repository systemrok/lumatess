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
ORIGINALS = json.loads((RES / 'originals/manifest.json').read_bytes())['animations']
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
                if path=='api/interfaces' and r.request.method=='GET' and not r.request.post_data:
                    return r.fulfill(json={'ok':True,'interfaces':[]})
                if path=='api/studio/device/play':
                    self.hosted_calls.append(body)
                    row=next(r for r in ORIGINALS if r['slug']==body['originalSlug'])
                    return r.fulfill(json=dict(ok=True,kind='scene',id=0x4c4f0002,version=1,firmware='2.10',
                        sha256=row['sha256'],originalSlug=row['slug'],outcome='selected-cached',uploadPackets=0,uploadBytes=0))
                if path=='api/light':
                    self.hosted_lights.append(body);return r.fulfill(json={'ok':True,'responseHex':'00 00 10 00 0d 0a'})
                if path=='api/saved-tittles': return r.fulfill(json={'tittles':ROWS})
                if path=='api/studio/modes': return r.fulfill(json={'presets':[]})
                if path=='api/probe': return r.fulfill(json={'device':next(row for row in ROWS if row['ipAddress']==body['ip'])})
            if path == 'android.js': return r.fulfill(path=ANDROID/'studio/android.js', content_type='text/javascript')
            if path in PUBLIC: return r.fulfill(body=public_bytes(path),content_type={'.js':'text/javascript','.html':'text/html','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp'}[Path(path).suffix])
            if path.startswith(('factory-pack/', 'originals/')) and (RES/path).is_file(): return r.fulfill(path=RES/path)
            bad.append(path); r.abort()
        page.route('**/*',route)
        self.hosted_calls=[];self.hosted_lights=[]
        page.add_init_script('''(() => {
            const rows=ROWS;
            localStorage.setItem('android.prefsImported.v1','1');
            if(!localStorage.getItem('tittleSavedDevices'))localStorage.setItem('tittleSavedDevices',JSON.stringify(rows));
            window.requests=[]; window.seq=0; window.cancelled=[];
            window.AndroidStudio={modeCatalog:()=>'["analog","glow"]', leaveSettings(){}, request(key,op,raw){
                if(op==='cancel-original' && raw==='{}'){cancelled.push(key);return;}
                const body=JSON.parse(raw); requests.push({op,body});
                if(op==='probe') {const n=++seq; androidReply(key,{ok:true,controlSelection:'selection-'+n,
                    device:{...rows.find(r=>r.ipAddress===body.ip),macAddress:sessionStorage['probeMac:'+body.ip]||'',modeSelection:'mode-'+n,currentMode:'Lamp'}});}
                else if(op==='light' || op==='off') androidReply(key,{ok:true,responseHex:'00 00 10 00 0d 0a'});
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
    def explicit_lamp(self):
        p=self.page;ip=self.menu.input_value();level=int(p.locator('#header-brightness').input_value())
        standalone=p.url.startswith(LOCAL)
        def lights():
            return p.evaluate("requests.filter(r=>r.op==='light').map(r=>r.body)") if standalone else self.hosted_lights
        n=len(lights());p.locator('#device-resume').click();expect(p.locator('#selection-mode')).to_have_text('Acknowledged: Lamp')
        fresh=lights()[n:];self.assertEqual(len(fresh),1)
        self.assertEqual({k:fresh[0][k] for k in ('ip','red','green','blue','intensity')},
                         dict(ip=ip,red=255,green=106,blue=0,intensity=level))

    def calls(self):
        return self.page.evaluate("requests.filter(r=>r.op==='studio/device/play').map(r=>r.body)")

    def reply(self, data):
        self.page.evaluate('data=>finish(data)',data); expect(self.page.locator('#device-power')).to_be_enabled()

    def test_factory_level_reselects_once_on_commit_only_after_cached_ack(self):
        self.start();self.select(A);level=self.page.get_by_role('slider',name='Brightness',exact=True)
        level.fill('74');self.assertEqual(self.calls(),[]);self.cloud.click()
        self.reply({'ok':True,'id':ID,'outcome':'selected-cached','uploadPackets':0})
        on=self.page.locator('#device-resume');expect(on).to_have_attribute('aria-pressed','true')
        self.assertEqual(self.calls(),[dict(ip=A,id=ID,selection='selection-1',brightness=74)])
        level.evaluate("e=>{for(const n of [60,32,0]){e.value=n;e.dispatchEvent(new Event('input',{bubbles:true}));}}")
        self.assertEqual(len(self.calls()),1)
        level.dispatch_event('change')
        self.assertEqual(len(self.calls()),2)
        self.assertEqual(self.calls()[1],dict(ip=A,id=ID,brightness=0,cacheOnly=True,selection='selection-1'))
        self.reply({'ok':True,'id':ID,'outcome':'selected-cached','uploadPackets':0})
        level.dispatch_event('change');self.assertEqual(len(self.calls()),2)
        self.cloud.click();self.reply({'ok':True,'id':ID,'outcome':'uploaded'})
        self.assertEqual(self.calls()[-1]['brightness'],0);expect(on).to_have_attribute('aria-pressed','false')
        level.fill('50');self.assertEqual(len(self.calls()),3)

    def test_factory_upload_has_brief_header_and_persistent_named_transfer_receipt(self):
        self.start(); self.select(A); self.filter.select_option('Weather')
        expect(self.page.locator('#library-count')).to_have_text('11')
        self.assertEqual(self.calls(),[]); self.page.clock.install(); self.cloud.click()
        self.reply({'ok':True,'id':ID,'outcome':'uploaded'})  # native shape; no packet count
        expect(self.page.locator('#selection-mode')).to_have_text('Factory: upload acknowledged · Broken Clouds')
        for phrase in ['Broken Clouds', 'upload acknowledged']:
            expect(self.status).to_contain_text(phrase,timeout=1500)
            expect(self.page.locator('#selection-mode')).to_contain_text(phrase)
        expect(self.page.get_by_role('button',name='Details')).to_be_visible()
        self.page.clock.fast_forward(5000); expect(self.status).to_be_empty()
        self.filter.select_option(''); expect(self.page.locator('#selection-mode')).to_contain_text('Broken Clouds')
        expect(self.page.locator('#device-resume')).to_have_attribute('aria-pressed','false')
        self.select(B); expect(self.page.locator('#selection-mode')).not_to_contain_text('Broken Clouds')
        self.assertEqual(self.calls(),[{'ip':A,'id':ID,'selection':'selection-1','brightness':255}])

    def test_no_mac_refused_factory_tile_keeps_prior_cached_selection(self):
        self.start();self.select(A);self.cloud.click()
        cached=dict(ok=True,id=ID,outcome='selected-cached',uploadPackets=0);self.reply(cached)
        other=next(r['id'] for r in CATALOG if r['name']=='3D NET')
        self.page.get_by_role('button',name='3D NET',exact=True).click()
        self.reply(dict(ok=False,factoryOutcome='not-sent',error='Selection expired.'))
        expect(self.status).to_contain_text('not sent');on=self.page.locator('#device-resume')
        expect(on).to_have_attribute('aria-pressed','false');on.click()
        first=dict(ip=A,id=ID,brightness=255,selection='selection-1')
        self.assertEqual(self.calls(),[first,dict(first,id=other),dict(first,cacheOnly=True)])
        self.reply(cached);expect(on).to_have_attribute('aria-pressed','true')
        self.assertEqual(self.page.evaluate('requests.map(r=>r.op)'),['interfaces','probe']+['studio/device/play']*3)

    def test_header_status_lifetime_and_replacement(self):
        self.start()
        page = self.page
        page.clock.install(time='2026-01-01T00:00:00Z')
        page.clock.pause_at('2026-01-01T00:01:00Z')
        page.evaluate("async () => { window.notice = (await import('./studio-device.js')).mountHeaderStatus(document); }")
        for state in ('ok', 'receipt'):
            with self.subTest(state=state):
                page.evaluate("s => notice(s, 'Acknowledged')", state)
                page.clock.fast_forward(4999)
                self.assertEqual(self.status.text_content(), 'Acknowledged')
                page.clock.fast_forward(1)
                self.assertEqual(self.status.text_content(), '')
        page.evaluate("() => { window.finishOld = notice('ok', 'Connected'); }")
        page.clock.fast_forward(4500)
        page.evaluate("() => { notice('error', 'Not confirmed'); finishOld(); }")
        self.assertEqual(self.status.text_content(), 'Not confirmed')
        page.clock.fast_forward(10000)
        self.assertEqual(self.status.text_content(), 'Not confirmed')

    def test_success_timer_leaves_open_details_readable(self):
        self.start(); self.select(A); self.page.clock.install(); self.cloud.click()
        self.reply(dict(ok=True,id=ID,outcome='selected-cached',uploadPackets=0))
        self.page.get_by_role('button',name='Details').click(); self.page.clock.fast_forward(5000)
        expect(self.status).to_be_empty(); dialog=self.page.get_by_role('dialog'); expect(dialog).to_be_visible(timeout=600)
        expect(dialog).not_to_contain_text('Visible playback was not verified')
        for text in ['Broken Clouds', A, 'command acknowledged']:
            expect(dialog).to_contain_text(text)
        self.page.get_by_role('button',name='Close',exact=True).click()
        expect(self.page.locator('#selection-mode')).to_have_text('Factory: command acknowledged · Broken Clouds')
        self.assertEqual(len(self.calls()),1)

    def test_pending_no_target_and_evidence_levels(self):
        self.start(); self.filter.select_option('Weather'); self.cloud.click()
        expect(self.status).to_contain_text('Nothing sent',timeout=1200)
        self.assertEqual(self.calls(),[]); self.select(B)
        for reply,summary in [
            ({'ok':False,'factoryOutcome':'not-sent','error':'Selection expired.'}, 'not sent'),
            ({'ok':False,'factoryOutcome':'sent-unverified','error':'Unexpected selection reply.'}, 'sent; reply unverified'),
            ({'ok':False,'error':'Bridge unavailable'}, 'send status unknown'),
            ({'ok':True}, 'send status unknown'),
            ({'ok':True,'id':ID+1,'outcome':'selected-cached','uploadPackets':0}, 'send status unknown'),
            ({'ok':True,'id':ID,'outcome':'uploaded','uploadPackets':0}, 'send status unknown'),
            ({'ok':True,'id':ID,'outcome':'uploaded','uploadPackets':1,'uploadBytes':600}, 'send status unknown'),
            ({'ok':True,'id':ID,'outcome':'uploaded','uploadBytes':600}, 'send status unknown'),
            ({'ok':True,'id':ID,'outcome':'selected-cached','uploadPackets':0,'uploadBytes':128}, 'send status unknown'),
            ({'ok':True,'id':ID,'outcome':'uploaded','kind':'scene'}, 'send status unknown'),
            ({'ok':True,'id':ID,'outcome':'selected-cached','uploadPackets':2}, 'send status unknown'),
            ({'ok':True,'id':ID,'outcome':'selected-cached','uploadPackets':0,'factoryOutcome':'not-sent'}, 'send status unknown'),
            ({'ok':True,'id':ID,'outcome':'selected-cached','uploadPackets':0}, 'command acknowledged'),
        ]:
            with self.subTest(reply=reply):
                n=len(self.calls()); self.cloud.press('Enter'); expect(self.status).to_contain_text('Sending')
                self.cloud.click(); self.page.locator('#library-collection').select_option('originals')
                sand=self.page.get_by_role('button',name='Magnetic Sand'); sand.click(); self.assertEqual(len(self.calls()),n+1)
                self.page.locator('#library-collection').select_option('factory'); self.reply(reply)
                expect(self.status).to_contain_text(summary,timeout=1200)
                self.page.get_by_role('button',name='Details').click(); dialog=self.page.get_by_role('dialog')
                for token in ['Broken Clouds','Fixture Light',B]: expect(dialog).to_contain_text(token)
                self.page.get_by_role('button',name='Close',exact=True).click()
                if summary!='command acknowledged':
                    expect(self.page.locator('#selection-mode')).not_to_contain_text('Acknowledged')
                    self.explicit_lamp()
                self.assertEqual(self.calls()[n:],[{'ip':B,'id':ID,'selection':'selection-1','brightness':255}])

    def test_late_reply_after_reselection_cannot_clear_new_status_or_rearm(self):
        self.start(); self.select(A); self.cloud.click(); self.menu.select_option(B)
        expect(self.status).to_contain_text('connected'); self.menu.select_option(A); expect(self.status).to_contain_text('connected')
        self.reply({'ok':True,'id':ID,'outcome':'selected-cached','uploadPackets':0})
        expect(self.status).to_contain_text('connected'); self.explicit_lamp(); self.assertEqual(len(self.calls()),1)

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
        self.explicit_lamp()
        self.assertEqual(len(self.calls()),1)

    def test_standalone_new_all_eight_preview_then_play_only_on_explicit_activation(self):
        self.start(); collection=self.page.locator('#library-collection')
        expect(collection.locator('option[value=originals]')).to_have_text('New',timeout=1200)
        collection.select_option('originals'); rows=json.loads((RES/'originals/manifest.json').read_bytes())['animations']
        rows.sort(key=lambda row: row['title'].casefold())
        cards=self.page.locator('#originals-library button.factory-card'); expect(cards).to_have_count(8)
        self.assertEqual([card.get_attribute('aria-label') for card in cards.all()],[r['title'] for r in rows])
        for row in rows:
            card=self.page.get_by_role('button',name=row['title'],exact=True);card.click()
            expect(self.status).to_contain_text('No verified device')
        self.assertEqual(self.page.evaluate('requests'),[{'op':'interfaces','body':{}}]); self.select(B)
        collection.select_option('factory');self.filter.select_option('Weather');collection.select_option('originals')
        self.page.emulate_media(reduced_motion='reduce'); self.page.locator('#header-brightness').fill('37')
        self.assertEqual(self.page.evaluate('requests.map(r=>r.op)'),['interfaces','probe'])
        expected=[]
        for row in rows:
            card=self.page.get_by_role('button',name=row['title'],exact=True);card.tap()
            expected.append(dict(ip=B,originalSlug=row['slug'],brightness=37,selection='selection-1'))
            self.assertEqual(self.calls(),expected)
            self.reply(dict(ok=True,originalSlug=row['slug'],kind='scene',outcome='uploaded',
                            uploadPackets=(row['bytes']+511)//512,uploadBytes=row['bytes']))
            expect(self.status).to_contain_text('New: upload acknowledged'); expect(self.status).to_contain_text(row['title'])
            expect(self.page.locator('#device-resume')).to_have_attribute('aria-pressed','false')
        self.explicit_lamp()
        self.assertEqual(self.calls(),expected)

    def test_standalone_reopen_probes_saved_target_but_never_replays_original(self):
        self.start();self.select(A);self.page.locator('#library-collection').select_option('originals')
        tile=self.page.get_by_role('button',name='Magnetic Sand',exact=True); tile.click()
        self.reply(dict(ok=True,originalSlug='magnetic-sand',kind='scene',outcome='selected-cached',uploadPackets=0))
        expect(self.page.locator('#device-resume')).to_have_attribute('aria-pressed','true')
        self.page.reload();expect(self.page.locator('#device-power')).to_be_enabled()
        self.page.locator('#library-collection').select_option('originals');expect(tile).to_be_visible()
        self.assertEqual(self.page.evaluate('requests.map(r=>r.op)'),['interfaces','probe']);self.explicit_lamp()
        self.assertEqual(self.page.evaluate('requests.map(r=>r.op)'),['interfaces','probe','light'])

    def test_persistent_animation_only_for_freshly_identified_mac(self):
        self.start();p=self.page; mac='02:00:00:00:fe:01';on=p.locator('#device-resume')
        # The native probe returns identity independently of the saved inventory row.
        p.evaluate('([a,b,mac])=>{sessionStorage["probeMac:"+a]=mac;sessionStorage["probeMac:"+b]="02:00:00:00:fe:02"}',[A,B,mac])
        self.select(A);p.locator('#header-brightness').fill('73');self.cloud.click()
        receipt=dict(ok=True,id=ID,outcome='selected-cached',uploadPackets=0)
        self.reply(receipt);off=p.locator('#device-power');off.click();expect(off).to_have_attribute('aria-pressed','true')
        p.reload();expect(off).to_be_enabled();expect(on).to_have_attribute('aria-pressed','false')
        self.assertEqual(p.evaluate('requests.map(r=>r.op)'),['interfaces','probe']);on.click()
        self.assertEqual(self.calls(),[dict(ip=A,id=ID,cacheOnly=True,brightness=73,selection='selection-1',expectedMac=mac)])
        self.reply(receipt);expect(p.locator('#header-brightness')).to_have_value('73')
        self.select(B);p.locator('#header-brightness').fill('41');self.explicit_lamp()
        self.select(A);on.click();self.assertEqual(self.calls()[-1]['selection'],'selection-3');self.reply(receipt)
        self.select(B);on.click();expect(p.locator('#selection-mode')).to_have_text('Acknowledged: Lamp')
        expect(p.locator('#header-brightness')).to_have_value('41')
        self.assertEqual(p.evaluate("requests.filter(r=>r.op==='light').at(-1).body.intensity"),41)
        # A saved row still carries the MAC but the new status reply does not.
        p.evaluate('ip=>delete sessionStorage["probeMac:"+ip]',A);self.select(A);n=len(self.calls());on.click()
        expect(p.locator('#selection-mode')).to_have_text('Acknowledged: Lamp');self.assertEqual(len(self.calls()),n)
        p.evaluate('([ip,mac])=>sessionStorage["probeMac:"+ip]=mac',[A,mac]);self.select(B);self.select(A);on.click()
        self.assertEqual(self.calls()[-1]['id'],ID);self.reply(receipt)
        keys=p.evaluate("Object.keys(localStorage).filter(k=>k.startsWith('lumatess.power.')).sort()")
        self.assertEqual(keys,['lumatess.power.v1.'+mac,'lumatess.power.v1.02:00:00:00:fe:02'])
        self.assertEqual(json.loads(p.evaluate('k=>localStorage.getItem(k)',keys[0])),
                         dict(kind='Animation',settings=dict(id=ID,brightness=73),lastNonzero=73))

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
                self.explicit_lamp();self.assertEqual(self.calls()[n:],[body])
        n=len(self.calls());tile.click();self.menu.select_option(B);expect(self.status).to_contain_text('connected')
        self.assertEqual(self.page.evaluate('cancelled'),[self.page.evaluate('playKey')])
        self.reply(cached);expect(self.status).to_contain_text('connected');self.explicit_lamp()
        self.assertEqual(self.calls()[n:],[body])

    def test_switch_target_cancels_pending_cache_only_resume_by_request_id(self):
        self.start();self.select(A);self.page.locator('#library-collection').select_option('originals')
        tile=self.page.get_by_role('button',name='Prism Tide',exact=True);tile.click()
        cached=dict(ok=True,outcome='selected-cached',kind='scene',originalSlug='prism-tide',uploadPackets=0)
        self.reply(cached);on=self.page.locator('#device-resume');on.click();expect(on).to_be_disabled()
        self.menu.select_option(B);expect(self.status).to_contain_text('connected')
        self.assertEqual(self.page.evaluate('cancelled'),[self.page.evaluate('playKey')])
        self.reply(cached);self.explicit_lamp()
        self.assertEqual([b.get('cacheOnly') for b in self.calls()],[None,True])

    def test_unverified_cached_selection_is_acknowledged_without_arming_brightness(self):
        self.start(); self.select(B)
        self.page.locator('#library-collection').select_option('originals')
        self.page.get_by_role('button',name='Prism Tide',exact=True).click()
        self.reply(dict(ok=True,kind='scene',originalSlug='prism-tide',outcome='selected-cached',
                        uploadPackets=0,uploadBytes=0,cacheUnverified=True))
        expect(self.page.locator('#selection-mode')).to_have_text('New: cached selection acknowledged · Prism Tide',timeout=1000)
        expect(self.page.locator('#device-resume')).to_have_attribute('aria-pressed','false')
        self.page.locator('#header-brightness').fill('96')
        self.page.locator('#tab-lamp').click()
        self.assertEqual(len(self.calls()),1)
        self.assertEqual(self.page.evaluate("requests.filter(r=>r.op==='light')"),[])

    def checked_power_history(self,prior=False,verified=True):
        self.start();self.select(A);p=self.page;slider=p.locator('#header-brightness')
        if prior:
            slider.fill('38');self.cloud.click();self.reply(dict(ok=True,id=ID,outcome='selected-cached',uploadPackets=0))
        else:slider.fill('12')
        p.locator('#library-collection').select_option('originals');p.get_by_role('button',name='Droplight',exact=True).click()
        cached=dict(ok=True,kind='scene',originalSlug='droplight',outcome='selected-cached',uploadPackets=0,uploadBytes=0,cacheUnverified=True)
        key='00000000-0000-4000-8000-000000000001';ticket='00000000-0000-4000-8000-000000000002'
        self.reply(dict(cached,brightnessKey=key))
        if verified:
            slider.fill('255');self.reply(dict(cached,activeVerified=True,resumeTicket=ticket))
        off=p.locator('#device-power');off.click();expect(off).to_have_attribute('aria-pressed','true')
        return cached,key,ticket

    def checked_power_cycle(self,prior):
        cached,key,ticket=self.checked_power_history(prior);p=self.page;on=p.locator('#device-resume')
        n=p.evaluate('requests.length');on.click()
        sent=p.evaluate('(n)=>requests.slice(n).map(r=>[r.op,r.body])',n)
        expected=dict(ip=A,selection='selection-1',originalSlug='droplight',brightness=255,cacheOnly=True,resumeTicket=ticket)
        self.assertEqual(sent,[['studio/device/play',expected]])
        t2='00000000-0000-4000-8000-000000000003'
        self.reply(dict(cached,darkVerified=True,resumeTicket=t2));expect(on).to_have_attribute('aria-pressed','true')
        for token in [key,ticket,t2]:self.assertNotIn(token,p.evaluate('JSON.stringify(localStorage)'))
        p.locator('#device-power').click();expect(on).to_be_enabled();n=p.evaluate('requests.length')
        p.locator('#header-brightness').fill('31');self.assertEqual(n,p.evaluate('requests.length'));on.click()
        self.assertEqual(self.calls()[-1],dict(expected,brightness=31,resumeTicket=t2))
        self.reply(dict(cached,activeVerified=True)) # Not an Off witness; do not rearm or retry.
        expect(self.status).to_contain_text('Power not confirmed');on.click()
        expect(self.status).to_contain_text('Select the animation');self.assertEqual(n+1,p.evaluate('requests.length'))

    def test_checked_on_reload_requires_selection_not_old_saved_title(self):
        self.start();p=self.page
        p.evaluate('ip=>sessionStorage["probeMac:"+ip]="02:00:00:00:fe:01"',A)
        self.select(A);self.cloud.click();self.reply(dict(ok=True,id=ID,outcome='selected-cached',uploadPackets=0))
        p.locator('#library-collection').select_option('originals');p.get_by_role('button',name='Droplight',exact=True).click()
        self.reply(dict(ok=True,kind='scene',originalSlug='droplight',outcome='selected-cached',uploadPackets=0,cacheUnverified=True))
        p.locator('#device-power').click();expect(p.locator('#device-power')).to_have_attribute('aria-pressed','true')
        p.reload();on=p.locator('#device-resume');expect(on).to_be_enabled();on.click()
        expect(self.status).to_contain_text('Select the animation')
        self.assertEqual(p.evaluate('requests.map(r=>r.op)'),['interfaces','probe'])

    def test_checked_on_cannot_substitute_lamp(self):self.checked_power_cycle(False)
    def test_checked_on_cannot_substitute_previous_factory_title(self):self.checked_power_cycle(True)

    def test_unchecked_new_off_does_not_revive_previous_title(self):
        self.checked_power_history(True,False);p=self.page;n=p.evaluate('requests.length')
        p.locator('#device-resume').click();expect(self.status).to_contain_text('Select the animation')
        self.assertEqual(n,p.evaluate('requests.length'))

    def test_standalone_fresh_profile_checks_droplight_on_each_brightness_commit(self):
        # B5-040: a key permits a live check, not ordinary cache replay or Power On.
        self.start();self.select(A);p=self.page
        p.locator('#library-collection').select_option('originals')
        slider=p.locator('#header-brightness');slider.fill('12')
        p.get_by_role('button',name='Droplight',exact=True).click()
        initial=dict(ip=A,selection='selection-1',originalSlug='droplight',brightness=12)
        self.assertEqual(self.calls(),[initial])
        key='00000000-0000-4000-8000-000000000001'
        cached=dict(ok=True,kind='scene',originalSlug='droplight',outcome='selected-cached',
                    uploadBytes=0,uploadPackets=0,cacheUnverified=True)
        self.reply(dict(cached,brightnessKey=key))
        expected=[initial]
        for level in (255,12):
            slider.evaluate("(e,v)=>{e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}",level)
            self.assertEqual(self.calls(),expected)
            slider.dispatch_event('change')
            expected.append(dict(initial,brightness=level,cacheOnly=True,brightnessKey=key))
            self.assertEqual(self.calls(),expected)
            self.reply(dict(cached,activeVerified=True))
            expect(self.status).to_contain_text('acknowledged Animation brightness')
            expect(slider).to_have_value(str(level))
            expect(p.locator('#device-resume')).to_have_attribute('aria-pressed','false')
        self.assertNotIn(key,p.evaluate('JSON.stringify(localStorage)'))
        self.assertEqual(self.calls(),expected)

    def test_checked_brightness_after_upload_does_not_arm_power_or_replay_failed_changes(self):
        self.start();self.select(A);p=self.page
        p.locator('#library-collection').select_option('originals');slider=p.locator('#header-brightness')
        slider.fill('12');p.get_by_role('button',name='Droplight',exact=True).click()
        key='00000000-0000-4000-8000-000000000001'
        receipt=dict(ok=True,kind='scene',originalSlug='droplight')
        self.reply(dict(receipt,outcome='uploaded',uploadPackets=2,uploadBytes=992,brightnessKey=key))
        slider.fill('255');adjust=dict(ip=A,selection='selection-1',originalSlug='droplight',brightnessKey=key,cacheOnly=True,brightness=255)
        self.assertEqual(self.calls()[1:],[adjust])
        cached=dict(receipt,outcome='selected-cached',uploadPackets=0,uploadBytes=0)
        self.reply(dict(cached,activeVerified=True));expect(self.status).to_contain_text('acknowledged Animation')
        slider.fill('98');slider.fill('51');self.reply(cached)  # No live verification; discard queued level.
        expect(self.status).to_contain_text('Not confirmed');expect(slider).to_have_value('255')
        self.assertEqual(self.calls()[1:],[adjust,dict(adjust,brightness=98)])
        self.assertNotIn(key,p.evaluate('JSON.stringify(localStorage)'))
        # A stale adjustment or transfer receipt cannot justify a fallback Lamp.
        p.locator('#device-resume').click();expect(self.status).to_contain_text('Select the animation')
        self.assertEqual(p.evaluate("requests.filter(r=>r.op==='light')"),[])
        self.assertEqual(len(self.calls()),3)

    def test_standalone_new_resume_is_explicit_cache_only_and_needs_scene_receipt(self):
        self.start();self.select(B);self.page.locator('#library-collection').select_option('originals')
        body=dict(ip=B,brightness=255,originalSlug='prism-tide',selection='selection-1')
        cached=dict(ok=True,originalSlug='prism-tide',outcome='selected-cached',kind='scene',uploadPackets=0)
        tile=self.page.get_by_role('button',name='Prism Tide',exact=True);tile.click();self.reply(cached)
        expect(self.page.locator('#selection-mode')).to_have_text('New: command acknowledged · Prism Tide'); self.assertEqual(self.calls(),[body])
        resume=dict(body,cacheOnly=True,brightness=96)
        self.page.locator('#header-brightness').fill('96');self.reply(cached)
        self.page.locator('#tab-lamp').click();self.assertEqual(self.calls(),[body,resume])
        on=self.page.locator('#device-resume')
        on.click();self.reply(cached);expect(on).to_have_attribute('aria-pressed','true')
        expect(self.page.locator('#selection-mode')).to_have_text('New: command acknowledged · Prism Tide')
        on.click();self.reply(dict(cached,id=ID));expect(on).to_have_attribute('aria-pressed','false')
        expect(self.status).to_have_text('Power not confirmed.');self.assertEqual(self.calls(),[body,resume,resume,resume])
        self.page.locator('#tab-animation').click();tile.click();self.reply(cached)
        on.click();self.reply({k:v for k,v in cached.items() if k!='kind'});expect(on).to_have_attribute('aria-pressed','false')
        expect(self.status).to_have_text('Power not confirmed.');self.assertEqual(self.calls(),[body,resume,resume,resume,dict(body,brightness=96),resume])
        self.assertEqual(self.page.evaluate("requests.filter(r=>r.op==='light')"),[])

    def test_verified_touch_dispatches_one_original_not_just_a_preview(self):
        self.start(); self.select(B); self.page.locator('#library-collection').select_option('originals')
        self.assertEqual(self.calls(),[])
        self.page.get_by_role('button',name='Spiral Comet',exact=True).tap()
        self.assertEqual(self.calls(),[dict(ip=B, originalSlug='spiral-comet', selection='selection-1', brightness=255)])
        self.reply(dict(ok=True, kind='scene', originalSlug='spiral-comet',outcome='selected-cached',uploadPackets=0,uploadBytes=0))
        expect(self.status).to_contain_text('New: command acknowledged')

    def test_hosted_android_new_still_plays_one_slug(self):
        self.start('https://server.invalid'); self.select(B); collection=self.page.locator('#library-collection')
        expect(collection.locator('option[value=originals]')).to_have_text('New'); collection.select_option('originals')
        expect(self.page.locator('#originals-library')).not_to_contain_text(re.compile('preview only',re.I))
        self.assertEqual(self.hosted_calls,[]); self.page.get_by_role('button',name='Spiral Comet',exact=True).click()
        expect(self.status).to_have_text('New: command acknowledged · Spiral Comet')
        expect(self.page.locator('#selection-mode')).to_have_text('New: command acknowledged · Spiral Comet')
        self.assertEqual(self.hosted_calls,[{'ip':B,'brightness':255,'originalSlug':'spiral-comet'}]); self.assertEqual(self.page.evaluate('requests'),[])

    def test_hosted_android_brightness_reselects_same_original_without_upload(self):
        self.start('https://server.invalid');self.select(B);p=self.page
        p.locator('#library-collection').select_option('originals')
        p.get_by_role('button',name='Spiral Comet',exact=True).click()
        expect(self.status).to_contain_text('New: command acknowledged')
        slider=p.locator('#header-brightness');slider.fill('64')
        expect(self.status).to_contain_text('acknowledged Animation')
        self.assertEqual(self.hosted_calls,[dict(ip=B,originalSlug='spiral-comet',brightness=255),
                                           dict(ip=B,originalSlug='spiral-comet',brightness=64,cacheOnly=True)])
        self.assertEqual(p.evaluate('requests'),[])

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
        expect(self.status).to_contain_text('command acknowledged'); self.assertEqual(self.calls(),[body])
        self.page.locator('#device-resume').click(); self.reply({'ok':True,'id':id_,'outcome':'selected-cached','uploadPackets':0})
        self.assertEqual(self.calls(),[body,dict(body,cacheOnly=True)])

    def test_factory_resume_rejects_matching_id_with_original_slug(self):
        self.start(); self.select(A)
        body=dict(ip=A,id=ID,selection='selection-1',brightness=255)
        cached=dict(ok=True,id=ID,outcome='selected-cached',uploadPackets=0)
        mode=self.page.locator('#selection-mode'); on=self.page.locator('#device-resume')
        self.cloud.click(); self.reply(cached)
        expect(mode).to_have_text('Factory: command acknowledged · Broken Clouds')
        on.click(); self.reply(dict(cached,originalSlug='spiral-comet'))
        self.assertEqual(self.calls(),[body,dict(body,cacheOnly=True)])
        expect(mode).to_be_empty(); expect(on).to_have_attribute('aria-pressed','false')
        expect(self.status).to_have_text('Power not confirmed.')
        on.click();self.reply(cached);expect(mode).to_have_text('Factory: command acknowledged · Broken Clouds')
        self.assertEqual(self.calls(),[body,dict(body,cacheOnly=True),dict(body,cacheOnly=True)])
        self.assertEqual(self.page.evaluate("requests.filter(r=>r.op==='light')"),[])

    def test_hosted_new_resume_rejects_matching_slug_with_invalid_slot(self):
        self.start('https://server.invalid'); self.select(B)
        self.page.locator('#library-collection').select_option('originals')
        body=dict(ip=B,originalSlug='spiral-comet',brightness=255)
        mode=self.page.locator('#selection-mode'); on=self.page.locator('#device-resume')
        self.page.get_by_role('button',name='Spiral Comet',exact=True).click()
        expect(mode).to_have_text('New: command acknowledged · Spiral Comet')
        def invalid_slot(route):
            self.hosted_calls.append(route.request.post_data_json)
            route.fulfill(json=dict(ok=True,originalSlug='spiral-comet',kind='scene',id=-1,
                                    outcome='selected-cached',uploadPackets=0,uploadBytes=0))
        self.page.route('**/api/studio/device/play',invalid_slot)
        on.click(); expect(on).to_be_enabled()
        self.assertEqual(self.hosted_calls,[body,dict(body,cacheOnly=True)])
        expect(mode).to_be_empty(); expect(on).to_have_attribute('aria-pressed','false')
        expect(self.status).to_have_text('Power not confirmed.')
        self.page.unroute('**/api/studio/device/play',invalid_slot)
        on.click();expect(mode).to_have_text('New: command acknowledged · Spiral Comet')
        self.assertEqual(self.hosted_calls,[body,dict(body,cacheOnly=True),dict(body,cacheOnly=True)])
        self.assertEqual(self.hosted_lights,[])
        self.assertEqual(self.page.evaluate('requests'),[])

    def test_leaving_animation_while_pending_does_not_install_late_resume(self):
        self.start(); self.select(A); self.cloud.click(); self.page.locator('#tab-lamp').click()
        self.reply({'ok':True,'id':ID,'outcome':'selected-cached','uploadPackets':0})
        expect(self.status).not_to_contain_text('Broken Clouds',timeout=1000)
        expect(self.page.locator('#selection-mode')).not_to_contain_text('Animation')
        self.explicit_lamp()
        self.assertEqual(len(self.calls()),1)

    def test_newer_collection_load_error_survives_old_factory_completion(self):
        self.start(); self.select(B); self.cloud.click()
        self.page.route('**/originals/manifest.json',lambda r:r.fulfill(status=503,body=''))
        self.page.locator('#library-collection').select_option('originals')
        expect(self.status).to_contain_text('New animations unavailable'); self.page.locator('#status-details').click()
        self.reply({'ok':True,'id':ID,'outcome':'selected-cached','uploadPackets':0})
        expect(self.page.get_by_role('dialog')).to_contain_text('New animations unavailable')
        expect(self.status).to_contain_text('New animations unavailable'); self.page.locator('#status-close').click()
        self.explicit_lamp(); self.assertEqual(len(self.calls()),1)

    def test_hosted_new_transfer_and_refusal_phases_are_not_playback(self):
        self.start('https://server.invalid'); self.select(A); self.page.clock.install()
        self.page.locator('#library-collection').select_option('originals')
        row=next(r for r in ORIGINALS if r['slug']=='magnetic-sand')
        tile=self.page.get_by_role('button',name=row['title'],exact=True)
        uploaded=dict(ok=True,kind='scene',id=0x4c4f0001,version=1,firmware='2.10',sha256=row['sha256'],
            originalSlug=row['slug'],outcome='uploaded',uploadBytes=row['bytes'],uploadPackets=(row['bytes']+511)//512)
        for status,reply,phrase in [
                (200,uploaded,'upload acknowledged'),
                (200,dict(uploaded,uploadBytes=row['bytes']+1),'send status unknown'),
                (200,dict(uploaded,originalSlug='spiral-comet'),'send status unknown'),
                (200,dict(uploaded,kind='factory-binary'),'send status unknown'),
                (409,dict(ok=False,code='cube_identity',error='Open Settings and probe again.'),'not sent'),
                (503,dict(ok=False,code='originals_integrity',error='The bundled Original failed verification.'),'not sent'),
                (409,dict(ok=False,code='unverified_cache',error='Cached scene selected; contents unverified. No upload sent.'),'New: cache unverified'),
                (503,dict(ok=False,code='receipt_failed',error='The device acknowledged playback, but Lumatess could not confirm its receipt on disk. Do not retry automatically.'),'receipt not saved'),
                (504,dict(ok=False,code='timeout',error='Device response timed out.'),'send status unknown')]:
            with self.subTest(status=status,reply=reply):
                count=len(self.hosted_calls)
                def respond(route):
                    self.hosted_calls.append(route.request.post_data_json); route.fulfill(status=status,json=reply)
                self.page.route('**/api/studio/device/play',respond); tile.click()
                expect(self.status).to_contain_text(phrase,timeout=1000); expect(self.status).to_contain_text(row['title'])
                expect(self.page.locator('#device-resume')).to_have_attribute('aria-pressed','false')
                self.page.clock.fast_forward(5000)
                if reply==uploaded:
                    expect(self.status).to_be_empty(); expect(self.page.locator('#selection-mode')).to_contain_text(phrase)
                else:
                    expect(self.status).to_contain_text(phrase); expect(self.page.locator('#selection-mode')).to_be_empty()
                    self.page.get_by_role('button',name='Details').click(); dialog=self.page.get_by_role('dialog')
                    for text in [A, row['title'], 'No automatic retry']: expect(dialog).to_contain_text(text)
                    expect(dialog).not_to_contain_text('acknowledged playback')
                    self.page.get_by_role('button',name='Close',exact=True).click()
                self.assertEqual(self.hosted_calls[count:],[dict(ip=A,originalSlug=row['slug'],brightness=255)])
                self.page.unroute('**/api/studio/device/play',respond)

    def test_hosted_preflight_refusal_is_not_confused_with_ambiguous_io(self):
        self.start('https://server.invalid'); self.select(B); sent=[]
        for status,code,summary in [(503,'factory_integrity','not sent'),(409,'busy','not sent'),(502,'invalid_reply','send status unknown')]:
            def refuse(r):
                sent.append(r.request.post_data_json); r.fulfill(status=status,json={'ok':False,'code':code,'error':'Fixture diagnostic.'})
            self.page.route('**/api/studio/device/play',refuse); self.cloud.click(); expect(self.status).to_contain_text(summary,timeout=1000)
            self.page.unroute('**/api/studio/device/play',refuse)
        self.assertEqual(sent,[{'ip':B,'brightness':255,'id':ID}]*3)

if __name__=='__main__': unittest.main()