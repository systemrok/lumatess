"""Optional Playwright smoke: python tools/studio-browser-smoke.py [--captures DIR].
Set PLAYWRIGHT_CHROMIUM_EXECUTABLE to use installed Chrome/Edge. No public network,
credentials, user data, LAN discovery, or hardware required. The provider is a fixture.
"""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
from threading import Thread
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from queue import Queue
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]

def inspect_factory_details(page, frame_reads):
    page.locator('#factory-view').click();cards=page.locator('#factory-tools .factory-card');expect(cards).to_have_count(138)
    trigger=page.get_by_role('button',name='Filter',exact=True);trigger.click()
    categories=page.get_by_role('menu',name='Categories');expect(categories.get_by_role('menuitemradio')).to_have_count(10)
    catalog=json.loads((ROOT/'app/resources/factory-pack/manifest.json').read_text('utf8'))['animations']
    categories.get_by_role('menuitemradio',name='12 constellations',exact=True).click();expect(page.locator('.factory-card:visible')).to_have_count(sum(a['group']=='12 constellations' for a in catalog))
    cards.filter(has_text='virgo').click();dialog=page.get_by_role('dialog');dialog.get_by_text('Source details',exact=True).click()
    frames=json.loads((ROOT/'app/resources/factory-pack/originals/94.frames.json').read_text('utf8'))
    expected='\n'.join('frame %d: %s'%(f['order'],' '.join('%d=#%02x%02x%02x'%(p['index'],p['red'],p['green'],p['blue']) for p in f['pixels']) or '(empty)') for f in frames)
    expect(dialog.locator('pre')).to_have_text(expected);dialog.get_by_role('button',name='Close').click()
    trigger.click();categories.get_by_role('menuitemradio',name='Game',exact=True).click();cards.filter(has_text='Matrix Reloaded').click();dialog.get_by_text('Source details',exact=True).click()
    expect(dialog.locator('pre')).to_have_count(0);expect(dialog).to_contain_text('5305.bin'); assert frame_reads==['/factory-pack/originals/94.frames.json']
    expect(dialog.get_by_role('button',name='Preview motion')).to_have_count(0);img=dialog.locator('.factory-detail-stage img');expect(img).to_have_attribute('src',re.compile(r'previews/5305-excerpt\.webp'));page.wait_for_function("() => {const i=document.querySelector('.factory-detail-stage img'); return i?.src.includes('5305-excerpt.webp') && i.complete && i.naturalWidth>0}", timeout=5000)
    return dialog


def main():
    if not __debug__:
        raise RuntimeError('Run without -O so all smoke assertions are active.')
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--captures',type=Path)
    parser.add_argument('--legacy-authoring', action='store_true', help='Run the historical five-tab authoring journey (not in current releases).')
    args = parser.parse_args()
    calls, errors, device_commands, light_commands = [], [], [], []
    class Provider(BaseHTTPRequestHandler):
        def log_message(self,*_): pass
        def do_GET(self):
            options={'/v1/models':['browser-fixture'], '/multi/models':['one','two'], '/empty/models':[]}
            assert self.path in options and 'Content-Length' not in self.headers
            body=json.dumps({'data':[{'id':x} for x in options[self.path]]}).encode();self.send_response(200);self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body)
        def do_POST(self):
            assert self.path == '/v1/chat/completions'
            req = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            assert req['model'] == 'browser-fixture'
            if len(req['messages']) == 1:
                assert req['messages'][0]['content']=='Reply OK.'
                calls.append('test'); content='OK'
            else:
                assert req['messages'][-1]['content']=='Blue spiral'
                assert req['response_format']['type']=='json_schema'
                calls.append(req['model']);content=json.dumps({'title':'Revision from fixture','tick':120,'layers':[{'shape':'helix','motion':'clockwise','height':8,'turns':1,'colors':['#1040ff','#20aaff']}]})
            response = {'choices':[{'finish_reason':'stop','message':{'role':'assistant','content':content}}]}
            body = json.dumps(response).encode(); self.send_response(200); self.send_header('Content-Type','application/json'); self.send_header('Content-Length',str(len(body))); self.end_headers(); self.wfile.write(body)
    with tempfile.TemporaryDirectory() as temp, ThreadingHTTPServer(('127.0.0.1',0), Provider) as upstream:
        Thread(target=upstream.serve_forever,daemon=True).start()
        model_url=f'http://127.0.0.1:{upstream.server_port}/v1'
        # Do not inherit provider credentials, HTTP proxies, or deployment configuration.
        env={key:value for key,value in os.environ.items() if key.upper() in
             {'PATH','SYSTEMROOT','COMSPEC','PATHEXT','HOME','USERPROFILE','TEMP','TMP','TMPDIR'}}
        env.update(PORT='0', LUMATESS_HOST='127.0.0.1', TITTLE_DATA_DIR=temp, NO_PROXY='127.0.0.1')
        server=subprocess.Popen(['node','app/src/server.js'], cwd=ROOT, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,text=True,encoding='utf8')
        try:
            lines=Queue(); Thread(target=lambda:lines.put(server.stdout.readline()),daemon=True).start()
            line=lines.get(timeout=10); match=re.search(r'http://127\.0\.0\.1:\d+',line); assert match, f'server not ready: {line.strip()}'; base=match[0]
            with sync_playwright() as pw:
                browser=pw.chromium.launch(executable_path=os.getenv('PLAYWRIGHT_CHROMIUM_EXECUTABLE') or None, timeout=15000, args=['--disable-background-networking','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'])
                context=browser.new_context(service_workers='block', viewport={'width':1231,'height':823}); page=context.new_page(); page.set_default_timeout(7000); page.set_default_navigation_timeout(10000)
                scan_requests=[]; frame_reads=[]; managed_rows=[]
                allowed_api={'/api/saved-tittles','/api/studio/settings','/api/studio/revise','/api/studio/model',
                             '/api/studio/model/list','/api/studio/model/test'}
                def boundary(route):
                    if urlsplit(route.request.url).netloc != urlsplit(base).netloc:
                        errors.append('unexpected browser destination'); route.abort(); return
                    path=urlsplit(route.request.url).path
                    if path == '/api/setup/capabilities' and route.request.method == 'GET':
                        route.fulfill(json={'enabled':False}); return
                    if path == '/api/studio/modes' and route.request.method == 'GET':
                        route.fulfill(json={'presets':[]}); return
                    if path == '/api/interfaces':
                        route.fulfill(json={'ok':True,'interfaces':[{'kind':'Ethernet','interface':'enp5s0','address':'192.0.2.1'}]}); return
                    if path == '/api/scan':
                        scan_requests.append(route);return # held until Control is already visible
                    if path == '/api/studio/scenes':
                        if route.request.method=='GET': route.fulfill(json={'scenes':managed_rows}); return
                        assert route.request.method=='POST' and not managed_rows and route.request.post_data_json=={'source':original}
                        managed_rows.append(dict(id='fixture-scene',revision=1,title='Revision from fixture',source=original))
                        route.fulfill(json={'scene':managed_rows[0]}); return
                    if path == '/api/studio/device/play':
                        command=route.request.post_data_json
                        assert command in ({'ip':'192.0.2.15','id':5305,'brightness':255},{'ip':'192.0.2.15','sceneId':'fixture-scene','revision':1})
                        device_commands.append((path,command));route.fulfill(json={'ok':True});return
                    if path in ('/api/light','/api/off'):
                        cmd=route.request.post_data_json;assert cmd['ip']=='192.0.2.15'
                        light_commands.append((path,cmd));route.fulfill(json={'ok':True,'ack':{'present':True,'code':0},'responseHex':'00 00 10 00 0d 0a'});return
                    if path == '/api/rename':
                        assert route.request.method=='POST'
                        assert route.request.post_data_json=={'ip':'192.0.2.15','expectedMac':'02:00:00:00:00:15','name':'QA Office'}
                        route.fulfill(json={'ok':True,'verified':True,'device':{'ipAddress':'192.0.2.15','name':'QA Office',
                            'firmwareVersionLabel':'2.10','macAddress':'02:00:00:00:00:15'}});return
                    if path == '/api/probe':
                        command=route.request.post_data_json
                        assert command['ip']=='192.0.2.15'
                        device_commands.append((path,command)); reply={'ok':True,'device':{'ipAddress':command['ip'],'source':'device-info','name':'QA cube','firmwareVersionLabel':'2.10','macAddress':'02:00:00:00:00:15'}}
                        route.fulfill(json=reply);return
                    if path.startswith('/api/studio/') and route.request.method == 'POST':
                        payload=route.request.post_data_json
                        if 'url' in payload and payload['url'] not in {model_url,model_url.replace('/v1','/multi'),model_url.replace('/v1','/empty')}:
                            errors.append('refused non-fixture model URL');route.abort();return
                    if path.startswith('/api/') and path not in allowed_api:
                        errors.append('unexpected API request: '+path);route.abort();return
                    if path.startswith('/factory-pack/originals/'):
                        frame_reads.append(path)
                        if not path.endswith('.frames.json'):
                            errors.append('unexpected binary read');route.abort();return
                    if path.startswith('/factory-pack/') and not re.fullmatch(r'/factory-pack/(?:manifest\.json|NOTICE\.txt|originals/[0-9]+\.frames\.json|previews/[0-9]+(?:-excerpt)?\.webp)',path):
                        errors.append('unexpected asset: '+path);route.abort();return
                    route.continue_()
                context.route('**/*',boundary)
                page.on('pageerror',lambda e:errors.append(str(e)))
                page.on('requestfailed',lambda r:errors.append('failed: '+r.url))
                page.on('console',lambda m:errors.append(m.text) if m.type=='error' else None)
                page.on('response',lambda r:errors.append(f'{r.status} {r.url}') if r.status>=400 else None)
                page.goto(base);expect(page).to_have_title('Lumatess · Lamp');expect(page.locator('#control')).to_be_visible()
                expect(page.get_by_role('button',name='Turn device on',exact=True)).to_be_disabled();expect(page.locator('#control-play')).to_have_count(0);assert not (device_commands or light_commands or calls)
                page.get_by_role('tab',name='Animation',exact=True).click(); expect(page.locator('#factory-tools .factory-card')).to_have_count(138)
                if not args.legacy_authoring:
                    catalog=json.loads((ROOT/'app/resources/factory-pack/manifest.json').read_text('utf8'))['animations']
                    originals=json.loads((ROOT/'app/resources/originals/manifest.json').read_text('utf8'))['animations']
                    matrix=next(r for r in catalog if r['id']==5305)
                    expect(page.get_by_role('navigation',name='Main').get_by_role('tab')).to_have_text(['Lamp','Clock','Music','Animation','Weather','Settings'])
                    category=page.locator('#factory-category'); collection=page.locator('#library-collection')
                    category.select_option(matrix['group']); cards=page.locator('#factory-tools .factory-card:visible')
                    expect(cards).to_have_count(sum(r['group']==matrix['group'] for r in catalog))
                    card=page.get_by_role('button',name=matrix['name'],exact=True); card.click()
                    expect(card).to_have_attribute('aria-pressed','true'); expect(page.get_by_role('dialog')).to_have_count(0)
                    expect(card.locator('img')).to_have_attribute('src',re.compile(re.escape(matrix['motion'])))
                    card.locator('img').evaluate('i=>i.decode()'); page.emulate_media(reduced_motion='reduce')
                    expect(card.locator('img')).to_have_attribute('src',re.compile(re.escape(matrix['poster'])))
                    category.select_option(''); expect(cards).to_have_count(138)
                    if args.captures:
                        args.captures.mkdir(parents=True,exist_ok=True); page.screenshot(path=args.captures/'factory-library.png')
                    collection.select_option('originals'); expect(page.locator('#originals-library .factory-card:visible')).to_have_count(len(originals))
                    expect(page.get_by_role('combobox',name='Device',exact=True).locator('option:checked')).to_have_text('Not connected')
                    assert not (errors or frame_reads or scan_requests or device_commands or light_commands or calls), errors
                    # One explicit Factory tile to an intercepted, verified peer; browsing never starts it.
                    page.get_by_role('tab',name='Settings',exact=True).click(); page.get_by_label('IP ADDRESS').fill('192.0.2.15')
                    with page.expect_response(lambda r:r.url.endswith('/api/saved-tittles') and r.request.method=='POST'):
                        page.get_by_role('button',name='Probe and select').click()
                    page.get_by_role('tab',name='Lamp',exact=True).click();page.get_by_role('tab',name='Animation',exact=True).click()
                    collection.select_option('factory'); category.select_option(matrix['group'])
                    assert [path for path,_ in device_commands]==['/api/probe']
                    with page.expect_response('**/api/studio/device/play'): card.press('Enter')
                    expect(page.locator('#device-power')).to_have_accessible_name('Turn device off')
                    collection.select_option('originals'); page.get_by_role('tab',name='Clock',exact=True).click()
                    assert device_commands[1:]==[('/api/studio/device/play',{'ip':'192.0.2.15','id':5305,'brightness':255})]
                    assert not (errors or scan_requests or light_commands or calls), errors
                    context.close(); browser.close()
                    print('PASS: actual galleries and media, reduced motion, zero playback on browse, one guarded Factory tile POST to an intercepted peer.')
                    return
                page.locator('.factory-card').filter(has_text='Matrix Reloaded').click(); cold=page.locator('.factory-dialog')
                expect(cold.get_by_role('button',name='Play on device: Matrix Reloaded')).to_be_disabled()
                expect(cold.locator(':scope > p:not(.factory-detail-group)')).to_have_count(0)
                expect(cold.get_by_role('button',name='Preview motion')).to_have_count(0)
                page.wait_for_function("() => {const i=document.querySelector('.factory-detail-stage img'); return i?.src.includes('5305-excerpt.webp') && i.complete && i.naturalWidth>0}", timeout=5000)
                opener = page.locator('.factory-card').filter(has_text='Matrix Reloaded')
                cold.get_by_role('heading', name='Matrix Reloaded').click(); expect(cold).to_be_visible()
                box = cold.bounding_box(); assert box and box['x'] > 2
                page.mouse.click(box['x'] - 2, box['y'] + box['height'] / 2)
                expect(cold).to_be_hidden(); expect(opener).to_be_focused()
                expect(cold.locator('img')).to_have_count(0)
                # Simulate browsers that ignore native dialog light dismissal.
                opener.click(); cold.evaluate("d => d.removeAttribute('closedby')")
                cold.get_by_role('heading', name='Matrix Reloaded').click(); expect(cold).to_be_visible()
                box = cold.bounding_box(); y = box['y'] + box['height'] / 2
                page.mouse.move(box['x'] + 5, y); page.mouse.down(); page.mouse.move(box['x'] - 2, y); page.mouse.up()
                expect(cold).to_be_visible()  # dragging from inside is not a backdrop click
                page.mouse.click(box['x'] - 2, y); expect(cold).to_be_hidden(); expect(opener).to_be_focused()
                opener.click(); cold.get_by_role('button',name='Close').click(); assert not (device_commands or light_commands or calls)
                page.locator('nav a[href="#create"]').click(); gate=page.get_by_role('link',name='Set AI model in the setting pages',exact=True)
                expect(gate).to_be_visible(); bench=page.locator('#create-workbench');expect(bench).to_have_attribute('inert','')
                assert float(bench.evaluate('e=>getComputedStyle(e).opacity'))<1
                gate.click();fields=page.locator('#provider-fields'); expect(fields).to_be_enabled()
                urlfield=page.locator('#provider-url');mid=page.locator('#provider-id');lookup=page.get_by_role('button',name='Load models');choices=page.locator('#provider-models');lookup_status=page.locator('#models-status')
                urlfield.fill(model_url.replace('/v1','/multi'));lookup.click();expect(choices).to_be_visible();expect(choices).to_have_value('');choices.select_option('two');expect(mid).to_have_value('two')
                choices.select_option('__manual__');expect(mid).to_be_visible();mid.fill('custom');urlfield.fill(model_url.replace('/v1','/empty'));lookup.click();expect(lookup_status).to_contain_text('No models');expect(mid).to_have_value('custom')
                urlfield.fill(model_url);lookup.click();expect(mid).to_have_value('browser-fixture');assert not calls and page.request.get(base+'/api/studio/model').json()['configured'] is False
                page.locator('#provider-test').click();expect(page.locator('#provider-test-status')).to_contain_text('succeeded')
                assert calls==['test'] and page.request.get(base+'/api/studio/model').json()['configured'] is False
                page.get_by_role('button',name='Save settings').click();expect(page.locator('#settings-status')).to_contain_text('Settings saved');assert calls==['test']
                page.reload();expect(page.locator('#provider-id')).to_have_value('browser-fixture');expect(page.locator('#provider-url')).to_have_value(model_url)
                page.locator('nav a[href="#create"]').click();expect(page.locator('#model-status')).to_contain_text('browser-fixture')
                expect(page.locator('#prompt')).to_be_empty();expect(page.locator('#source')).to_have_value('');expect(page.locator('#create-preview')).to_be_hidden();expect(page.locator('#save')).to_be_hidden()
                page.locator('#prompt').fill('Blue spiral');page.get_by_role('button',name='Create animation',exact=True).click();expect(page.locator('#scene-title')).to_have_text('Revision from fixture');assert calls==['test','browser-fixture']
                transcript=page.get_by_role('log',name='AI interaction log')
                expect(transcript).to_be_visible();expect(transcript).to_contain_text('Blue spiral');expect(transcript).to_contain_text('Created “Revision from fixture”.')
                transcript.get_by_text('Model reply',exact=True).click();expect(transcript.locator('pre')).to_have_text(page.locator('#source').input_value())
                for width in (1231,390,320):
                    page.set_viewport_size({'width':width,'height':640});assert transcript.evaluate('e=>e.scrollHeight>e.clientHeight && e.scrollWidth<=e.clientWidth && e.getBoundingClientRect().right<=innerWidth');transcript.evaluate('e=>e.scrollTop=e.scrollHeight');assert transcript.evaluate('e=>e.scrollTop>0')
                page.set_viewport_size({'width':1231,'height':823});source=page.locator('#source');original=source.input_value()
                page.locator('#source-panel summary').click();source.fill('not a scene');expect(page.locator('#save')).to_be_disabled()
                source.fill(original.replace('Revision from fixture','Manual edit'));page.locator('#apply').click();expect(page.locator('#scene-title')).to_have_text('Manual edit')
                page.locator('#revision').select_option('0');page.locator('#restore').click();expect(source).to_have_value(original)
                with page.expect_download() as out: page.locator('#download-source').click()
                assert out.value.suggested_filename=='scene.lumatess.txt' and out.value.path().read_bytes()==original.encode('utf8')
                page.locator('#step').click();expect(page.locator('#count')).to_contain_text('02 / 08');page.locator('#play').click();expect(page.locator('#play')).to_have_text('Pause');page.locator('#play').click()
                page.locator('#save').click();expect(page.locator('#notice')).to_contain_text('Saved')
                page.locator('nav a[href="#library"]').click();expect(page.locator('.factory-card')).to_have_count(138)
                page.locator('#personal-view').click();expect(page.locator('#creations')).to_contain_text('Revision from fixture')
                page.locator('nav a[href="#create"]').click();expect(page.locator('#scene-title')).to_have_text('Revision from fixture');expect(page.locator('#create-preview')).to_be_visible()
                page.once('dialog',lambda d:d.dismiss());page.locator('#new-scene').click();expect(page.locator('#scene-title')).to_have_text('Revision from fixture')
                page.once('dialog',lambda d:d.accept());page.locator('#new-scene').click();expect(page.locator('#scene-title')).to_have_text('New animation');expect(page.locator('#source')).to_have_value('');expect(page.locator('#create-preview')).to_be_hidden()
                expect(transcript).not_to_contain_text('Blue spiral');expect(transcript).to_contain_text('No AI interactions yet.')
                page.locator('nav a[href="#library"]').click();page.get_by_role('button',name='Open Revision from fixture').click();expect(page.locator('#scene-title')).to_have_text('Revision from fixture');expect(page.locator('#revise')).to_have_text('Revise scene')
                # Reload the page, not just the tab: the scenes endpoint supplies the library.
                page.reload();page.locator('nav a[href="#library"]').click();page.locator('#personal-view').click()
                expect(page.get_by_role('button',name='Open Revision from fixture')).to_be_visible()
                assert not device_commands
                page.locator('nav a[href="#device"]').click();dev=page.locator('#device-tools');connect=dev.locator('article').filter(has=page.get_by_role('heading',name='Connect'));expect(connect.get_by_role('button',name='Save selected device')).to_have_count(0)
                expect(dev.get_by_text('Light control',exact=True)).to_have_count(0);saved=dev.locator('article.saved-devices');expect(saved.get_by_role('heading',name='Saved devices')).to_be_visible()
                dev.get_by_label('IP ADDRESS').fill('192.0.2.15');dev.get_by_role('button',name='Probe and select').click();item=saved.locator('.saved-device-row').filter(has_text='192.0.2.15');expect(item.locator('input')).to_have_value('QA cube')
                expect(item.locator('.saved-device-meta')).to_have_text(re.compile(r'192\.0\.2\.15.*Firmware v\.\s*2\.10.*02:00:00:00:00:15'))
                expect(dev).not_to_contain_text(re.compile(r'\btarget\b|Installed FW|Save name',re.I))
                item.locator('input').fill('Wrong name');item.locator('.saved-device-cancel').click();expect(item.locator('input')).to_have_value('QA cube')
                item.locator('input').fill('QA Office')
                page.once('dialog',lambda d:d.accept() if d.type=='confirm' and 'QA Office' in d.message else d.dismiss())
                item.locator('button').filter(has_text='✓').click()
                expect(item.locator('button').filter(has_text='✓')).to_be_hidden()
                page.wait_for_function("""() => JSON.parse(localStorage.getItem('tittleSavedDevices') || '[]').some(d=>d.name==='QA Office' && !d.customName)""")
                records=page.request.get(base+'/api/saved-tittles').json()['tittles'];assert any(d['ipAddress']=='192.0.2.15' and d['name']=='QA Office' for d in records)
                assert [r[0] for r in device_commands]==['/api/probe']
                footer=page.get_by_role('contentinfo'); github=footer.get_by_role('link',name='GitHub',exact=True)
                assert github.count()==1 and github.get_attribute('href')=='https://github.com/systemrok/lumatess'
                assert footer.get_by_role('link',name='Factory animation notice').count()==0
                assert page.request.get(base+'/factory-pack/NOTICE.txt').text().strip()=='Factory animations copyright 2016 SPIN-R Ltd.'
                assert page.locator('.brand img').evaluate('i=>i.complete && i.naturalWidth>0')
                for width,height in [(1231,823),(390,844),(320,640)]:
                    page.set_viewport_size({'width':width,'height':height})
                    for tab in ['control','library','device','settings','create']:
                        page.locator(f'nav a[href="#{tab}"]').click(); panel=page.locator('#'+tab);expect(panel).to_be_visible()
                        if tab=='library':
                            expect(page.locator('#personal-library')).to_be_visible();expect(page.locator('#creations')).to_contain_text('Revision from fixture')
                        if tab=='device': expect(page.locator('#device-tools')).not_to_be_empty()
                        if tab=='settings': expect(fields).to_be_enabled()
                        footer=page.locator('footer.app-footer');expect(github).to_be_visible()
                        assert footer.evaluate('f=>f.getBoundingClientRect().top>=document.querySelector("main").getBoundingClientRect().bottom-1'),(width,tab)
                        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth'),(width,tab)
                        for el in panel.locator('button:visible, input:visible, select:visible, summary:visible').all():
                            box=el.bounding_box();assert box and box['x']>=-1 and box['x']+box['width']<=width+1,(tab,box,width)
                        if args.captures and tab!='create' and width>=390:
                            args.captures.mkdir(parents=True,exist_ok=True);page.screenshot(path=args.captures/f'{tab}-{width}.png',full_page=True)
                page.locator('nav a[href="#settings"]').click();page.once('dialog',lambda d:d.accept());page.locator('#provider-reset').click();expect(page.locator('#settings-status')).to_contain_text('defaults restored')
                page.locator('nav a[href="#create"]').click();expect(page.locator('#revise')).to_be_disabled();expect(page.locator('#model-status')).to_contain_text('Open Settings');assert calls==['test','browser-fixture']
                expect(gate).to_be_visible();expect(bench).to_have_attribute('inert','')
                page.locator('nav a[href="#library"]').click();personal=page.locator('#personal-library')
                expect(personal.locator('.studio-play-target')).to_contain_text('QA Office');personal.get_by_role('button',name='Play on device: Revision from fixture').click()
                expect(personal.locator('.studio-play-status')).to_contain_text('acknowledged')
                assert device_commands[-1][1]=={'ip':'192.0.2.15','sceneId':'fixture-scene','revision':1}
                dialog = inspect_factory_details(page, frame_reads)
                assert len(device_commands)==2
                dialog.get_by_role('button',name='Play on device: Matrix Reloaded').click()
                expect(dialog.locator('.studio-play-status')).to_contain_text('acknowledged');assert device_commands[-1][1]=={'ip':'192.0.2.15','id':5305,'brightness':255}
                assert len(device_commands)==3 and not light_commands
                dialog.get_by_role('button',name='Close').click();page.locator('nav a[href="#control"]').click()
                expect(page).to_have_title('Lumatess · Control');expect(page.locator('#control-device')).to_contain_text('QA Office');status=page.locator('#control-status');rgb=page.locator('#control-color');intensity=page.locator('#header-brightness')
                with page.expect_response(lambda r:r.url.endswith('/api/light')): rgb.fill('#123456')
                expect(status).to_contain_text('acknowledged');assert light_commands==[('/api/light',{'ip':'192.0.2.15','red':18,'green':52,'blue':86,'intensity':255})]
                with page.expect_response(lambda r:r.url.endswith('/api/light')): intensity.press('ArrowLeft')
                assert light_commands[-1][1]['intensity']==254
                with page.expect_response(lambda r:r.url.endswith('/api/off')): page.locator('#control-off').click()
                with page.expect_response(lambda r:r.url.endswith('/api/light')): page.locator('#control-on').click()
                assert light_commands[-1][1]=={'ip':'192.0.2.15','red':18,'green':52,'blue':86,'intensity':254}
                with page.expect_response(lambda r:r.url.endswith('/api/light')): page.locator('#lamp-wheel').press('ArrowRight')
                page.get_by_role('tab',name='Animation',exact=True).click()
                picker=page.locator('#control-animation');picker.select_option(label='Matrix Reloaded');assert len(device_commands)==3
                with page.expect_response(lambda r:r.url.endswith('/api/studio/device/play')): page.locator('#control-play').click()
                expect(status).to_contain_text('acknowledged');assert device_commands[-1][1]=={'ip':'192.0.2.15','id':5305,'brightness':255}
                picker.select_option(label='Revision from fixture');assert len(device_commands)==4
                with page.expect_response(lambda r:r.url.endswith('/api/studio/device/play')): page.locator('#control-play').click()
                assert device_commands[-1][1]=={'ip':'192.0.2.15','sceneId':'fixture-scene','revision':1}
                assert len(light_commands)==5 and len(device_commands)==5 and calls==['test','browser-fixture']
                page.locator('nav a[href="#device"]').click();remove=item.get_by_role('button',name=re.compile('Remove saved device.*QA Office'))
                for width in (1231,390,320):
                    page.set_viewport_size({'width':width,'height':823});box=item.bounding_box();x=remove.bounding_box();assert x and box and 0<=box['x']+box['width']-x['x']-x['width']<=10 and 0<=x['y']-box['y']<=10
                page.once('dialog',lambda d:d.dismiss());remove.click();expect(item).to_be_visible();assert page.request.get(base+'/api/saved-tittles').json()['tittles']
                page.once('dialog',lambda d:d.accept());remove.click();expect(item).to_have_count(0);assert page.request.get(base+'/api/saved-tittles').json()['tittles']==[]
                assert not any(d['ipAddress']=='192.0.2.15' for d in page.evaluate("JSON.parse(localStorage.getItem('tittleSavedDevices') || '[]')"))
                page.locator('nav a[href="#control"]').click();expect(page.locator('#control-on')).to_be_disabled();page.goto(base+'/#device');page.reload();expect(saved).to_contain_text('No saved devices');assert len(device_commands)==5 and len(light_commands)==5
                with page.expect_request(lambda req:req.url.endswith('/api/scan')): dev.get_by_role('button',name='Discover').click()
                page.locator('nav a[href="#control"]').click();expect(page.locator('#control-on')).to_be_disabled();assert len(scan_requests)==1
                scan_requests[0].fulfill(json={'ok':True,'devices':[{'name':'QA cube','ipAddress':'192.0.2.15','macAddress':'02:00:00:00:00:15'}]})
                page.locator('nav a[href="#device"]').click();expect(item.get_by_role('button',name=re.compile('Use device'))).to_be_enabled()
                page.locator('nav a[href="#control"]').click();expect(page.locator('#control-on')).to_be_disabled()
                assert len(light_commands)==5 and len(device_commands)==5
                if args.captures:
                    brand=context.new_page();brand.set_viewport_size({'width':900,'height':400})
                    brand.goto(base); brand.wait_for_function("() => document.querySelector('.brand img')?.naturalWidth>0", timeout=5000);brand.locator('.brand').screenshot(path=args.captures/'lumatess-wordmark.png');brand.close()
                context.close();browser.close();assert not errors,errors
                print('PASS: Create gate, explicit model test before save, revision and reset, Factory + My scenes playback via intercepted device requests without a model; 138 Factory cards, filter, motion and frame data, scene source download and reload; 5 tabs including default Control, instant color/intensity, On/Off, Random and animation playback at 1231/390/320px, zero browser errors.')
        finally:
            upstream.shutdown();server.terminate()
            try:server.wait(timeout=4)
            except subprocess.TimeoutExpired:server.kill();server.wait(timeout=3)
if __name__=='__main__':main()
