"""Render desktop Logs only: no setup launch bridge, Tittle or network."""
from pathlib import Path
import json
import os
import re
import subprocess
import unittest
from playwright.sync_api import sync_playwright, expect

ROOT=Path(__file__).resolve().parents[1]


class SetupDiagnosticViewer(unittest.TestCase):
    def test_copyable_setup_metadata(self):
        script="""
        import {createSetupNetworkLog} from './app/src/network-log.js';
        const log=createSetupNetworkLog('win32',()=>({}));
        const note=log.beginSetup('smart');
        note('no-match',{interface:'vEthernet (LAN-Switch)',localIp:'10.77.0.51'});
        note('eligible',{ssid:'Room|A\\nInjected',bssid:'0a:11:22:33:44:55',password:'NeverStore',choice:'NeverStore'});
        const scan=log.beginSetup('smart');
        scan('scan-request');
        scan('scan-result',{status:'denied',count:0,error:5,detail:'NeverStore',ssid:'NeverStore'});
        const ap=log.beginSetup('ap');
        ap('home-ethernet',{interface:'Ethernet',localIp:'10.23.45.5',wiredKey:'NeverStore'});
        ap('network-wait');
        process.stdout.write(JSON.stringify(log.snapshot()));
        """
        snapshot=json.loads(subprocess.check_output(['node','--input-type=module','-e',script],cwd=ROOT))
        self.assertNotIn('NeverStore',json.dumps(snapshot))
        with sync_playwright() as p:
            for engine in ('chromium','webkit'):
                with self.subTest(engine=engine):
                    browser=getattr(p,engine).launch(executable_path=os.getenv(engine.upper()+'_EXECUTABLE'))
                    try:
                        page=browser.new_page(service_workers='block')
                        unexpected=[]
                        page.on('pageerror',lambda e: unexpected.append(str(e)))
                        def intercept(route):
                            name=route.request.url.removeprefix('https://logs.invalid/')
                            if route.request.method=='GET':
                                if not name:
                                    return route.fulfill(content_type='text/html',body='<div id="device"></div>')
                                if name in ['setup-wizard.js','mode-log-fields.js','studio-completion.js']:
                                    return route.fulfill(content_type='text/javascript',body=(ROOT/'app/public'/name).read_bytes())
                                if name=='api/setup/capabilities':
                                    return route.fulfill(json={'enabled':True,'networkLog':True})
                                if name=='api/setup/network-log':return route.fulfill(json=snapshot)
                            unexpected.append(name);route.abort()
                        page.route('**/*',intercept)
                        page.goto('https://logs.invalid/')
                        page.evaluate("""async()=>{
                          document.execCommand=()=>{const f=document.querySelector('textarea');
                            window.selected=f.value.slice(f.selectionStart,f.selectionEnd);return true;};
                          await import('./setup-wizard.js');
                        }""")
                        page.get_by_role('button',name='Logs',exact=True).click()
                        self.assertEqual(page.locator('#setup-wizard').count(),0)
                        field=page.get_by_role('textbox');expect(field).to_have_value(re.compile('Home network not verified'))
                        text=field.input_value()
                        self.assertIn('no matching Wi-Fi association',text)
                        self.assertIn('vEthernet (LAN-Switch) | 10.77.0.51',text)
                        self.assertIn('SSID: Room A Injected; BSSID: 0a:11:22:33:44:55',text)
                        self.assertNotIn('NeverStore',text)
                        header=['Device','OS','Platform','Date','Session','OS build','Security','Architecture',
                                'Runtime','Display','Permissions','Network','Power','Capabilities','Viewport','Locale']
                        lines=text.splitlines()
                        self.assertEqual([s.split(' | ')[1] for s in lines[1:1+len(header)]],header)
                        self.assertIn(' | Platform | Windows',lines[3])
                        self.assertIn('Private Ethernet candidate; checking reported address',text)
                        self.assertIn('Access point refresh requested',text)
                        self.assertRegex(text,r'Access point result; denied; Matches: 0; Code: 5 \(\+\d+ ms\)')
                        self.assertEqual(len(lines)-len(header),8)
                        page.get_by_role('button',name='Copy log').click()
                        self.assertEqual(page.evaluate('window.selected'),text)
                        self.assertEqual(unexpected,[])
                    finally:browser.close()


if __name__=='__main__':unittest.main()
