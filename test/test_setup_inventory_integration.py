"""Exercise the wizard, actual native routes and temporary saved store without a cube."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from playwright.sync_api import expect, sync_playwright

ROOT=Path(__file__).resolve().parents[1]
SERVER="""import {createStudioServer} from './app/src/server.js';
const report=(n)=>({ip:'10.22.0.'+n,mac:'02:11:22:33:44:'+n,completion:'confirmed'});
const server=createStudioServer({dataDir:process.argv[1],desktopModes:true,desktopPlatform:'darwin',authorizeClient:()=>true,
 setupOptions:{host:'mac',checkAP:async()=>({ready:true}),smartNetworks:async()=>[{interface:'Simulated',choice:'b'.repeat(64),localIp:'10.22.0.2',ssid:'Test-only',bssid:'02:00:00:00:00:03'}],confirmSmart:async()=>true,runSmart:async o=>{
   const result=report(24),device={ip:result.ip,mac:result.mac,name:'Fixture Tittle',firmware:'2.10'};
   if(!await o.confirmSmart(device,o.signal)||!o.beforeFinish(device))throw Error('Missing approval');
   return result;
 },runAP:async o=>{o.onAPBinding('wlan-fixture');return report(25)},findHomeDevices:async()=>({networkReady:true,devices:[{...report(25),name:'Fixture Tittle'}]})}});
server.listen(0,'127.0.0.1',()=>console.log('http://127.0.0.1:'+server.address().port));"""
class SetupInventory(unittest.TestCase):
    def test_confirmed_smart_and_ap_reach_saved_rows_without_selecting(self):
        with tempfile.TemporaryDirectory() as data, sync_playwright() as pw:
            server=subprocess.Popen(['node','--input-type=module','-e',SERVER,data],cwd=ROOT,stdout=subprocess.PIPE,text=True)
            try:
                origin=server.stdout.readline().strip(); self.assertTrue(origin.startswith('http://127.0.0.1:'))
                browser=pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE') or pw.chromium.executable_path)
                try:
                    page=browser.new_page(service_workers='block');unexpected=[];starts=[];picker_events=[]
                    def route(r):
                        url=r.request.url.removeprefix(origin+'/');method=r.request.method
                        if url=='api/setup/picker-log' and method=='POST':
                            picker_events.append(r.request.post_data_json);return r.continue_()
                        if url=='api/interfaces': return r.fulfill(json={'interfaces':[]})
                        if not r.request.url.startswith(origin+'/') or (method!='GET' and url not in ('api/setup/start','api/setup/ap-find')) or url in ('api/probe','api/scan'):
                            unexpected.append(url);return r.abort()
                        if url=='api/setup/start': starts.append(r.request.post_data_json['method'])
                        return r.continue_()
                    page.route('**/*',route);page.goto(origin+'/#settings');dialog=page.get_by_role('dialog')
                    for label,ip in [('Smart setup (experimental)','10.22.0.24'),('AP setup (requires wifi)','10.22.0.25')]:
                        page.get_by_role('button',name='Set up a new Tittle').click();dialog.get_by_role('button',name=label).click()
                        dialog.get_by_role('button',name='Continue').click()
                        if label.startswith('Smart'): dialog.get_by_role('button',name='Continue').click()
                        dialog.get_by_label('Target Wi-Fi name (SSID)').fill('Test-only')
                        dialog.get_by_label('Wi-Fi password').fill('not-a-real-password');dialog.get_by_role('button',name='Send Wi-Fi credentials').click()
                        expect(dialog).to_contain_text('Added to Saved devices',timeout=6000);dialog.get_by_role('button',name='Done').click()
                        expect(page.locator('.saved-device-row').filter(has_text=ip)).to_have_count(1)
                    page.reload();expect(page.locator('.saved-device-row')).to_have_count(2);expect(page.locator('#device-power')).to_be_disabled()
                    self.assertIsNone(page.evaluate("localStorage.getItem('lumatess.studio.current-device.v1')"))
                    self.assertEqual(starts,['smart','ap']);self.assertEqual(unexpected,[])
                    self.assertEqual(len(picker_events),2)
                    picker=picker_events[0]['picker'];self.assertIs(type(picker),int)
                    self.assertEqual(picker_events,[dict(picker=picker,event=e,index=0) for e in ('displayed','confirmed')])
                    rows=page.request.get(origin+'/api/saved-tittles').json()['tittles']
                    self.assertEqual({r['ipAddress'] for r in rows},{'10.22.0.24','10.22.0.25'});self.assertNotIn('not-a-real-password',str(rows))
                finally: browser.close()
            finally:
                server.terminate();server.wait(timeout=5);server.stdout.close()
