"""Exercise a supplied Universal ZIP on a Mac without a device or provider."""
import hashlib, json, platform, socket, subprocess, sys, tempfile, time, urllib.request, uuid
from pathlib import Path
from playwright.sync_api import sync_playwright, expect


from picker_qa import check_native_animation, check_platform_help, check_unavailable_presets, exercise_header

def check_animation(page,app):
    resources=app/'Contents/Resources/app/app/resources'
    catalogs=[json.loads((resources/name/'manifest.json').read_bytes())['animations'] for name in ('factory-pack','originals')]
    check_native_animation(page,*catalogs)

def fresh_operation(body,expected,seen):
    """Match the synthetic request exactly, except for a unique native UUIDv4."""
    if not isinstance(body,dict) or set(body)!=set(expected)|{'operation'}:
        return False
    if any(type(body[k]) is not type(v) or body[k]!=v for k,v in expected.items()):
        return False
    ticket=body['operation']
    if not isinstance(ticket,str) or len(ticket)!=36 or ticket in seen:
        return False
    try:
        parsed=uuid.UUID(ticket)
    except ValueError:
        return False
    if parsed.version!=4 or str(parsed)!=ticket:
        return False
    seen.add(ticket)
    return True

def check_mac_setup(page):
    """Real desktop capabilities; all adapter data and both sends are synthetic."""
    from urllib.parse import urlsplit
    origin=urlsplit(page.url)
    assert origin.scheme=='http' and origin.hostname=='127.0.0.1'
    choice='7'*64; candidate='192.0.2.23'; blocked=[]; posts=[]; senders=[]; consent=[]; tickets=set()
    payload={'choice':choice,'ssid':'Edited fixture','bssid':'02:00:00:ab:cd:ef',
             'method':'smart','password':'fixture-only','confirmed':True}
    def guard(route):
        req=route.request; u=urlsplit(req.url)
        if (u.scheme,u.netloc)==(origin.scheme,origin.netloc):
            if req.method=='GET':
                if u.path=='/api/setup/ap-check':return route.fulfill(json={'ready':apready})
                if u.path=='/api/setup/smart-networks':return route.fulfill(json={'networks':senders})
                if u.path=='/api/interfaces':return route.fulfill(json={'interfaces':[]})
                if u.path in ('/api/setup/capabilities','/api/saved-tittles','/api/studio/modes') or not u.path.startswith('/api/'):
                    return route.continue_()
            if req.method=='POST' and u.path=='/api/setup/mac-wifi-autofill' and req.post_data_json=={}:
                consent.append(u.path);return route.fulfill(json={'state':'denied'})
            if req.method=='POST' and u.path=='/api/setup/start' and len(posts)<2 and fresh_operation(req.post_data_json,payload,tickets):
                posts.append(u.path)
                return route.fulfill(status=202,json={'id':'mac-qa','state':state,'ip':candidate})
        blocked.append((req.method,u.path));return route.abort()
    page.route('**/*',guard)
    try:
        capabilities=page.evaluate("async()=>{const r=await fetch('/api/setup/capabilities',{cache:'no-store'});if(!r.ok)throw Error(r.status);return r.json()}")
        assert capabilities=={'enabled':True,'methods':['ap','smart'],'host':'mac','macWifiAutofill':True,'networkLog':True},capabilities
        exercise_header(page)  # Fixture routes are installed before the saved-device launch.
        check_platform_help(page,'macOS help')
        page.get_by_role('tab',name='Settings',exact=True).click()
        dialog=page.get_by_role('dialog'); launch=page.get_by_role('button',name='Set up a new Tittle',exact=True)
        btn=lambda name:dialog.get_by_role('button',name=name,exact=True)
        def open_picker():
            launch.click();expect(btn('AP setup (requires wifi)')).to_be_visible()
            btn('Smart setup (experimental)').click();btn('Continue').click()
        apready=False;launch.click();btn('AP setup (requires wifi)').click()
        expect(dialog).to_contain_text('connect this Mac to Tittle-AP');btn('Continue').click()
        expect(dialog.get_by_role('status')).to_contain_text('Mac could not verify Tittle-AP');expect(dialog.locator('input')).to_have_count(0)
        apready=True;btn('Continue').click();expect(dialog.get_by_label('Wi-Fi password')).to_be_editable()
        btn('Cancel').click();assert not posts and not consent
        open_picker();expect(btn('Retry')).to_be_visible();expect(btn('Continue')).to_be_disabled()
        expect(dialog.get_by_role('status')).to_contain_text('or use AP setup');btn('Cancel').click()
        for idx,(state,label,name,radio) in enumerate([
                ('completed','Tittle confirmed setup completion.','Fixture Wi-Fi',''),
                ('completion-unconfirmed','Finish attempted. The Tittle did not confirm completion.','','02:00:00:00:00:07')]):
            senders[:]=[{'choice':choice,'interface':'Fixture Wi-Fi','localIp':'192.0.2.21','ssid':name,'bssid':radio,'bssidReason':None if radio else 'location-undecided'}]
            open_picker();expect(dialog.get_by_role('combobox')).to_have_value(choice);expect(dialog.locator('input')).to_have_count(0)
            btn('Continue').click()
            for field,initial,value in [('Target Wi-Fi name (SSID)',name,payload['ssid']),('Access point radio BSSID',radio,payload['bssid']),('Wi-Fi password','',payload['password'])]:
                el=dialog.get_by_label(field,exact=True);expect(el).to_be_editable();expect(el).to_have_value(initial);el.fill(value)
            assert len(posts)==idx;btn('Send Wi-Fi credentials').click();expect(dialog.get_by_role('status')).to_have_text(label)
            expect(dialog.get_by_text('Tittle address: '+candidate,exact=True)).to_be_visible();expect(dialog.locator('input')).to_have_count(0)
            btn('Done').click();expect(dialog).to_be_hidden();assert len(posts)==idx+1
        page.get_by_role('tab',name='Lamp',exact=True).click()
        assert len(tickets)==len(posts)==2
        assert len(consent)==1,consent
        assert not blocked,blocked
        print('PASS: AP and Smart capabilities, AP association gate blocks fields until verified, blank/editable hints; two intercepted completion outcomes, zero forwarded writes',flush=True)
    finally:page.unroute('**/*',guard)

def test_zip(archive):
    assert sys.platform=='darwin';print('ZIP:',hashlib.sha256(archive.read_bytes()).hexdigest(),'host:',platform.machine(),flush=True)
    with tempfile.TemporaryDirectory() as t:
        root=Path(t);subprocess.run(['ditto','-x','-k',str(archive),t],check=True);version=json.loads((Path(__file__).resolve().parents[2]/'package.json').read_text())['version'];assert archive.name==f'Lumatess-{version}-macOS-universal.zip';app=root/f'Lumatess-{version}.app';exe=app/'Contents/MacOS/Lumatess'
        assert set(subprocess.check_output(['lipo','-archs',exe],text=True).split())=={'x86_64','arm64'}
        subprocess.run(['codesign','--verify','--deep','--strict','--all-architectures',app],check=True)
        # Never launch against, attach to, or stop an unrelated desktop instance.
        with socket.socket() as s:
            try:s.bind(('127.0.0.1',45177))
            except OSError as exc:raise RuntimeError('Port 45177 unavailable; existing app left untouched') from exc
        profile=root/'fresh-profile';proc=subprocess.Popen([exe,'--user-data-dir='+str(profile),'--remote-debugging-port=0','--remote-debugging-address=127.0.0.1'])
        try:
            deadline=time.monotonic()+40
            while time.monotonic()<deadline and not (profile/'DevToolsActivePort').is_file():
                if proc.poll() is not None:raise RuntimeError('app exited: '+str(proc.returncode))
                time.sleep(.15)
            port=(profile/'DevToolsActivePort').read_text().splitlines()[0];addr='http://127.0.0.1:'+port
            with sync_playwright() as p:
                b=p.chromium.connect_over_cdp(addr);deadline=time.monotonic()+35;page=None
                while time.monotonic()<deadline and not page:
                    page=next((tab for ctx in b.contexts for tab in ctx.pages if tab.url.startswith('http://127.0.0.1:45177/')),None)
                    if not page:time.sleep(.15)
                assert page,'Lumatess app window missing'
                check_mac_setup(page)
                for mode,grid,n in [('Clock','#control-face',7),('Music','#control-effect',12)]:
                    page.get_by_role('tab',name=mode,exact=True).click();check_unavailable_presets(page,grid,n)
                check_animation(page,app)
                try:urllib.request.urlopen('http://127.0.0.1:45177/api/interfaces',timeout=4);raise AssertionError('unauthenticated client admitted')
                except urllib.error.HTTPError as e:assert e.code==403
                page.close();assert proc.wait(timeout=10)==0
                print('PASS: native launch, Animation, 138 sorted Factory cards, Factory motion, 8 New motions, HTTP 403, clean exit',flush=True)
        finally:
            if proc.poll() is None:proc.terminate();proc.wait(timeout=10)

if __name__=='__main__':test_zip(Path(sys.argv[1]).resolve())
