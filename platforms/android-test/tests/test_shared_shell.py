"""Exercise the signed APK at phone dimensions. All requests intercepted, no source fallback."""
import json,mimetypes,os,subprocess,sys,tempfile,unittest,zipfile
import re
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
ANDROID=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ANDROID.parent/'desktop'))
from picker_qa import check_factory, selected, motion
IP='10.77.0.91';MAC='02:00:00:00:00:91';DEVICE={'ipAddress':IP,'name':'Fixture','macAddress':MAC,'port':9999,'source':'device-status','firmwareVersionLabel':'2.5'}
CLOCK='lifting motion sand-min sand analog digital rotation'.split();MUSIC='glow illusion block ripple soundtrack sparks color-spectrum spectrum column heartbeat seesaw box'.split()
class SharedShell(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        name=os.getenv('STUDIO_TEST_APK')
        if not name:
            tmp=tempfile.TemporaryDirectory();cls.addClassCleanup(tmp.cleanup);subprocess.run([sys.executable,'-B',str(ANDROID/'build.py'),'--out',tmp.name],check=True);name=next(Path(tmp.name).glob('*.apk'))
        cls.apk=zipfile.ZipFile(name);cls.addClassCleanup(cls.apk.close);cls.mapping=json.loads(cls.apk.read('assets/studio/media-map.json'))
        pw=sync_playwright().start();cls.addClassCleanup(pw.stop);edge=Path('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe');cls.browser=pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE') or (str(edge) if edge.exists() else None));cls.addClassCleanup(cls.browser.close)
    def start(self,local,loopback=None,lan=False,legacy=False):
        ctx=self.browser.new_context(viewport={'width':390,'height':844},is_mobile=True,has_touch=True,service_workers='block');self.addCleanup(ctx.close)
        self.page=p=ctx.new_page();self.calls=[];self.errors=[];self.refuse=False;self.proof=None;self.probed=dict(DEVICE);self.failure=None;self.upload=False;self.rows=[];p.on('pageerror',lambda e:self.errors.append(str(e)));self.addCleanup(self.assertEqual,self.errors,[])
        if local:del self.probed['macAddress']
        base='https://lan-fixture.lumatess.invalid/' if lan else loopback or ('https://offline.lumatess.invalid/' if local else 'https://private.example/studio/')
        def fixture(op,m,b):
            self.calls.append((op,m,b))
            if op=='interfaces':return {'interfaces':[{'kind':'Wi-Fi','interface':'fixture','address':'10.77.0.2'}]}
            if op=='scan':return {'devices':[dict(DEVICE,source='device-info',firmwareSource='device-status')]}
            if op=='probe':return {'device':dict(self.probed,modeSelection=self.proof), **({'controlSelection':'fixture-control-generation'} if local else {})}
            if op in ('light','off'):return {'ok':True,'lightAckVerified':True,'responseHex':'unexpected' if self.refuse else '00 00 0d 0a'}
            if op=='studio/device/play':return {'ok':True,'outcome':'selected-cached','uploadPackets':0,**({'originalSlug':b['originalSlug'],'kind':'scene'} if 'originalSlug' in b else {'id':b['id']})}
            if op=='studio/modes':return {'presets':CLOCK+MUSIC}
            if op=='studio/modes/start' and self.failure:return {'ok':False,'code':self.failure,'error':'Fixture refusal','modeAckVerified':False}
            if op=='studio/modes/start' and self.upload:return {'ok':True,'preset':b['preset'],'modeAckVerified':False,'uploadAckVerified':True}
            if op=='studio/modes/start':return {'ok':True,'preset':b['preset'],'modeAckVerified':not self.refuse}
            if op=='setup/capabilities':return {'enabled':True,'methods':['smart','ap']}  # Even a capable server must not enable Android provisioning.
            if op=='saved-tittles':
                if m=='POST':self.rows=[DEVICE]
                return {'tittles':self.rows}
            if op=='studio/settings':return {'url':b.get('url','https://model.example/v1'),'model':b.get('model','fixture-model'),'hasKey':False,'editable':True}
            if op=='studio/model/list':return {'models':['test-a','test-b']}
            if op=='studio/model/test':return {'ok':True}
            raise AssertionError(op)
        if local:
            old={'names':{'10.77.0.11':'Old alias'},'preferred':'10.77.0.11'} if legacy else {'names':{},'preferred':''}
            p.expose_function('nativeFixture',lambda op,b:fixture(op,'POST',json.loads(b)))
            p.add_init_script("window.AndroidStudio={openApSetup:()=>window.apOpened=(window.apOpened||0)+1,legacy:()=>JSON.stringify("+json.dumps(old)+"),serverBase:()=>'',connect:s=>window.chosen=s,leaveSettings:()=>{},forget:()=>{},modeCatalog:()=>JSON.stringify("+json.dumps(CLOCK+MUSIC)+"),request:async(id,op,b)=>{if(sessionStorage.headerFixture){(window.headerCalls ||= []).push({id,op,body:JSON.parse(b)});return;}window.androidReply(id,await window.nativeFixture(op,b));}};")
        if lan:
            p.expose_function('lanFixture',lambda m,op,b:fixture(op,m,json.loads(b or '{}')))
            p.add_init_script("window.LumatessLanServer={authority:()=>'lights.home.arpa',request:async(id,m,op,b)=>window.lumatessLanReply(id,200,await window.lanFixture(m,op,b))};")
        def serve(route):
            req=route.request
            if not req.url.startswith(base):self.errors.append('External: '+req.url);return route.abort()
            name=req.url[len(base):].split('?')[0]
            if loopback and name in {'api/studio/modes','api/studio/modes/start','api/probe','api/saved-tittles','api/light','api/off','api/studio/device/play'}:return route.continue_()
            if lan and name.startswith('api/'):
                self.errors.append('Unpinned fetch: '+name);return route.abort()
            if name.startswith('api/') and not local:return route.fulfill(json=fixture(name[4:],req.method,req.post_data_json or {}))
            key='assets/'+self.mapping.get(name,'studio/'+name)
            if key not in self.apk.namelist():self.errors.append('Missing APK member: '+key);return route.abort()
            route.fulfill(body=self.apk.read(key),content_type='text/javascript' if name.endswith('.js') else mimetypes.guess_type(name)[0] or 'application/octet-stream')
        p.route('**/*',serve);p.goto(base+'studio.html');p.set_default_timeout(5000);expect(p.locator('#control-face button')).to_have_count(7);return p
    def capture(self,label):
        directory=os.getenv('STUDIO_TEST_CAPTURES')
        if directory:
            out=Path(directory);out.mkdir(parents=True,exist_ok=True);self.page.screenshot(path=out/(label+'.png'))
    def bodies(self,op):return [b for k,m,b in self.calls if k==op]
    def select(self):
        p=self.page;p.locator('nav #tab-settings').click();p.get_by_label('IP ADDRESS',exact=True).fill(IP);p.get_by_role('button',name='Probe and select').click();expect(p.get_by_role('combobox',name='Device',exact=True)).to_have_value(IP);p.locator('nav #tab-lamp').click()
    def test_reserved_header_and_failed_probe(self):
        from picker_qa import exercise_header
        p=self.start(True)
        for width in (320,390):
            p.set_viewport_size({'width':width,'height':844})
            exercise_header(p, android=True, capture=os.getenv('STUDIO_TEST_CAPTURES'))
        self.assertFalse(self.calls)

    def test_platform_footer_help(self):
        from picker_qa import check_platform_help
        for local,lan in ((True,False),(False,False),(False,True)):
            with self.subTest(standalone=local,pinned_lan=lan):
                page=self.start(local,lan=lan)
                before=list(self.calls);stored=page.evaluate('JSON.stringify(localStorage)')
                check_platform_help(page,'Android help')
                self.assertEqual(self.calls,before);self.assertEqual(page.evaluate('JSON.stringify(localStorage)'),stored)

    def check_setup_help(self,local,lan=False):
        p=self.start(local,lan=lan)
        launch=p.get_by_role('button',name='Set up a new Tittle',exact=True)
        expect(launch).to_be_hidden()
        p.get_by_role('tab',name='Settings',exact=True).click()
        expect(launch).to_be_visible(timeout=1200)
        expect(launch).to_have_attribute('aria-haspopup','dialog')
        expect(p.get_by_role('button',name='Probe and select')).to_be_visible()
        expect(p.get_by_role('button',name='Discover',exact=True)).to_be_visible()
        status=p.locator('header [role=status]').inner_text()
        self.assertFalse([op for op,_,_ in self.calls if op.startswith('setup/')])
        before=list(self.calls); stored=p.evaluate('JSON.stringify(localStorage)')
        for dismiss in ('Close','Escape'):
            launch.click()
            guide=p.get_by_role('dialog',name='Set up a new Tittle',exact=True)
            expect(guide).to_be_visible(); expect(guide.get_by_role('heading',name='Set up a new Tittle')).to_be_focused()
            for text in ('standalone','Discover'):
                expect(guide).to_contain_text(text)
            expect(guide.locator('input,textarea,select,form,a')).to_have_count(0)
            ap=guide.get_by_role('button',name='Open Android AP setup')
            if local: expect(ap).to_be_visible()
            else: expect(ap).to_be_hidden()
            expect(guide).not_to_contain_text('Smart setup')
            if dismiss=='Close':guide.get_by_role('button',name='Close',exact=True).click()
            else:p.keyboard.press('Escape')
            expect(guide).to_be_hidden();expect(launch).to_be_focused()
        if local:
            launch.click();guide.get_by_role('button',name='Open Android AP setup').click();self.assertEqual(p.evaluate('window.apOpened'),1)
            for method in ('ap','smart'):
                status_code=p.evaluate("m=>fetch('api/setup/start',{method:'POST',body:JSON.stringify({method:m})}).then(r=>r.status)",method);self.assertEqual(status_code,409)
        self.assertEqual(self.calls,before);self.assertEqual(p.evaluate('JSON.stringify(localStorage)'),stored)
        expect(p.locator('header [role=status]')).to_have_text(status);expect(p.locator('#device-power')).to_be_disabled()

    def test_setup_help_standalone(self):self.check_setup_help(True)
    def test_setup_help_https(self):self.check_setup_help(False)
    def test_setup_help_pinned_http(self):self.check_setup_help(False,lan=True)

    def test_settings_has_no_private_server_field(self):
        p=self.start(True);p.locator('nav #tab-settings').click()
        expect(p.locator('#server-url,#connect-server')).to_have_count(0,timeout=1000)
        expect(p.get_by_role('heading',name='Private Lumatess server')).to_have_count(0)

    def test_offline_modes_and_upgrade(self):
        p=self.start(True,legacy=True);self.assertEqual(p.get_by_role('navigation',name='Main').get_by_role('tab').all_text_contents(),['Lamp','Clock','Music','Animation','Weather','Settings']);expect(p.get_by_role('combobox',name='Device',exact=True).locator('option:checked')).to_have_text('Old alias · 10.77.0.11');expect(p.locator('#power-status')).to_contain_text('Could not connect');expect(p.locator('#device-power')).to_be_disabled()
        p.locator('#tab-clock').click();expect(p.locator('#control-face button:disabled')).to_have_count(7);p.locator('#tab-music').click();expect(p.locator('#control-effect button:disabled')).to_have_count(12);self.capture('standalone-music');self.assertEqual(self.calls,[('probe','POST',{'ip':'10.77.0.11','timeoutMs':3000})])
        p.locator('nav #tab-settings').click();p.get_by_role('button',name='Discover',exact=True).click();expect(p.locator('.saved-device-meta').filter(has_text=MAC)).to_have_count(1);expect(p.locator('#device-power')).to_be_disabled()
        expect(p.locator('.saved-device-meta').filter(has_text=MAC)).to_contain_text('Firmware v.2.5')  # Visible before selecting.
        row=p.locator('.saved-device-row').filter(has_text=MAC);row.locator('input').fill('Custom');row.locator('.saved-device-confirm').click();expect(row.locator('.saved-device-confirm')).to_be_hidden();p.reload();expect(row.locator('input')).to_have_value('Custom');expect(p.locator('#power-status')).to_contain_text('Could not connect');self.assertEqual(self.bodies('probe'),[{'ip':'10.77.0.11','timeoutMs':3000}]*2);self.assertEqual(len(self.bodies('scan')),1)
        p.on('dialog',lambda d:d.accept());row.locator('.saved-device-remove').click();expect(p.locator('.saved-device-row')).to_have_count(1)
    def test_standalone_upload_is_not_playback(self):
        p=self.start(True);self.proof='selected-generation';self.select();self.upload=True
        for kind,picker,preset in [('clock','face','digital'),('music','effect','glow')]:
            p.locator('#tab-'+kind).click();tile=p.locator(f'#control-{picker} button[value="{preset}"]')
            tile.click();expect(p.locator('header [role=status]')).to_contain_text(kind.title()+' data acknowledged')
            p.locator('#device-resume').click();expect(p.locator('#power-status')).to_contain_text('Choose a mode')
            self.failure=kind+'_final_ack_missing';tile.click()
            expect(p.locator('header [role=status]')).to_contain_text('final acknowledgement not received')
            self.failure=None
        self.assertEqual([b['preset'] for b in self.bodies('studio/modes/start')],['digital','digital','glow','glow'])

    def test_standalone_cached_controls(self):
        p=self.start(True);self.select();p.locator('#tab-clock').click();expect(p.locator('#control-face button:disabled')).to_have_count(7)
        self.proof='fixture-current-selection';self.select()
        for tab,picker,slugs in [('clock','face',CLOCK),('music','effect',MUSIC)]:
            p.locator('#tab-'+tab).click();buttons=p.locator('#control-'+picker+' button:enabled');expect(buttons).to_have_count(len(slugs))
            for slug in slugs:
                p.locator('#control-'+picker+' button[value="'+slug+'"]').click();expect(p.locator('header [role=status]')).to_contain_text('acknowledged');b=self.bodies('studio/modes/start')[-1];self.assertEqual((b['selection'],b['ip'],b['preset']),(self.proof,IP,slug))
                if tab=='music':self.assertEqual((b['intensity'],b['sensitivity']),(255,50))
                else:self.assertEqual(set(b['local']),{'year','month','day','hour','minute','second'});self.assertEqual(b['brightness'],255)
            self.capture('standalone-verified-'+tab)
        self.assertEqual(len(self.bodies('studio/modes/start')),19)
        self.failure='data_required';p.locator('#control-effect button[value=glow]').click();expect(p.locator('header [role=status]')).to_contain_text('No upload or retry');expect(p.locator('#control-effect button[value=glow]')).to_be_disabled()
        self.failure='status_unverified';p.locator('#control-effect button[value=box]').click();expect(p.locator('#control-effect button:disabled')).to_have_count(12);self.assertEqual(len(self.bodies('studio/modes/start')),21);self.assertFalse(self.bodies('studio/device/play'))
    def test_saved_inventory_discovery_and_optional_probe_mac(self):
        p=self.start(True); self.select()
        p.locator('nav #tab-settings').click()
        meta=p.locator('.saved-device-meta');expect(meta).to_contain_text('Use Discover')
        p.get_by_role('button',name='Discover',exact=True).click()
        expect(meta).to_contain_text(MAC)
        p.get_by_role('button',name='Probe and select').click()  # Status only; no neighbor.
        expect(p.locator('#power-status')).to_contain_text('connected')
        expect(meta).to_contain_text(MAC)
        self.assertEqual(p.evaluate("JSON.parse(localStorage.tittleSavedDevices)[0].macAddress"),MAC)
        self.assertFalse(p.evaluate("JSON.parse(localStorage.getItem('lumatess.studio.current-device.v1')).macAddress"))
        fresh='02:00:00:00:00:a3';self.probed['macAddress']=fresh
        p.get_by_role('button',name='Probe and select').click();expect(meta).to_contain_text(fresh)
        self.assertEqual(p.evaluate("JSON.parse(localStorage.tittleSavedDevices)[0].macAddress"),fresh)
        self.assertEqual({op for op,_,_ in self.calls},{'probe','scan','interfaces'})

    def test_saved_mac_does_not_gate_standalone_modes(self):
        p=self.start(True);self.proof='native-generation'
        p.locator('nav #tab-settings').click();p.get_by_role('button',name='Discover',exact=True).click()
        expect(p.locator('.saved-device-meta').filter(has_text=MAC)).to_have_count(1)
        for fresh,tab,picker,preset in [(None,'clock','face','digital'),('02:00:00:00:00:42','music','effect','glow')]:
            if fresh:self.probed['macAddress']=fresh
            p.get_by_role('combobox',name='Device',exact=True).select_option(IP)
            expect(p.locator('#device-power')).to_be_enabled()
            p.locator('nav #tab-lamp').click();p.locator('#tab-'+tab).click()
            p.locator(f'#control-{picker} button[value="{preset}"]').click();expect(p.locator('header [role=status]')).to_contain_text('acknowledged')
            self.assertEqual(self.bodies('studio/modes/start')[-1]['ip'],IP)
            self.assertNotIn('expectedMac',self.bodies('probe')[-1]);p.reload()
        self.assertFalse(self.bodies('studio/device/play'))
    def test_offline_light_gallery_play(self):
        p=self.start(True);self.select();power=p.locator('#device-power');power.click();expect(p.locator('#selection-mode')).to_have_text('Acknowledged: Off')
        self.assertEqual(self.bodies('light'),[]);self.assertEqual(self.bodies('off'),[{'ip':IP,'selection':'fixture-control-generation'}])
        p.locator('#lamp-wheel').press('ArrowRight');expect(p.locator('header [role=status]')).to_contain_text('acknowledged')
        expect(p.locator('#lamp-wheel')).to_have_attribute('aria-valuetext',re.compile('#FF7F00$'));p.locator('#lamp-favorite-toggle').click()
        power.click();expect(p.locator('#selection-mode')).to_have_text('Acknowledged: Off');p.locator('#device-resume').click();expect(p.locator('#selection-mode')).to_have_text('Acknowledged: Lamp')
        self.assertEqual(self.bodies('light'),[{'ip':IP,'red':255,'green':127,'blue':0,'intensity':255,'selection':'fixture-control-generation'}]*2);self.capture('standalone-lamp')
        self.refuse=True;p.locator('#lamp-wheel').press('ArrowRight');expect(p.locator('header [role=status]')).to_have_text('Lamp: send status unknown.');self.refuse=False
        p.locator('#tab-animation').click();cards=p.locator('#factory-tools .factory-card');expect(cards).to_have_count(138)
        rows=json.loads(self.apk.read('assets/studio/factory-pack/manifest.json'))['animations']
        ordered=check_factory(p,rows);self.assertFalse(self.bodies('studio/device/play'))
        row=next(r for r in ordered if r['id']==5305);card=p.get_by_role('button',name=row['name'],exact=True)
        card.click();selected(p,card);motion(card,'factory-pack/'+row['motion']+'?v='+row['motionSha256']);self.capture('standalone-factory-selected')
        expect(p.locator('#device-power')).to_have_accessible_name('Turn device off');expect(p.locator('#panel-animation .studio-play-status')).to_have_count(0)
        self.assertEqual(self.bodies('studio/device/play'),[{'ip':IP,'id':row['id'],'brightness':255,'selection':'fixture-control-generation'}])
        p.locator('select#library-collection').select_option('originals');new=p.locator('#originals-library .factory-card');expect(new).to_have_count(7)
        card=p.get_by_role('button',name='Magnetic Sand',exact=True);card.click();selected(p,card)
        expect(p.locator('header [role=status]')).to_contain_text('New: cached selection acknowledged')
        self.assertEqual(self.bodies('studio/device/play'),[
            {'ip':IP,'id':row['id'],'brightness':255,'selection':'fixture-control-generation'},
            {'ip':IP,'originalSlug':'magnetic-sand','brightness':255,'selection':'fixture-control-generation'}])
    def test_confirmed_private_http_bridge(self):
        p=self.start(False,lan=True);expect(p.locator('#android-server-status')).to_have_text('Connected to lights.home.arpa');self.select();p.locator('#device-power').click();expect(p.locator('#selection-mode')).to_have_text('Acknowledged: Off');expect(p.locator('header [role=status]')).to_have_text('');p.locator('nav #tab-settings').click();expect(p.get_by_role('button',name='Open model settings')).to_have_count(0);expect(p.get_by_text('For model settings, connect to this server over HTTPS.')).to_be_visible();self.assertTrue(self.bodies('probe'));self.assertEqual(len(self.bodies('off')),1)
    def test_server_all_modes_and_model(self):
        p=self.start(False);self.select()
        for tab,picker,slugs in [('clock','face',CLOCK),('music','effect',MUSIC)]:
            p.locator('#tab-'+tab).click();self.assertEqual(p.locator('#control-'+picker+' button').evaluate_all('bs=>bs.map(b=>b.value)'),slugs)
            for slug in slugs:
                p.locator('#control-'+picker+' button[value="'+slug+'"]').click();expect(p.locator('header [role=status]')).to_contain_text('acknowledged');b=self.bodies('studio/modes/start')[-1];self.assertEqual(b['preset'],slug);self.assertEqual(b['ip'],IP)
                if tab=='music':self.assertEqual(b['intensity'],255);self.assertEqual(b['sensitivity'],50)
                else:self.assertEqual(set(b['local']),{'year','month','day','hour','minute','second'});self.assertEqual(b['brightness'],255)
        self.capture('server-music');self.assertEqual(len(self.bodies('studio/modes/start')),19);self.refuse=True;p.locator('#control-effect button').first.click();expect(p.locator('header [role=status]')).to_contain_text('Not confirmed')
        p.locator('#tab-animation').click();p.locator('select#library-collection').select_option('originals');self.assertFalse(self.bodies('studio/device/play'))
        card=p.get_by_role('button',name='Magnetic Sand',exact=True);card.click();selected(p,card)
        expect(p.locator('#device-power')).to_have_accessible_name('Turn device off');expect(p.locator('#panel-animation .studio-play-status')).to_have_count(0)
        self.assertEqual(self.bodies('studio/device/play'),[{'ip':IP,'brightness':255,'originalSlug':'magnetic-sand'}])
        p.locator('nav #tab-settings').click();p.get_by_role('button',name='Open model settings').click();expect(p.locator('#provider-url')).to_have_value('https://model.example/v1');p.locator('#provider-load').click();p.locator('#provider-models').select_option('test-b');p.locator('#provider-test').click();expect(p.locator('#provider-test-status')).to_contain_text('Connection succeeded');p.get_by_role('button',name='Save settings').click();expect(p.locator('#settings-status')).to_contain_text('Settings saved');self.capture('server-model-settings');self.assertEqual(self.bodies('studio/settings')[-1],{'url':'https://model.example/v1','model':'test-b'});p.on('dialog',lambda d:d.accept());p.locator('#provider-reset').click();expect(p.locator('#settings-status')).to_contain_text('defaults restored')
    def test_real_loopback_studio_with_fixture_transports(self):
        tmp=tempfile.TemporaryDirectory();self.addCleanup(tmp.cleanup)
        proc=subprocess.Popen(['node',str(ANDROID/'tests/studio-peer.mjs'),tmp.name],stdout=subprocess.PIPE,text=True)
        self.addCleanup(proc.stdout.close);self.addCleanup(proc.wait);self.addCleanup(proc.kill)
        port=int(proc.stdout.readline().strip());p=self.start(False,f'http://127.0.0.1:{port}/');self.select()
        p.locator('#device-power').click();expect(p.locator('#selection-mode')).to_have_text('Acknowledged: Off');expect(p.locator('header [role=status]')).to_have_text('');p.locator('#tab-clock').click();p.locator('#control-face button[value=digital]').click();expect(p.locator('header [role=status]')).to_contain_text('acknowledged');p.locator('#tab-music').click();p.locator('#control-effect button[value=sparks]').click();expect(p.locator('header [role=status]')).to_contain_text('acknowledged')
        p.locator('#tab-animation').click();card=p.get_by_role('button',name='Matrix Reloaded',exact=True)
        with p.expect_response(lambda r:r.url.endswith('/api/studio/device/play') and r.request.method=='POST') as pending:card.click()
        reply=pending.value;self.assertEqual(reply.request.post_data_json,{'ip':IP,'brightness':255,'id':5305});self.assertTrue(reply.ok and reply.json()['ok'])
        selected(p,card);expect(p.locator('#device-power')).to_have_accessible_name('Turn device off');expect(p.locator('#panel-animation .studio-play-status')).to_have_count(0)
        p.locator('nav #tab-settings').click();expect(p.locator('.saved-device-meta')).to_contain_text(MAC);self.capture('server-saved-device');self.assertEqual(p.evaluate("async()=>(await(await fetch('api/saved-tittles')).json()).tittles[0].ipAddress"),IP);p.reload();expect(p.locator('#active-device')).to_have_value(IP);expect(p.locator('#device-power')).to_be_enabled();expect(p.locator('.saved-device-meta')).to_contain_text(MAC)
if __name__=='__main__' :unittest.main()
