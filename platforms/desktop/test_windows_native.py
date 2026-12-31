"""Verify the release ZIP and its own native Windows window; never send to hardware."""
from pathlib import Path
from collections import Counter
import hashlib, http.client, json, os, platform, socket, struct, subprocess, sys, tempfile, time, zipfile
from urllib.parse import urlsplit
import psutil
from playwright.sync_api import sync_playwright, expect
import argparse
from build_windows import ROOT as REPO, sources, digest
from check_windows_zip import verify, launcher_name

ORIGIN='http://127.0.0.1:45177'
NOTICE='Factory animations copyright 2016 SPIN-R Ltd.'
meta={}
def sha(d):return hashlib.sha256(d).hexdigest()
def http(port,path):
    from http.client import HTTPConnection
    c=HTTPConnection('127.0.0.1',port,timeout=2)
    try:c.request('GET',path);r=c.getresponse();return r.status,r.read()
    finally:c.close()
def available(port):
    with socket.socket() as s:
        s.bind(('127.0.0.1',port));return s.getsockname()[1]
def verify_payload(z, archive, version):
    names=z.namelist();assert len(names)==len(set(names));assert version==json.loads((REPO/'package.json').read_text())['version']
    root='runtime/resources/app/';src=sources();assert {n[len(root):] for n in names if n.startswith(root)}==set(src)|{'package.json'}
    for f in src:assert z.read(root+f)==(REPO/f).read_bytes(),f
    assert z.read('README.txt').decode().splitlines()==(REPO/'platforms/desktop/WINDOWS.md').read_text(encoding='utf8').replace('<version>',version).splitlines()
    for name in (launcher_name(version),'runtime/Lumatess.exe'):
        with z.open(name) as member:pe=member.read(4096)
        off=struct.unpack_from('<I',pe,0x3c)[0];assert pe[off:off+6]==b'PE\x00\x00\x64\x86'
    read=lambda name:z.read(root+'app/resources/'+name)
    fac=json.loads(read('factory-pack/manifest.json'));rows=fac['animations'];assert len(rows)==len({r['id'] for r in rows})==138 and fac['copyright']==NOTICE and read('factory-pack/NOTICE.txt').decode().strip()==NOTICE
    counts=Counter()
    for row in rows:
        for field,key in [('original','sha256'),('poster','posterSha256'),('motion','motionSha256')]:
            if row.get(field):assert sha(read('factory-pack/'+row[field]))==row[key];counts[field]+=1
    assert counts=={'original':138,'poster':137,'motion':134},counts
    originals=json.loads(read('originals/manifest.json'))['animations'];assert len(originals)==8
    meta.update(version=version,zip=str(archive),sha256=digest(archive),zipBytes=archive.stat().st_size,zipEntries=len(names),identicalWorkingTreePayloadFiles=len(src),readmeMatches=True,crc='PASS',peMachine='AMD64 (both)',factoryAssets=dict(counts))
    assert archive.with_suffix('.zip.sha256').read_bytes()==f"{meta['sha256']}  {archive.name}\n".encode('ascii'), 'checksum must name the ZIP exactly (LF only)'
    return rows,originals

def check_ap_preflight(p,d,ap):
    # Scope the fixture to the explicit AP click. The outer guard blocks real setup requests.
    early='**/api/setup/ap-preflight';seen=[]
    def private(route):
        assert route.request.method=='POST' and route.request.post_data_json=={}
        seen.append('private');route.fulfill(json={'ready':True,'profile':'Private','reason':'checked'})
    p.route(early,private)
    try:
        d.get_by_role('button',name=ap).click()
        expect(d.get_by_role('status')).to_contain_text('opened and closed');expect(d).to_contain_text('leave Public unchecked')
        expect(d).not_to_contain_text('Tittle-AP');expect(d).not_to_contain_text('purple');expect(d.locator('input')).to_have_count(0)
        d.get_by_role('button',name='Continue',exact=True).click();expect(d).to_contain_text('manually connect to Tittle-AP')
        d.get_by_role('button',name='Continue',exact=True).click();expect(d.get_by_role('status')).to_contain_text('Could not prepare the AP receiver')
        expect(d.locator('input')).to_have_count(0);assert seen==['private'];d.get_by_role('button',name='Cancel').click()
    finally:p.unroute(early,private)

def check_page(p, rows, originals, out):
    p.set_default_timeout(12000);expect.set_options(timeout=12000)
    errs=[];blocks=[];http_errors=[];api=set()
    def guard(r):
        u=urlsplit(r.request.url);method=r.request.method
        if u.path.startswith('/api/'):api.add((method,u.path))
        if u.netloc=='127.0.0.1:45177' and method=='POST':
            if u.path=='/api/setup/ap-prepare' and r.request.post_data_json=={}:return r.fulfill(json={'ready':False})
            if u.path=='/api/setup/smart-prepare' and r.request.post_data_json in ({'choice':'1'*64},{'choice':'2'*64}):return r.fulfill(json={'ready':True})
        if u.netloc=='127.0.0.1:45177' and method=='GET':
            if u.path=='/api/interfaces':return r.fulfill(json={'interfaces':[]})
            if u.path=='/api/studio/weather/current' and u.query=='id=5809844':return r.fulfill(json={'city_id':5809844,'city_name':'Seattle','weather_description':'clear sky','temp':120,'humidity':50,'updated_at':1796539706,'weather_icon':1})
            if u.path=='/api/setup/ap-check':return r.fulfill(json={'ready':False})
            if u.path=='/api/setup/smart-networks':return r.fulfill(json={'networks':[]})
        allowed=u.netloc=='127.0.0.1:45177' and method=='GET' and (not u.path.startswith('/api/') or u.path in ['/api/saved-tittles','/api/setup/capabilities','/api/studio/modes'])
        if not allowed:blocks.append((method,u.path));return r.abort()
        return r.continue_()
    p.route('**/*',guard);p.on('pageerror',lambda err:errs.append(str(err)));p.on('response',lambda r:http_errors.append((r.status,urlsplit(r.url).path)) if r.status>=400 else None)
    expect(p).to_have_title('Lumatess · Lamp');p.wait_for_load_state('networkidle')
    p.reload();expect(p).to_have_title('Lumatess · Lamp');nav=p.get_by_role('navigation',name='Main').get_by_role('tab');expect(nav).to_have_text(['Lamp','Clock','Music','Animation','Weather','Settings']);expect(p.locator('#device-power')).to_be_disabled();expect(p.locator('#model-settings-form,#revision-form,#create')).to_have_count(0)
    from picker_qa import check_platform_help, check_unavailable_presets, exercise_header
    exercise_header(p,capture=out)  # Cold-launch assertion, before Settings produces adapter diagnostics.
    check_platform_help(p,'Windows help');meta['footerHelp']='Windows help'
    aliases={'control':'lamp','create':'lamp','ai':'lamp','device':'settings','library':'animation'}
    for old,target in aliases.items():
        p.evaluate('(s)=>location.hash=s',old);p.wait_for_function('s=>location.hash===s',arg='#'+target)
        expect(p.locator({'lamp':'#panel-lamp','settings':'#device','animation':'#panel-animation'}[target])).to_be_visible()
    meta.update(navigation=nav.all_inner_texts(),routeAliases=aliases);geo={}
    native=p.evaluate('({width:innerWidth,height:innerHeight})');meta['nativeViewport']=native
    for width,height in [(native['width'],native['height']),(768,850),(640,850)]:
        if width!=native['width']:p.set_viewport_size({'width':width,'height':height})
        nav.filter(has_text='Lamp').click();tabs=p.get_by_role('tab');expect(tabs).to_have_text(['Lamp','Clock','Music','Animation','Weather','Settings']);meta['modes']=tabs.all_inner_texts()
        assert len(set(tabs.evaluate_all('(ns)=>ns.map(n=>n.getBoundingClientRect().top)')))==1
        for mode in ('lamp','clock','music','animation','weather'):
            tab=p.locator('#tab-'+mode);tab.click();expect(tab).to_have_attribute('aria-selected','true')
            expect(p.get_by_role('tabpanel')).to_have_count(1);expect(p.locator('#panel-'+mode)).to_be_visible()
            assert p.evaluate('document.documentElement.scrollWidth<=innerWidth')
            if mode=='weather':
                expect(p.locator('#weather-location')).to_contain_text('Seattle');expect(p.locator('[name=weather-unit][value=F]')).to_be_checked();expect(p.locator('#weather-temp')).to_have_text('68 °F')
            if mode in ('clock','music'):
                grid,n=('#control-face',7) if mode=='clock' else ('#control-effect',12)
                check_unavailable_presets(p,grid,n)
                expect(p.locator(grid+' .factory-card .factory-image')).to_have_count(n)
            if width==native['width'] and mode!='animation':p.screenshot(path=str(out/(mode+'.png')))
        nav.filter(has_text='Settings').click();expect(p).to_have_title('Lumatess · Settings');panel=p.locator('#device .tool-grid > .tool-card');panel.nth(1).wait_for();rs=panel.evaluate_all('(ns)=>ns.slice(0,2).map(n=>{const r=n.getBoundingClientRect();return [r.top,r.bottom,r.left,r.right]})');a,b=rs
        assert (a[0:2]==b[0:2] and a[3]<b[2]) if width>680 else (a[1]<b[0] and a[2:]==b[2:]),(width,rs)
        assert p.evaluate('document.documentElement.scrollWidth<=innerWidth');geo[f'settings-{width}']=rs
    meta['panelRectanglesTopBottomLeftRight']=geo;p.set_viewport_size(native);expect(p.get_by_text('No saved devices yet.',exact=True)).to_be_visible()
    launch=p.get_by_role('button',name='Set up a new Tittle',exact=True);launch.click();d=p.get_by_role('dialog');expect(d.get_by_role('heading')).to_have_text('Set up a new Tittle');p.screenshot(path=str(out/'setup-picker.png'))
    ap='AP setup (requires wifi)';smart='Smart setup (experimental)';check_ap_preflight(p,d,ap)
    launch.click()
    d.get_by_role('button',name=smart).click();d.get_by_role('button',name='Continue').click()
    ssid=d.get_by_label('Target Wi-Fi name (SSID)');bssid=d.get_by_label('Access point radio BSSID');password=d.get_by_label('Wi-Fi password')
    def check_fields(name,radio):
        for field,value in ((ssid,name),(bssid,radio),(password,'')):
            expect(field).to_be_editable();expect(field).to_have_value(value)
    for field in (ssid,bssid,password):expect(field).to_have_count(0)
    expect(d.get_by_role('button',name='Retry')).to_be_visible();expect(d.get_by_role('button',name='Continue')).to_be_disabled();d.get_by_role('button',name='Cancel').click()
    meta['setupWizard']={'location':'Settings','branchesOpened':[ap,smart],'apEarlyPreflight':'simulated Private before switch instructions','apReadiness':'simulated not ready','noAdapterStaysOnSelection':True,'sendClicked':False,'realCredentialsEntered':False}
    # Verify exact and independently missing hints in the extracted, signed-off artifact. Never send credentials.
    cases=[('Detected network','02:00:00:00:00:44'),('','02:00:00:00:00:44'),('Detected network',''),('','')]
    for name,radio in cases:
        def one_network(route):
            assert route.request.method=='GET';route.fulfill(json={'networks':[{'ssid':name,'bssid':radio,'interface':'Fixture Wi-Fi','localIp':'192.168.3.42','choice':'1'*64}]})
        p.route('**/api/setup/smart-networks',one_network)
        launch.click()
        with p.expect_response(lambda resp:'/api/setup/smart-networks' in resp.url):d.get_by_role('button',name=smart).click()
        d.get_by_role('button',name='Continue').click()
        expect(d.get_by_role('combobox')).to_have_value('1'*64);expect(d.locator('input')).to_have_count(0)
        d.get_by_role('button',name='Continue').click();expect(d.get_by_role('combobox')).to_have_count(0)
        check_fields(name,radio);ssid.fill('Edited network');bssid.fill('02:00:00:00:00:aa');password.fill('fixture-only');expect(ssid).to_have_value('Edited network');expect(bssid).to_have_value('02:00:00:00:00:aa');expect(password).to_have_value('fixture-only');d.get_by_role('button',name='Cancel').click()
        p.unroute('**/api/setup/smart-networks',one_network)
    def two_networks(route):
        route.fulfill(json={'networks':[{'ssid':'First','bssid':'02:00:00:00:00:01','interface':'Fixture A','localIp':'192.168.3.41','choice':'1'*64},{'ssid':'Second','bssid':'02:00:00:00:00:02','interface':'Fixture B','localIp':'192.168.3.42','choice':'2'*64}]})
    p.route('**/api/setup/smart-networks',two_networks);launch.click();d.get_by_role('button',name=smart).click();advance=d.get_by_role('button',name='Continue');advance.click();adapter=d.get_by_role('combobox');expect(adapter).to_be_enabled();expect(advance).to_be_disabled();adapter.select_option('2'*64);expect(d.locator('input')).to_have_count(0);advance.click();check_fields('Second','02:00:00:00:00:02');password.fill('fixture-only');d.get_by_role('button',name='Cancel').click()
    launch.click();d.get_by_role('button',name=smart).click();advance.click();adapter.select_option('1'*64);advance.click();check_fields('First','02:00:00:00:00:01');d.get_by_role('button',name='Cancel').click();p.unroute('**/api/setup/smart-networks',two_networks)
    meta['setupWizard']['adapterSwitchVerified']=True
    meta['setupWizard']['prefillCases']=['both','BSSID only','SSID only','neither'];meta['setupWizard']['editableOverrides']=True
    nav.filter(has_text='Lamp').click();expect(p.locator('#panel-lamp')).to_be_visible()
    expect(p.locator('#control-status,#notice')).to_have_count(0)
    meta['savedDeviceDropdown']='sole saved device shown immediately; controls require a fresh probe';meta['headerProbeStates']=['idle','checking','error','ok']
    nav.filter(has_text='Lamp').click()
    from picker_qa import check_native_animation
    meta.update(check_native_animation(p,rows,originals,out))
    assert p.evaluate("async()=>{const r=await fetch('factory-pack/NOTICE.txt');return r.ok && (await r.text()).trim()}")==NOTICE
    expect(p.locator('#personal-view,#personal-library')).to_have_count(0);meta.update(unexpectedRequests=blocks,pageErrors=errs,httpErrors=http_errors,apiRequests=sorted(api));assert not (blocks or errs or http_errors),[blocks,errs,http_errors]
    p.unroute('**/*',guard)

def wait_for_page(proc,port):
    for _ in range(200):
        assert proc.poll() is None,proc.returncode
        try:
            if any(x['url'].startswith(ORIGIN+'/') for x in json.loads(http(port,'/json/list')[1])):return
        except OSError:pass
        time.sleep(.15)
    raise RuntimeError('native page not available')

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive',type=Path);parser.add_argument('--evidence',required=True,type=Path);args=parser.parse_args()
    archive=args.archive.resolve();out=args.evidence.resolve();out.mkdir(parents=True,exist_ok=True)
    version=verify(archive)
    assert sys.platform=='win32';meta.update(host=platform.platform(),head=subprocess.check_output(['git','rev-parse','HEAD'],cwd=REPO,text=True).strip());available(45177)
    with tempfile.TemporaryDirectory(prefix='luma-refresh-native-') as t:
        t=Path(t);ext=t/'Fresh Extract';ext.mkdir();profile=t/'disposable-profile';port=available(0)
        with zipfile.ZipFile(archive) as z:rows,originals=verify_payload(z,archive,version);z.extractall(ext)
        root=ext/launcher_name(version);runtime=ext/'runtime/Lumatess.exe';env={**os.environ,'APPDATA':str(t/'roaming'),'LOCALAPPDATA':str(t/'local')};Path(env['APPDATA']).mkdir();Path(env['LOCALAPPDATA']).mkdir();args=[root,'--user-data-dir='+str(profile),'--remote-debugging-address=127.0.0.1',f'--remote-debugging-port={port}'];proc=subprocess.Popen(args,cwd=t,env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        try:
            ps = """$ErrorActionPreference='Stop'
foreach ($p in @($env:CHECK_ROOT,$env:CHECK_RUNTIME)) {
    $v=(Get-Item -LiteralPath $p).VersionInfo
    [pscustomobject]@{ file=$v.OriginalFilename; version=$v.FileVersion; product=$v.ProductVersion;
      fixed="$($v.FileMajorPart).$($v.FileMinorPart).$($v.FileBuildPart).$($v.FilePrivatePart)";
      fixedProduct="$($v.ProductMajorPart).$($v.ProductMinorPart).$($v.ProductBuildPart).$($v.ProductPrivatePart)" } | ConvertTo-Json -Compress
}"""
            pe=[json.loads(line) for line in subprocess.check_output(['powershell.exe','-NoProfile','-Command',ps],text=True,env={**os.environ,'CHECK_ROOT':str(root),'CHECK_RUNTIME':str(runtime)}).splitlines()]
            core=version.split('+',1)[0].split('-',1)[0]+'.0'
            assert len(pe)==2 and all(v==dict(file=p.name,version=version,product=version,fixed=core,fixedProduct=core) for v,p in zip(pe,(root,runtime))),pe
            meta['peMetadata']=pe
            wait_for_page(proc,port)
            child,=psutil.Process(proc.pid).children();assert Path(child.exe()).samefile(runtime);assert profile.is_dir();meta.update(nativeRoot=str(root),nativeChild=child.exe(),freshProfile=True,launchedOutsideExtraction=True)
            assert http(45177,'/api/interfaces')[0]==403;meta['unownedClientHTTP']=403
            with sync_playwright() as pw:
                browser=pw.chromium.connect_over_cdp(f'http://127.0.0.1:{port}');p,=[p for c in browser.contexts for p in c.pages if p.url.startswith(ORIGIN+'/')];meta['userAgent']=p.evaluate('navigator.userAgent');assert 'Lumatess/'+version+' ' in meta['userAgent'];check_page(p,rows,originals,out)
                hwnd=int(subprocess.check_output(['powershell.exe','-NoProfile','-Command',f'(Get-Process -Id {child.pid}).MainWindowHandle.ToInt64()'],text=True).strip());assert hwnd!=0
                meta.update(windowHandle=hex(hwnd),runtimePid=child.pid)
                second=subprocess.run([root,'--user-data-dir='+str(profile)],cwd=t,env=env,timeout=12);assert second.returncode==0 and child.is_running() and len(browser.contexts[0].pages)==1;meta['secondLaunchExit']=second.returncode
                # This only saves a dummy setting in the disposable profile, never calls a provider.
                settings={'url':'http://127.0.0.1:1/','model':'windows-package-smoke','key':''}
                saved=p.evaluate("async data=>{const r=await fetch('/api/studio/settings',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});if(!r.ok) throw Error(r.status);return r.json()}",settings)
                assert saved['model']==settings['model'] and saved['url']==settings['url'] and not saved['hasKey']
                p.close();assert proc.wait(15)==0
                proc=subprocess.Popen(args,cwd=t,env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
                wait_for_page(proc,port)
                browser=pw.chromium.connect_over_cdp(f'http://127.0.0.1:{port}');p,=[p for c in browser.contexts for p in c.pages if p.url.startswith(ORIGIN+'/')]
                actual=p.evaluate("async()=>{const r=await fetch('/api/studio/settings');if(!r.ok) throw Error(r.status);return r.json()}")
                assert actual==saved;meta['settingsPersistAfterRestart']=True
                p.close();assert proc.wait(15)==0
        finally:
            if proc.poll() is None:
                owned=psutil.Process(proc.pid).children(recursive=True)
                for c in reversed(owned):
                    try:c.kill()
                    except psutil.NoSuchProcess:pass
                proc.wait(12)
        available(45177);available(port);meta['launcherExit']=proc.returncode;meta['portsReleased']=True
    (out/'native-verification.json').write_text(json.dumps(meta,indent=2),encoding='utf8');print(json.dumps(meta,indent=2))
if __name__=='__main__':main()
