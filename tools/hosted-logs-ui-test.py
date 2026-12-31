"""Local-only browser fixture. Every document, API and asset request is intercepted."""
import os
import json
import re
import unittest
from pathlib import Path
from log_dialog_checks import check_log_dismissal
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

PUBLIC = Path(__file__).resolve().parents[1] / 'app/public'
PRIMARY = 'http://primary.test'
TAILSCALE = 'https://alt.example.test:9443'
STAMP = '2025-01-02T22:03:04.005Z'
START = dict(app='Lumatess', build=47, version='fixture', capacity=10000, startup=[
    dict(time=STAMP, operation='Startup', platform='linux', os='6', arch='x64', node='22', version='fixture', build=47),
    dict(time=STAMP, operation='Interface', interface='startup-only', family='IPv4', address='192.0.2.8', internal=False)])

class HostedLogs(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw = sync_playwright().start()
        exe = Path(os.environ['PROGRAMFILES(X86)']) / 'Microsoft/Edge/Application/msedge.exe'
        cls.browser = cls.pw.chromium.launch(executable_path=str(exe), args=['--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable,msAutomaticHttps,msHttpsUpgrades','--no-proxy-server','--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND'])

    @classmethod
    def tearDownClass(cls):
        cls.browser.close(); cls.pw.stop()

    def setUp(self):
        self.ctx = self.browser.new_context(has_touch=True, service_workers='block', timezone_id='America/Los_Angeles')
        self.addCleanup(self.ctx.close)
        self.calls, self.errors = [], []
        self.discarded, self.saved = 0, []
        self.start = START
        self.events = []
        self.ctx.route('**/*', self.route)
        self.p = self.ctx.new_page()
        self.p.on('pageerror', lambda e: self.errors.append(str(e)))
        self.p.set_default_timeout(2500)

    def route(self, route):
        req = route.request; path = urlsplit(req.url).path.removeprefix('/lumatess/').lstrip('/')
        self.calls.append((req.method, path, req.headers.get('x-lumatess-log'), req.post_data))
        if path.startswith('api/'):
            if path=='api/logs/startup':
                return route.fulfill(json=self.start or {},status=200 if self.start else 404)
            data = {'ok':True,'tittles':self.saved,'devices':[],'interfaces':[
                {'kind':'Ethernet','interface':'Display A','address':'192.168.1.4'},
                {'kind':'Wi-Fi','interface':'Display B','address':'192.168.2.5'}]}
            if req.method=='POST': data['networkLog']={'events':self.events,'discarded':self.discarded}
            return route.fulfill(json=data)
        f = PUBLIC / (path or 'studio.html')
        if path in ('','studio.html'):
            shell = f.read_text(encoding='utf8').replace('<html ', f'<html data-hosted-log-origin="{PRIMARY}" ', 1)
            return route.fulfill(body=shell,content_type='text/html')
        if f.is_file() and f.parent==PUBLIC: return route.fulfill(path=f,content_type={'.html':'text/html','.css':'text/css'}.get(f.suffix,'text/javascript'))
        route.fulfill(body='',content_type='text/css' if path.endswith('.css') else 'text/plain')

    def visit(self, origin=PRIMARY):
        self.p.goto(origin+'/lumatess/#settings'); self.p.get_by_label('Network interface').wait_for()
        expect(self.p.get_by_label('Network interface')).to_be_enabled()
        self.assertEqual(self.errors,[])

    def logs(self):
        self.p.get_by_role('button',name='Logs',exact=True).click(); return self.p.get_by_label('Log entries')

    def test_dismiss_logs(self):
        self.visit()
        before = list(self.calls)
        check_log_dismissal(self.p)
        self.assertEqual(self.calls, before)

    def test_open_copy_preference(self):
        self.visit(); before=list(self.calls); field=self.logs()
        self.assertIn('14:03:04.005 | Interface | startup-only | IPv4 192.0.2.8',field.input_value())
        self.assertEqual(self.p.evaluate('location.origin'),PRIMARY)
        self.assertFalse(self.p.evaluate('isSecureContext'))
        self.assertEqual(self.p.get_by_role('dialog',name='Logs').locator('p').count(),0)
        before_storage=self.p.evaluate('JSON.stringify(sessionStorage)'); expect(self.p.get_by_role('checkbox')).to_have_count(0)
        self.p.get_by_role('button',name='Copy log').click(); expect(self.p.get_by_role('button',name='Copied')).to_be_visible()
        self.assertEqual(self.p.evaluate('JSON.stringify(sessionStorage)'),before_storage)
        self.assertEqual(self.calls,before); self.p.reload(); self.logs(); expect(self.p.get_by_role('checkbox')).to_have_count(0)

    def post(self, route):
        return self.p.evaluate("async path=>(await (await fetch(path,{method:'POST',body:'private-body',headers:{'X-Original':'kept'}})).json()).ok",route)

    def test_public_logs_exclude_raw_replies(self):
        for origin in (PRIMARY,TAILSCALE):
            with self.subTest(origin=origin):
                self.visit(origin)
                field=self.logs();expect(self.p.get_by_role('checkbox')).to_have_count(0)
                for op in ('probe','light','off','studio/modes/start','studio/device/play','studio/weather/start'):
                    with self.p.expect_request('**/api/'+op) as req:
                        self.post('api/'+op)
                    self.assertNotIn('x-lumatess-receive-bytes',req.value.headers)
                    self.assertNotIn('x-lumatess-probe-reply',req.value.headers)
                self.assertNotIn('Reply:',field.input_value())

    def test_decoded_music_without_hex(self):
        self.visit();self.events=[dict(time=STAMP,direction='local',operation='Probe',step='current mode',outcome='Current mode: Music',modeFields=dict(presetId=2251,presetVersion=5,brightness=32,micSensitivity=63,frameCount=0,frameInterval=0))];self.post('api/probe');field=self.logs()
        self.assertIn('Music | Sparks | ID: 2251 | v5',field.input_value())
        self.assertIn('Preset ID: 2251 | Preset version: 5 | Brightness: 32 | Mic sensitivity: 63 | Frame count: 0 | Frame interval (raw): 0',field.input_value());self.assertNotIn('Reply:',field.input_value())

    def test_only_applicable_numeric_mode_fields_are_rendered(self):
        self.visit()
        fields=dict(presetId=4294967296,presetVersion='private',micSensitivity=63,brightness=0,frameCount=-1,frameInterval=2.5)
        self.events=[dict(time=STAMP,direction='local',operation='Probe',step='current mode',outcome=o,modeFields=fields)
                     for o in ('Current mode: Clock','Current mode: Lamp (off)','Cube replied; current mode not reported')]
        self.post('api/probe');text=self.logs().input_value();self.assertEqual(text.count('Brightness: 0'),2)
        for word in ('Preset ID:', 'Preset version:', 'Frame count:', 'Frame interval', 'Mic sensitivity:', 'private'):
            self.assertNotIn(word,text)

    def test_control_observation(self):
        self.visit()
        routes=['scan','probe','light','off','studio/modes/start','studio/device/play','studio/weather/start','rename']
        for name in routes: self.assertTrue(self.post('api/'+name))
        for name in ('saved-tittles','light?secret=private','studio/settings'): self.post('api/'+name)
        calls=[(path,mode,body) for method,path,mode,body in self.calls if method=='POST']
        self.assertEqual(calls,[('api/'+n,'events','private-body') for n in routes]+[('api/'+n,None,'private-body') for n in ('saved-tittles','light','studio/settings')])
        self.events=[dict(time=STAMP,direction='local',operation='Probe',step='current mode',outcome='Validated short mode reply',replyHex='700500ffffffffff0d0a',password='private-event',peer='192.168.0.9')]
        field=self.logs(); self.post('api/probe');self.assertEqual(self.calls[-1][2],'events')
        expect(field).to_have_value(re.compile('Validated short mode reply'))
        for secret in ('private-event','private-body','secret=private'): self.assertNotIn(secret,field.input_value())
        captured=field.input_value(); self.assertNotIn('Reply:',captured)
        self.p.evaluate("document.addEventListener('copy', e=>{window.exported=document.activeElement.value;e.preventDefault()},{once:true})")
        self.p.get_by_role('button',name='Copy log').click(); self.assertEqual(self.p.evaluate('window.exported'),captured)
        self.post('api/probe'); self.assertEqual(self.calls[-1][2],'events')
        self.p.wait_for_function("document.querySelector('textarea[aria-label=\"Log entries\"]').value.split('Validated short mode reply').length===3")
        self.assertNotIn('Reply:',field.input_value())
        self.p.reload(); field=self.logs(); self.assertNotIn('Validated short mode reply',field.input_value())

    def test_capability_and_origin(self):
        self.start=None
        for origin in (PRIMARY,'http://secondary.test'):
            self.calls.clear(); self.visit(origin)
            before=list(self.calls); field=self.logs()
            self.assertIn('Startup | Lumatess Web',field.input_value())
            self.assertNotIn('startup-only',field.input_value())
            expect(self.p.get_by_label('Include diagnostic reply bytes')).to_have_count(0)
            self.assertEqual(self.calls,before)
            if origin!=PRIMARY:
                self.assertFalse(any(path in ('hosted-logs.js','api/logs/startup') for _,path,_,_ in self.calls))
            self.post('api/probe'); self.assertIsNone(self.calls[-1][2])

    def test_probe_diagnostics_never_become_selection_state(self):
        self.visit(TAILSCALE); ip='10.0.0.5'; sample='700500ffffffffff0d0a'
        self.p.route('**/api/probe',lambda r:r.fulfill(json={'ok':True,'probeReplyHex':sample,'device':{
            'source':'device-status','ipAddress':ip,'modeSelection':'ephemeral-proof','currentMode':'Music',
            'probeReplyHex':sample,'nested':{'responseHex':sample}}}))
        self.p.route('**/api/saved-tittles',lambda r:r.fulfill(json={'tittles':[{'ipAddress':ip}] if r.request.method=='POST' else []}))
        # Inspect the same public target snapshot consumed by controls/gallery, not just its rendering.
        target=self.p.evaluate("""async ip=>{const {mountDevice}=await import('./studio-device.js');
            const root=document.createElement('div'),device=mountDevice(root); await device.ready;
            root.querySelector('input').value=ip; root.querySelector('button').click();
            for(let i=0;i<100 && !device.getTarget();i++)await new Promise(r=>setTimeout(r,10));
            return device.getTarget();}""",ip)
        self.assertEqual(target['modeSelection'],'ephemeral-proof'); self.assertEqual(target['modeSnapshot'],'Music')
        self.assertNotIn(sample,json.dumps(target)); self.assertNotIn(sample,self.p.evaluate('JSON.stringify([localStorage,sessionStorage])'))

    def test_startup_discover_interfaces_on_lamp(self):
        rows=[dict(interface='Wi-Fi |\nWest',kind='Wi-Fi',address='192.168.2.5',netmask='private-mask',ssid='private-ssid'),
              dict(interface='public',kind='Ethernet',address='8.8.8.8'),
              dict(interface='bad',kind='Wi-Fi',address='10.300.0.1'),
              dict(interface='vpn',kind='Other',address='10.0.0.9'),
              *[dict(interface='A'+str(i),kind='Ethernet',address='10.0.1.'+str(i)) for i in range(1,42)]]
        reads=[]
        def interfaces(route):
            reads.append(route.request.method)
            route.fulfill(json={'interfaces':rows if len(reads)==1 else [dict(interface='Fresh',kind='Ethernet',address='10.1.0.2')]})
        self.p.route('**/api/interfaces',interfaces)
        self.p.goto(TAILSCALE+'/lumatess/'); self.p.wait_for_load_state('networkidle')
        self.assertEqual(reads,['GET']); self.assertFalse(any(m=='POST' for m,*_ in self.calls))
        expect(self.p.locator('#panel-lamp')).to_be_visible(); self.p.locator('#tab-settings').click()
        expect(self.p.get_by_label('Network interface')).to_contain_text('Fresh')
        text=self.logs().input_value(); lines=[s for s in text.splitlines() if ' | Server Discover interface | ' in s]
        self.assertEqual(len(lines),32); self.assertRegex(lines[0],r'^\d{2}:\d{2}:\d{2}\.\d{3} \| Server Discover interface \| Wi-Fi \| Wi-Fi West \| 192\.168\.2\.5$')
        for secret in ('private-','8.8.8.8','10.300','10.0.0.9','10.1.0.2','Fresh','A41'): self.assertNotIn(secret,text)
        self.assertIn('List limited',text); self.assertEqual(reads,['GET','GET'])

    def test_startup_failure_and_empty_are_pinned(self):
        for status, data, expected in [(503,{'error':'private-failure'},'Unavailable'), (200,{'interfaces':[]},'None available')]:
            with self.subTest(status=status):
                reads=[]
                def interfaces(route):
                    reads.append(1)
                    route.fulfill(status=status if len(reads)==1 else 200,json=data if len(reads)==1 else {'interfaces':[dict(kind='Wi-Fi',interface='Fresh',address='10.1.0.2')]})
                self.p.route('**/api/interfaces',interfaces)
                self.p.goto('about:blank'); self.p.goto(TAILSCALE+'/lumatess/#lamp'); self.p.wait_for_load_state('networkidle')
                self.p.locator('#tab-settings').click(); expect(self.p.get_by_label('Network interface')).to_be_enabled()
                text=self.logs().input_value(); self.assertIn('Server Discover interfaces | '+expected,text); self.assertNotIn('private-failure',text)
                self.p.get_by_role('button',name='Close',exact=True).click(); self.p.unroute('**/api/interfaces')

    def test_initial_settings_shares_pending_read_and_retries_picker(self):
        held=[]; self.p.route('**/api/interfaces',lambda route:held.append(route))
        self.p.goto(TAILSCALE+'/lumatess/#settings'); field=self.logs(); self.assertIn('Server Discover interfaces | Pending',field.input_value())
        self.assertEqual(len(held),1); held[0].fulfill(status=503,json={'error':'private-reason'})
        expect(field).to_have_value(re.compile(r'Server Discover interfaces \| Unavailable'))
        self.p.get_by_role('button',name='Close',exact=True).click(); self.p.locator('#tab-lamp').click()
        with self.p.expect_request('**/api/interfaces'): self.p.locator('#tab-settings').click()
        self.assertEqual(len(held),2); held[1].fulfill(json={'interfaces':[dict(kind='Wi-Fi',interface='Recovered',address='10.0.0.4')]})
        expect(self.p.get_by_label('Network interface')).to_be_enabled(); expect(self.p.get_by_label('Network interface')).to_contain_text('Recovered')
        self.assertIn('Server Discover interfaces | Unavailable',self.logs().input_value())

    def test_secondary_local_log(self):
        # Exact field-reported URL, including port, base path and fragment. All routes intercepted.
        self.visit(TAILSCALE); self.assertEqual(self.p.url, TAILSCALE+'/lumatess/#settings')
        self.p.clock.set_fixed_time('2025-07-02T22:03:04.005Z')
        initial=self.logs().input_value(); self.p.keyboard.press('Escape')
        self.assertIn('Startup | Lumatess Web '+self.p.locator('.app-version').text_content()+'\n',initial)
        self.assertIn('View | Settings',initial)
        self.events=[dict(replyHex='700500ffffffffff0d0a',password='private-password')]
        before_storage=self.p.evaluate('[JSON.stringify(localStorage),JSON.stringify(sessionStorage)]')
        self.post('api/probe')
        self.p.route('**/api/studio/weather/current?*',lambda route:route.fulfill(status=503,json={'error':'private-error','token':'private-token'}))
        self.p.evaluate("fetch('api/studio/weather/current?id=private-query')")
        self.p.get_by_role('tab',name='Weather',exact=True).click()
        expect(self.p.locator('#weather-desc')).to_have_text('Weather unavailable for this city.')
        self.p.get_by_role('tab',name='Settings',exact=True).click()
        self.p.wait_for_load_state('networkidle')  # Let normal Settings navigation settle first.
        before=list(self.calls); check_log_dismissal(self.p)
        field=self.logs(); displayed=field.input_value()
        self.assertIn('15:03:04.005 | HTTP result | Probe | 200',displayed)
        self.assertIn('15:03:04.005 | HTTP error | Weather observation | 503',displayed)
        self.assertEqual(displayed.count(' | Probe | '),1)
        self.assertIn('Weather preview | Observation unavailable',displayed)
        expect(self.p.get_by_label('Include diagnostic reply bytes')).to_have_count(0)
        for secret in ('700500','private-','startup-only','Reply:'):
            self.assertNotIn(secret,displayed)
        self.p.evaluate("document.addEventListener('copy',()=>{const f=document.activeElement;window.copied=f.value.slice(f.selectionStart,f.selectionEnd)},{once:true})")
        self.p.get_by_role('button',name='Copy log').click(); self.assertEqual(self.p.evaluate('window.copied'),displayed)
        expect(self.p.get_by_role('button',name='Copied')).to_be_visible()
        self.assertEqual(self.calls,before)
        self.assertFalse(any(h or path in ('hosted-logs.js','api/logs/startup','api/setup/network-log','api/setup/reply-diagnostics','api/setup/picker-log') for _,path,h,_ in self.calls))
        self.assertEqual(self.p.evaluate('[JSON.stringify(localStorage),JSON.stringify(sessionStorage)]'),before_storage)
        self.p.reload(); self.assertNotIn(' | Probe | ',self.logs().input_value())

    def test_desktop_and_primary_keep_a_single_privileged_viewer(self):
        for edition in ('windows','macos'):
            with self.subTest(edition=edition):
                self.p.route('**/lumatess/',lambda r:r.fulfill(content_type='text/html',body=(PUBLIC/'studio.html').read_text(encoding='utf-8').replace('data-help-edition="web"',f'data-help-edition="{edition}"')))
                self.p.route('**/api/setup/capabilities',lambda r:r.fulfill(json={'enabled':True,'networkLog':True}))
                self.p.route('**/api/setup/network-log',lambda r:r.fulfill(json={**START,'events':[],'replyDiagnostics':False}))
                self.visit('http://'+edition+'.test'); field=self.logs(); expect(field).to_have_value(re.compile('startup-only'))
                expect(self.p.get_by_label('Include diagnostic reply bytes')).to_have_count(0)
                self.assertEqual(self.p.locator('dialog.local-logs').count(),0)
                self.assertFalse(any(path in ('hosted-logs.js','api/logs/startup') for _,path,_,_ in self.calls))
                self.p.unroute('**/lumatess/'); self.p.unroute('**/api/setup/capabilities'); self.p.unroute('**/api/setup/network-log')
        self.visit(); field=self.logs(); self.assertIn('startup-only',field.input_value())
        self.assertEqual(self.p.locator('dialog.local-logs').count(),0)

    def test_copy_does_not_escalate_to_a_permission_request(self):
        self.visit(TAILSCALE); field=self.logs(); before=list(self.calls)
        self.p.evaluate("""() => { window.permissionCalls=[]; document.execCommand=()=>false;
          navigator.clipboard.writeText=async()=>{permissionCalls.push('clipboard')};
          navigator.permissions.query=async()=>{permissionCalls.push('query')}; }""")
        self.p.get_by_role('button',name='Copy log').click()
        self.assertEqual(self.p.evaluate('permissionCalls'),[])
        self.assertEqual(field.evaluate('f=>f.value.slice(f.selectionStart,f.selectionEnd)'),field.input_value())
        expect(self.p.get_by_role('button',name=re.compile('Copy unavailable'))).to_be_visible()
        self.assertEqual(self.calls,before)

    def test_local_history_is_tab_scoped_and_bounded(self):
        self.visit(TAILSCALE)
        self.p.route('**/api/light',lambda r:r.fulfill(status=int(r.request.post_data),body=''))
        self.p.evaluate("async()=>{for(let i=0;i<1030;i++)await fetch('api/light',{method:'POST',body:String(200+i%42)})}")
        lines=self.logs().input_value().splitlines()
        self.assertIn('Startup | Lumatess Web',lines[0])
        first = lines.index('Earlier events omitted: 520')
        self.assertIn('Server Discover interface | Ethernet | Display A | 192.168.1.4',lines[first-2])
        self.assertIn('Display B',lines[first-1])
        self.assertEqual([line.split(' | ')[1:] for line in lines[first+1:]],
                         [['HTTP result','Lamp',str(200+i%42),f'#{i+1:04d}'] for i in range(518,1030)])
        tab=self.ctx.new_page(); tab.goto(TAILSCALE+'/lumatess/#settings'); tab.get_by_role('button',name='Logs',exact=True).click()
        self.assertNotIn(' | Lamp | ',tab.get_by_label('Log entries').input_value())

    def test_display_change_confirm(self):
        self.visit(); before=len(self.calls); field=self.logs(); initial=field.input_value()
        self.assertIn('Displayed interface | Display A | 192.168.1.4',initial)
        self.assertIn('Displayed interface | Display B | 192.168.2.5',initial)
        self.assertIn('Preselected | Display A | 192.168.1.4',initial)
        self.assertNotIn('Displayed interface | startup-only',initial)
        self.p.get_by_role('button',name='Close',exact=True).click(); self.p.get_by_label('Network interface').select_option('192.168.2.5')
        self.assertEqual(len(self.calls),before)
        self.p.get_by_role('button',name='Discover',exact=True).click(); field=self.logs()
        for action in ('User selected','Selected for discovery'): self.assertIn(action+' | Display B | 192.168.2.5',field.input_value())
        calls=[r for r in self.calls[before:] if r[0]=='POST']; self.assertEqual(len(calls),1); self.assertEqual(calls[0][1:3],('api/scan','events'))
        self.assertEqual(json.loads(calls[0][3])['localIp'],'192.168.2.5')

    def test_ring_keeps_inventory(self):
        self.visit(); field=self.logs(); self.discarded=7
        self.events=[dict(time=STAMP,operation='Lamp',direction='send',protocol='TCP',step='command',outcome='write attempt',bytes=i) for i in range(10001)]
        self.post('api/light'); expect(field).to_have_value(re.compile('10000 B'))
        lines=field.input_value().splitlines(); self.assertEqual(len(lines),10001)  # 10000 retained rows + omission notice
        inventory = next(i for i,line in enumerate(lines) if 'startup-only' in line)
        # Environment rows are pinned ahead of the network inventory.
        self.assertEqual(lines[inventory+1],f'Earlier events omitted: {12+inventory}')
        self.assertIn(f' | {2+inventory} B | ',lines[inventory+2])
        self.assertIn(' | 10000 B | ',lines[-1])

    def test_restored_probe_is_observed_but_never_grants_control(self):
        self.saved=[dict(ipAddress='192.168.7.10',name='Fixture')]; self.visit()
        expect(self.p.get_by_role('button',name='Turn device off')).to_be_disabled()
        calls=[(m,p,h) for m,p,h,_ in self.calls if p.startswith('api/')]
        self.assertEqual([x for x in calls if x[0]=='POST'],[('POST','api/probe','events')]); self.assertLess(calls.index(('GET','api/logs/startup',None)),calls.index(('POST','api/probe','events')))

    def test_other_origin_never_receives_header(self):
        self.visit(); self.p.evaluate("async()=>{try {await fetch('http://foreign.test/lumatess/api/probe',{method:'POST'})} catch {}}")
        self.assertEqual(self.calls[-1][:3],('POST','api/probe',None))
        self.assertTrue(self.p.evaluate("async()=>(await (await fetch('api/probe')).json()).ok")); self.assertEqual(self.calls[-1][:3],('GET','api/probe',None))


if __name__=='__main__': unittest.main(verbosity=2)
