"""Offline diagnostics renderer. No native operation, network, setup or sender."""
import json, os, unittest
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

PUBLIC=Path(__file__).resolve().parents[1]/'app/public'
NATIVE={'Device':'Google Pixel 9','OS':'Android 16 (API 36)','Session':'A12ED350 · WebView recreated',
        'Runtime':'WebView 139.0','Security':'2026-01-01','Network':'Wi-Fi · 2412 MHz',
        'changes':[{'time':'09:01:03.200','value':'No network'},
                   {'time':'09:01:04.500','value':'Wi-Fi · 5180 MHz'}]}
SERVER={'OS':'Alpine Linux','OS build':'6.6','Architecture':'x64','Deployment':'Docker','Runtime':'Node 22'}

class Environment(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        pw=sync_playwright().start();cls.addClassCleanup(pw.stop)
        cls.browser=pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE') or os.getenv('EDGE_PATH'))
        cls.addClassCleanup(cls.browser.close)

    def mount(self,edition,origin='https://offline.lumatess.invalid',standalone=True,version='1.0.0-beta.4.rc.23'):
        ctx=self.browser.new_context(offline=True,service_workers='block',viewport={'width':390,'height':844})
        self.addCleanup(ctx.close);p=ctx.new_page();p.set_default_timeout(2600)
        failed=[];self.addCleanup(self.assertEqual,failed,[])
        p.on('pageerror',lambda e:failed.append(str(e)))
        def serve(route):
            path=urlsplit(route.request.url).path
            if route.request.method!='GET' or not route.request.url.startswith(origin+'/'):
                failed.append('unexpected request');route.abort();return
            if path=='/':
                route.fulfill(content_type='text/html',body=f'<html data-hosted-log-origin="http://primary.test" data-help-edition="{edition}" data-android-standalone="{str(standalone).lower()}" data-android-build="92"><meta charset="utf-8"><div id="device"></div><span class="app-version">v{version}</span></html>')
            elif path in ['/local-logs.js','/mode-log-fields.js','/setup-wizard.js','/studio-completion.js','/hosted-logs.js']:
                route.fulfill(path=PUBLIC/path[1:],content_type='text/javascript')
            elif path=='/api/setup/capabilities':route.fulfill(json={'enabled':True,'networkLog':True})
            elif path in ['/api/setup/network-log','/api/logs/startup']:
                env=SERVER if edition=='web' else dict(Device='Mac14,2',OS='macOS 15',Runtime='Electron 40 · Chromium 144 · Node 24')
                row=dict(operation='Startup',time='2026-12-21T12:00:00.000Z',os='test',arch='arm64',node='22',platform=edition,version=version,build=92,environment=env)
                route.fulfill(json=dict(startup=[row],events=[],app='Lumatess',version=row['version'],build=92,capacity=10000,replyDiagnostics=False))
            else:failed.append(path);route.abort()
        ctx.route('**/*',serve);p.goto(origin+'/');return p

    def open_local(self,p):
        p.evaluate("async()=>{const m=await import('./local-logs.js');window.logger=m.installLocalLogs(document)}")
        p.get_by_role('button',name='Logs').click()
        return p.get_by_role('textbox')

    def test_patch_label_in_standalone_startup(self):
        p=self.mount('android')
        p.locator('.app-version').evaluate("el=>el.textContent='v1.0.0-beta.5.1'")
        text=self.open_local(p).input_value()
        self.assertIn('Lumatess Android standalone v1.0.0-beta.5.1 (build 92)',text.splitlines()[0])

    def test_android_snapshot_replace_and_attempt_boundaries(self):
        p=self.mount('android');field=self.open_local(p)
        self.assertIn(' | Device | Unavailable',field.input_value())
        native='\n'.join(f'{1797880000000+i} {code}' for i,code in enumerate([
            'AP ENTRY_OPEN','AP REPORT_RECEIVED','AP LAMP_NATIVE_ACK','AP LAMP_ACKNOWLEDGED',
            'AP ENTRY_OPEN','AP HOME_NO_REPORT','SMART ENTRY_OPEN','SMART ENTRY_CANCELLED']))
        p.evaluate("""([info,setup])=>{
            window.lumatessDiagnostics=info;window.lumatessSetupLog=setup;
            for(let i=0;i<2;i++)for(const n of ['lumatess-setup-log','lumatess-diagnostics'])dispatchEvent(new Event(n));
        }""",[NATIVE,native]);text=field.input_value()
        self.assertRegex(text.splitlines()[0],r'^\d\d:\d\d:\d\d\.\d{3} \| Startup \| Lumatess Android standalone v1\.0\.0-beta\.4\.rc\.23 \(build 92\)$')
        self.assertIn(' | Device | Google Pixel 9',text.splitlines()[1]);self.assertIn(' | OS | Android 16 (API 36)',text.splitlines()[2]);self.assertIn('A12ED350',text)
        for value in ['AP attempt 1 started','AP attempt 1 completed','AP attempt 2 started','Smart attempt 1 started',
                      '09:01:03.200 | Network change | No network','09:01:04.500 | Network change | Wi-Fi · 5180 MHz']:
            self.assertEqual(text.count(value),1,value)
        self.assertEqual(text.count(' | Setup | AP | ENTRY_OPEN'),2)
        self.assertNotIn('AP attempt 2 completed',text)
        self.assertNotIn('Smart attempt 1 completed',text)
        p.evaluate("window.lumatessDiagnostics={Device:'bad|injected',OS:'name\\nFORGED',Token:'PRIVATE'};dispatchEvent(new Event('lumatess-diagnostics'))")
        self.assertNotRegex(field.input_value(),r'FORGED|injected|PRIVATE|Google Pixel 9')

    def test_untrusted_origin_cannot_supply_handset_context(self):
        p=self.mount('android','https://example.invalid')
        p.evaluate('data=>{window.lumatessDiagnostics=data}',NATIVE)
        self.assertNotIn('Google Pixel',self.open_local(p).input_value())

    def test_desktop_consumes_structured_fields_and_remembers_page_start(self):
        p=self.mount('darwin');p.evaluate("async()=>{await import('/setup-wizard.js')}")
        p.get_by_role('button',name='Logs').click();p.wait_for_function("document.querySelector('textarea').value.includes('Startup')")
        log=p.get_by_role('textbox');first=log.input_value()
        self.assertIn(' | darwin test arm64 | Node 22',first.splitlines()[0])
        self.assertGreaterEqual(len(first.splitlines()),4)
        self.assertIn(' | Device | Mac14,2',first.splitlines()[1]);self.assertIn(' | OS | macOS 15',first.splitlines()[2]);self.assertIn(' | Platform | macOS',first)
        self.assertIn('Chromium 144',first);self.assertIn('390 × 844',first)
        p.get_by_role('button',name='Close').click();p.get_by_role('button',name='Logs').click()
        p.wait_for_function("document.querySelector('textarea').value.includes('Startup')")
        self.assertEqual(log.input_value(),first)

    def test_web_uses_existing_interface_response_not_native_context(self):
        p=self.mount('web',standalone=False);log=self.open_local(p)
        p.evaluate('(data)=>logger.startupInterfaces([],data)',SERVER)
        text=log.input_value();self.assertIn('Server OS | Alpine Linux',text);self.assertIn('Deployment | Docker',text)
        self.assertIn('Server runtime | Node 22',text);self.assertIn(' | Browser | ',text)
        self.assertNotIn('Mozilla',text)
        p.evaluate("dispatchEvent(new Event('offline'));dispatchEvent(new Event('online'));dispatchEvent(new Event('pageshow'))")
        text=log.input_value();self.assertIn('Network change | Browser offline hint',text)
        self.assertIn('Network change | Browser online hint',text)

    def test_configured_primary_distinguishes_browser_and_server(self):
        for version in ('1.0.0-beta.5', '1.0.0-beta.5.1', '1.0.0'):
            with self.subTest(version=version):
                p=self.mount('web','http://primary.test',False,version)
                p.evaluate("async()=>{await (await import('/hosted-logs.js')).installHostedLogs(document)}")
                p.get_by_role('button',name='Logs').click();text=p.get_by_role('textbox').input_value()
                self.assertIn('Server OS | Alpine Linux',text);self.assertIn('Deployment | Docker',text)
                self.assertIn(' | Browser | ',text);self.assertIn(' | Session | ',text)
                self.assertIn('v'+version,text)
                self.assertIn('Copy log',p.locator('body').inner_text())

if __name__=='__main__':unittest.main()
