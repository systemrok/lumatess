"""Managed Studio UI regression. Entire origin (including all APIs) is fulfilled in-process."""
import json
import os
import re
import unittest
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

PUBLIC = Path(__file__).resolve().parents[1] / 'app/public'
BASE = 'http://127.0.0.1:41779'
IP = '192.0.2.15'
SOURCE = 'title Spark\nloop 2\ntick 100\npoint 1 1 1 255 0 0'
LEGACY = SOURCE.replace('Spark', 'Pocket')

class ManagedUI(unittest.TestCase):
    def setUp(self):
        # No server, device transport, user profile, provider, or route.continue_().
        pw=sync_playwright().start()
        self.addCleanup(pw.stop)
        b=pw.chromium.launch(executable_path=os.getenv('PLAYWRIGHT_CHROMIUM_EXECUTABLE') or None,
                             args=['--disable-background-networking','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND'])
        self.addCleanup(b.close)
        self.ctx=b.new_context(service_workers='block')
        self.addCleanup(self.ctx.close)
        self.ctx.set_default_timeout(3500)
        expect.set_options(timeout=3500)
        self.rows=[dict(id='scene-a',revision=1,title='Spark',source=SOURCE)]
        self.requests=[]
        self.blocked=[]
        self.errors=[]
        self.choices=[dict(token='opaque-A',label='Ocean'),dict(token='opaque-B',label='Moon')]
        self.ctx.route('**/*',self.route)
        self.page=self.new_page()

    def route(self,r):
        q=r.request
        url=urlsplit(q.url)
        path=url.path
        if url.netloc=='127.0.0.1:41779':
            if path.startswith('/api/'):
                body=q.post_data_json if q.method!='GET' else None
                self.requests.append((q.method,path,body))
                if q.method=='GET':
                    fixtures={'/api/setup/capabilities':{'enabled':False},'/api/studio/modes':{'presets':[]},'/api/studio/scenes':{'scenes':self.rows},'/api/studio/model':{'configured':True,'model':'fixture'},'/api/interfaces':{'interfaces':[{'kind':'Ethernet','interface':'enp5s0','address':'192.0.2.1'}]},'/api/saved-tittles':{'tittles':[]}}
                    if path in fixtures: return r.fulfill(json=fixtures[path])
                if q.method=='POST' and path=='/api/saved-tittles':
                    return r.fulfill(json={'tittles':[body]})
                if q.method=='POST' and path=='/api/studio/scenes':
                    title=body['source'].splitlines()[0][6:]
                    item=next((x for x in self.rows if x['id']==body.get('id')),None)
                    if 'id' in body and (not item or item['revision']!=body.get('revision')):
                        return r.fulfill(status=409,json={'error':'Revision conflict'})
                    if not item:
                        item={'id':f'scene-{len(self.rows)}','revision':0}
                        self.rows.append(item)
                    item.update(title=title,source=body['source'],revision=item['revision']+1)
                    return r.fulfill(json={'scene':item})
                if path=='/api/probe' and body and body.get('ip')==IP:
                    return r.fulfill(json={'device':{'ipAddress':IP,'source':'device-info','name':'Desk cube','macAddress':'02:00:00:00:00:15'}})
                if q.method=='POST' and path=='/api/studio/device/play':
                    if body.get('replacement')=='opaque-B' or 'id' in body: return r.fulfill(json={'ok':True})
                    return r.fulfill(status=409,json={'code':'replacement_required','error':'No spare slot','choices':self.choices})
            elif q.method=='GET':
                if path=='/factory-pack/manifest.json': return r.fulfill(json={'animations':[{'id':94,'name':'Virgo','group':'Factory'}]})
                f=PUBLIC / (path.strip('/') or 'studio.html')
                if f.parent==PUBLIC and f.is_file(): return r.fulfill(path=f,content_type={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}[f.suffix])
        self.blocked.append((q.method,q.url))
        r.abort()

    def tearDown(self):
        self.assertEqual(self.blocked,[])
        self.assertEqual(self.errors,[])

    def new_page(self):
        p=self.ctx.new_page()
        p.on('pageerror',lambda e:self.errors.append(str(e)))
        p.goto(BASE+'/#create')
        return p

    def library(self,p):
        p.locator('nav a[href="#library"]').click()
        p.locator('#personal-view').click()

    def writes(self,path): return [b for m,u,b in self.requests if m=='POST' and u==path]

    def test_managed_library(self):
        p=self.page
        p.evaluate("s=>localStorage.setItem('lumatess.creations.v1',JSON.stringify([s]))",LEGACY)
        self.library(p)
        open_spark=p.get_by_role('button',name='Open Spark',exact=True)
        expect(open_spark).to_be_visible()
        imp=p.get_by_role('button',name='Import Pocket',exact=True)
        expect(imp).to_be_enabled()
        self.assertFalse(any(m!='GET' for m,_,_ in self.requests))
        imp.click()
        expect(p.get_by_role('button',name='Open Pocket',exact=True)).to_be_visible()
        self.assertEqual(self.writes('/api/studio/scenes'),[{'source':LEGACY,'importLegacy':True}])
        self.assertEqual(p.evaluate("localStorage.getItem('lumatess.creations.v1')"),json.dumps([LEGACY],separators=(',',':')))
        open_spark.click()
        p.locator('#source-panel summary').click()
        editor=p.locator('#source')
        edited=SOURCE.replace('Spark','Renamed')
        editor.fill(edited)
        p.locator('#save').click()
        expect(p.locator('#notice')).to_contain_text('Saved')
        self.assertEqual(self.writes('/api/studio/scenes')[-1],{'id':'scene-a','revision':1,'source':edited})
        p.once('dialog',lambda d:d.accept())
        p.locator('#new-scene').click()
        editor.fill(SOURCE)
        p.locator('#apply').click()
        p.locator('#save').click()
        expect(p.locator('#notice')).to_contain_text('Saved')
        self.assertEqual(self.writes('/api/studio/scenes')[-1],{'source':SOURCE})
        p.reload()
        self.library(p)
        expect(p.get_by_role('button',name='Open Renamed',exact=True)).to_be_visible()

    def probe(self,p):
        p.locator('nav a[href="#device"]').click()
        p.get_by_label('IP ADDRESS').fill(IP)
        p.get_by_role('button',name='Probe and select').click()
        expect(p.locator('#device-tools')).to_contain_text('Selected: Desk cube')

    def test_remembers_device_without_switching_to_a_failed_or_discovered_candidate(self):
        p=self.page
        self.probe(p)
        other='192.0.2.16'
        p.get_by_label('IP ADDRESS').fill(other)
        p.route('**/api/probe',lambda r:r.fulfill(status=502,json={'error':'Offline'}))
        p.get_by_role('button',name='Probe and select').click()
        expect(p.locator('#device-tools')).to_contain_text('Offline')
        p.route('**/api/scan',lambda r:r.fulfill(json={'devices':[{'ipAddress':other,'name':'Neighbor','macAddress':'02:00:00:00:00:16'}]}))
        p.route('**/api/saved-tittles',lambda r:r.fulfill(json={'tittles':[{'ipAddress':other,'name':'Neighbor'}]}))
        expect(p.get_by_label('Network interface')).to_have_value('192.0.2.1')
        expect(p.get_by_label('Network interface').locator('option')).to_have_count(1)
        p.get_by_role('button',name='Discover').click()
        expect(p.locator('#device-tools')).to_contain_text('Found 1')
        p.locator('nav a[href="#control"]').click()
        expect(p.locator('#control-device')).to_contain_text('Desk cube')
        expect(p.locator('#control-on')).to_be_enabled()
        p.reload()
        expect(p.locator('#control-device')).to_contain_text('Desk cube')
        expect(p.locator('#control-on')).to_be_disabled()
        p.unroute('**/api/probe')
        p.reload()
        expect(p.locator('#control-on')).to_be_enabled()
        expect(p.locator('#control-device')).to_contain_text(IP)
        self.assertFalse(self.writes('/api/studio/device/play') or self.writes('/api/off') or self.writes('/api/light'))
        # A successful explicit switch propagates to another open Studio tab.
        b=self.new_page(); b.locator('nav a[href="#control"]').click(); expect(b.locator('#control-on')).to_be_enabled()
        for page in (p,b): page.route('**/api/probe',lambda r:r.fulfill(json={'device':{'ipAddress':other,'name':'Neighbor','source':'device-info','macAddress':'02:00:00:00:00:16'}}))
        p.locator('nav a[href="#device"]').click(); p.get_by_label('IP ADDRESS').fill(other)
        p.get_by_role('button',name='Probe and select').click()
        expect(p.locator('#device-tools')).to_contain_text('Selected: Neighbor')
        expect(b.locator('#control-device')).to_contain_text('Neighbor');expect(b.locator('#control-on')).to_be_enabled()
        b.reload();expect(b.locator('#control-device')).to_contain_text(other);expect(b.locator('#control-on')).to_be_enabled()

    def test_changed_identity_does_not_displace_remembered_device(self):
        p=self.page
        self.probe(p)
        p.route('**/api/probe',lambda r:r.fulfill(json={'device':{'ipAddress':IP,'source':'device-info','name':'Different cube','macAddress':'02:00:00:00:11:22'}}))
        p.goto(BASE+'/#control');p.reload()
        expect(p.locator('#control-device')).to_contain_text('Desk cube')
        expect(p.locator('#control-on')).to_be_disabled()
        self.library(p)
        expect(p.locator('#personal-library')).to_contain_text('Desk cube')
        expect(p.get_by_role('button',name='Play on device: Spark')).to_be_disabled()
        self.assertFalse(self.writes('/api/studio/device/play'))

    def replacement_flow(self,p,host,play):
        path='/api/studio/device/play'
        first={'ip':IP,'sceneId':'scene-a','revision':1}
        before=len(self.writes(path))
        play.click()
        chooser=host.get_by_role('combobox',name='Animation to replace')
        expect(chooser).to_be_visible()
        confirm=host.get_by_role('button',name=re.compile('Confirm replacement'))
        expect(confirm).to_be_disabled()
        chooser.select_option(label='Moon')
        for word in ('Spark','Moon','Desk cube',IP): expect(host.get_by_text(re.compile('Replace “Moon” with “Spark”'))).to_contain_text(word)
        self.assertEqual(self.writes(path)[before:],[first])
        host.get_by_role('button',name='Cancel replacement').click()
        expect(chooser).to_have_count(0)
        self.assertEqual(self.writes(path)[before:],[first])
        play.click()
        chooser.select_option(label='Moon')
        confirm.click()
        expect(host).to_contain_text('acknowledged')
        self.assertEqual(self.writes(path)[before:],[first,first,{**first,'replacement':'opaque-B'}])
        self.choices=[]
        play.click()
        expect(host).to_contain_text(re.compile('owner.*designate.*replaceable',re.I))
        expect(chooser).to_have_count(0)
        self.assertEqual(len(self.writes(path)),before+4)

    def test_library_play(self):
        p=self.page
        self.probe(p)
        self.library(p)
        self.replacement_flow(p,p.locator('#personal-library'),p.get_by_role('button',name='Play on device: Spark'))

    def test_control_play(self):
        p=self.page
        self.probe(p)
        p.locator('nav a[href="#control"]').click()
        p.get_by_role('tab',name='Animation',exact=True).click()
        picker=p.locator('#control-animation')
        picker.select_option(label='Spark')
        self.assertEqual(self.writes('/api/studio/device/play'),[])
        host=p.locator('#control')
        play=p.locator('#control-play')
        self.replacement_flow(p,host,play)
        self.choices=[dict(token='opaque-B',label='Moon')]
        play.click()
        chooser=host.get_by_role('combobox',name='Animation to replace')
        chooser.select_option(label='Moon')
        picker.select_option(label='Virgo')
        expect(chooser).to_have_count(0)
        self.assertEqual(len(self.writes('/api/studio/device/play')),5)
        play.click()
        expect(host.locator('#control-status')).to_contain_text('acknowledged')
        self.assertEqual(self.writes('/api/studio/device/play')[-1],{'ip':IP,'id':94})

    def test_two_tabs(self):
        a=self.page
        b=self.new_page()
        self.library(a)
        self.library(b)
        b.get_by_role('button',name='Open Spark').click()
        b.locator('#source-panel summary').click()
        def rename(page,name):
            page.locator('#source').fill(SOURCE.replace('Spark',name))
            page.locator('#save').click()
        rename(b,'Sunrise')
        expect(b.locator('#notice')).to_contain_text('Saved')
        expect(a.get_by_role('button',name='Open Sunrise')).to_be_visible()
        a.get_by_role('button',name='Open Sunrise').click()
        a.locator('#source-panel summary').click()
        rename(b,'Sunset')
        expect(b.locator('#notice')).to_contain_text('Sunset')
        rename(a,'My edit')
        expect(a.locator('#notice')).to_contain_text(re.compile('reopen',re.I))
        expect(a.locator('#source')).to_have_value(SOURCE.replace('Spark','My edit'))
        self.assertEqual(self.writes('/api/studio/scenes')[-1],dict(id='scene-a',revision=2,source=SOURCE.replace('Spark','My edit')))
        self.library(a)
        a.get_by_role('button',name='Open Sunset').click()
        expect(a.locator('#source')).to_have_value(SOURCE.replace('Spark','Sunset'))

    def test_control_drops_offer_after_another_tab_edits_scene(self):
        p=self.page
        self.probe(p)
        p.locator('nav a[href="#control"]').click()
        p.get_by_role('tab',name='Animation',exact=True).click()
        p.locator('#control-animation').select_option(label='Spark')
        p.locator('#control-play').click()
        host=p.locator('#control')
        chooser=host.get_by_role('combobox',name='Animation to replace')
        chooser.select_option(label='Moon')
        # The web release has no scene editor. Simulate a second client publishing
        # a revision via the fixture API and notifying the real Control subscriber.
        b=self.new_page()
        revision=b.evaluate('''async source=>{
          const r=await fetch('api/studio/scenes',{method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({id:'scene-a',revision:1,source})});
          const {scene}=await r.json();
          const channel=new BroadcastChannel('lumatess.studio.scenes');channel.postMessage(scene.id);channel.close();
          return scene.revision;
        }''',SOURCE.replace('Spark','Latest'))
        self.assertEqual(revision,2)
        expect(chooser).to_have_count(0)
        expect(p.locator('#control-play')).to_be_disabled()
        self.assertEqual(len(self.writes('/api/studio/device/play')),1)

    def test_late_probe_updates_library_without_sending_play(self):
        p=self.page
        held=[]
        p.route('**/api/probe',lambda r:held.append(r))
        p.locator('nav a[href="#device"]').click()
        p.get_by_label('IP ADDRESS').fill(IP)
        with p.expect_request('**/api/probe'): p.get_by_role('button',name='Probe and select').click()
        self.library(p)
        play=p.get_by_role('button',name='Play on device: Spark')
        expect(play).to_be_disabled()
        self.assertEqual(len(held),1)
        held[0].fulfill(json={'device':{'ipAddress':IP,'name':'Late cube','source':'device-status'}})
        expect(play).to_be_enabled()
        expect(p.locator('#personal-library')).to_contain_text('Late cube')
        self.assertFalse(self.writes('/api/studio/device/play'))
        play.click()
        chooser=p.get_by_role('combobox',name='Animation to replace')
        chooser.select_option(label='Moon')
        yes=p.get_by_role('button',name='Confirm replacement')
        yes.evaluate('e=>window.oldConfirm=e')
        p.locator('nav a[href="#device"]').click()
        p.get_by_label('IP ADDRESS').fill('192.0.2.16')
        self.library(p)
        expect(play).to_be_enabled()  # typing is not a device switch
        expect(p.locator('#personal-library')).to_contain_text('Late cube')
        expect(chooser).to_have_count(0)
        p.evaluate('window.oldConfirm.click()')
        self.assertEqual(len(self.writes('/api/studio/device/play')),1)

    def test_confirmation_never_uses_an_unreviewed_choice(self):
        p=self.page
        self.probe(p)
        self.library(p)
        p.get_by_role('button',name='Play on device: Spark').click()
        chooser=p.get_by_role('combobox',name='Animation to replace')
        chooser.select_option(label='Moon')
        chooser.evaluate("e=>e.value='opaque-A'")
        p.get_by_role('button',name='Confirm replacement').click()
        expect(p.locator('#personal-library')).to_contain_text('Replace “Ocean” with “Spark”')
        self.assertEqual(self.writes('/api/studio/device/play'),[dict(ip=IP,sceneId='scene-a',revision=1)])

    def test_library_new_play_invalidates_previous_scene_choice(self):
        self.rows.append(dict(id='scene-z',revision=3,title='Sky',source=SOURCE.replace('Spark','Sky')))
        p=self.page
        self.probe(p)
        self.library(p)
        p.get_by_role('button',name='Play on device: Spark').click()
        chooser=p.get_by_role('combobox',name='Animation to replace')
        chooser.select_option(label='Moon')
        p.get_by_role('button',name='Confirm replacement').evaluate('e=>window.oldConfirm=e')
        p.get_by_role('button',name='Play on device: Sky').click()
        expect(chooser).to_have_count(1)
        expect(p.locator('#personal-library')).not_to_contain_text('Replace “Moon” with “Spark”')
        p.evaluate('window.oldConfirm.click()')
        self.assertEqual(len(self.writes('/api/studio/device/play')),2)

    def test_rejected_open_preserves_draft_and_identity(self):
        p=self.page
        self.rows.append(dict(id='bad',revision=1,title='Broken',source='bad'))
        self.library(p)
        p.get_by_role('button',name='Open Spark').click()
        self.library(p)
        p.get_by_role('button',name='Open Broken').click()
        expect(p.locator('#notice')).to_contain_text('Could not open')
        p.locator('nav a[href="#create"]').click()
        p.locator('#save').click()
        expect(p.locator('#notice')).to_contain_text('Saved')
        self.assertEqual(self.writes('/api/studio/scenes'),[dict(id='scene-a',revision=1,source=SOURCE)])

if __name__=='__main__': unittest.main()
