"""Offline Chromium → shipped Studio UI → actual desktop route → simulated cube. No LAN."""
import json, os, subprocess, tempfile, unittest
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / 'app/public'
PREVIEWS = {'preset-previews/'+name for name in json.loads((ROOT/'tools/preset-previews.json').read_bytes())}
ORIGIN = 'http://127.0.0.1:45177/'
IP = '192.168.42.31'

class DesktopEffects(unittest.TestCase):
    def test_cached_mode_selections(self):
        with tempfile.TemporaryDirectory() as data, subprocess.Popen(
            ['node','test/fixtures/desktop-modes-stdio.mjs',data], cwd=ROOT,
            stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,encoding='utf8') as node, sync_playwright() as pw:
            try:
                def call(**params):
                    node.stdin.write(json.dumps(params)+'\n'); node.stdin.flush()
                    return json.loads(node.stdout.readline())
                browser = pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE') or pw.chromium.executable_path,
                    args=['--disable-background-networking','--no-proxy-server'])
                page = browser.new_page(service_workers='block',timezone_id='UTC')
                page.clock.set_fixed_time('2028-02-29T23:58:59Z')
                errors=[]; blocked=[]; page.on('pageerror', lambda e: errors.append(str(e)))
                hold_probe=False; held=[]
                def serve(route):
                    req=route.request
                    if req.url.startswith(ORIGIN):
                        name=req.url[len(ORIGIN):]
                        if name=='api/probe' and hold_probe:
                            held.append(route); return
                        if name=='api/interfaces': return route.fulfill(json={'ok':True,'interfaces':[]})
                        if name.startswith('api/'):
                            response=call(url='/'+name,method=req.method,body=req.post_data_json if req.post_data else None)['reply']
                            if response: return route.fulfill(status=response[0],json=response[1])
                        elif req.method=='GET' and (name in PREVIEWS or '/' not in name) and (PUBLIC/(name or 'studio.html')).is_file():
                            return route.fulfill(path=PUBLIC/(name or 'studio.html'))
                    blocked.append(req.url); route.abort()
                page.route('**/*',serve);page.goto(ORIGIN)
                tab=lambda name:page.get_by_role('tab',name=name,exact=True).click()
                tile=lambda name:page.get_by_role('button',name=name,exact=True)
                status=page.locator('#power-status')
                for mode,group,names in [
                    ('Clock','face',['Lifting','Motion','Sand(min)','Sand','Analog','Digital','Rotation']),
                    ('Music','effect',['Glow','Illusion','Block','Ripple','Soundtrack','Sparks','Color Spectrum','Spectrum','Column','Heartbeat','Seesaw','Box'])]:
                    tab(mode); buttons=page.locator('#control-'+group+' button');expect(buttons).to_have_count(len(names))
                    for b,name in zip(buttons.all(),names):
                        expect(b).to_have_accessible_name(name);expect(b).to_be_disabled()
                        expect(b.locator('.factory-image')).to_have_count(1)
                    expect(page.locator('#control-'+group+' .factory-card[aria-pressed="true"]')).to_have_count(1)
                    for width in (640,1220):
                        page.set_viewport_size({'width':width,'height':850});self.assertTrue(page.evaluate('document.documentElement.scrollWidth<=innerWidth'))
                expect(tile('Glow')).to_be_disabled();expect(page.locator('#control-music-hint')).to_contain_text('device')
                self.assertEqual(call()['wire'],[])
                def select(address=IP):
                    page.get_by_role('tab',name='Settings',exact=True).click();page.get_by_label('IP ADDRESS').fill(address)
                    tile('Probe and select').click();expect(page.get_by_role('combobox',name='Device',exact=True)).to_have_value(address)
                    page.get_by_role('tab',name='Lamp',exact=True).click()
                select();tab('Clock');page.locator('#header-brightness').fill('44');tile('Digital').click()
                expect(status).to_contain_text('acknowledged');page.locator('#header-brightness').fill('12');expect(tile('Digital')).to_be_enabled();tab('Music');page.locator('#header-brightness').fill('44');expect(tile('Glow')).to_be_enabled();page.locator('#control-sensitivity').fill('53');tile('Glow').click()
                expect(status).to_contain_text('acknowledged');self.assertEqual(call()['wire'],[
                    [IP,9999,'6001000d0a'],[IP,9999,'34173a3b00000ecd2c041c021d00000000000d0a'],
                    [IP,9999,'6001000d0a'],[IP,9999,'34173a3b00000ecd0c041c021d00000000000d0a'],
                    [IP,9999,'6001000d0a'],[IP,9999,'34173a3b00000ecd2c041c021d00000000000d0a'],
                    [IP,9999,'6001000d0a'],[IP,9999,'41000016342c350600000000000d0a']])
                # R3: a committed Music tile owns both independent sliders. Check the real
                # route and its simulated status/selection bytes, not just text in the UI.
                for slider,value,level,sens in [('music-level','62',62,53),('sensitivity','45',62,45)]:
                    before_wire=call()['wire']
                    with page.expect_response('**/api/studio/modes/start') as pending:
                        page.locator('#header-brightness' if slider=='music-level' else '#control-'+slider).fill(value)
                    response=pending.value; body=response.request.post_data_json
                    self.assertEqual((body['ip'],body['preset'],body['intensity'],body['sensitivity']),(IP,'glow',level,sens))
                    self.assertTrue(response.ok and response.json()['modeAckVerified']);expect(tile('Glow')).to_be_enabled()
                    self.assertEqual(call()['wire'],before_wire+[[IP,9999,'6001000d0a'],[IP,9999,f'4100001634{level:02x}{sens:02x}0600000000000d0a']])
                call(state={'reply':'missing'});tile('Box').click();expect(status).to_contain_text('not cached');expect(tile('Box')).to_be_disabled()
                call(state={'reply':'unknown'});tile('Ripple').click();expect(status).to_contain_text('unverified');expect(status).not_to_contain_text('not cached')
                before=call()['wire'];self.assertEqual(len(before),16)
                call(state={'mac':'02:00:00:00:42:32','reply':'ack'});tile('Sparks').click();expect(status).to_contain_text('acknowledged')
                self.assertEqual([(w[0],w[2][:2]) for w in call()['wire'][len(before):]],[(IP,'60'),(IP,'41')])
                # A different actual probe has no inherited cache-miss and cannot borrow the earlier token.
                second='192.168.42.32';select(second);tab('Music');expect(tile('Box')).to_be_enabled()
                # Navigating back while a new probe is pending must not revive the previous target.
                hold_probe=True;page.get_by_role('tab',name='Settings',exact=True).click();page.get_by_label('IP ADDRESS').fill('192.168.42.33');tile('Probe and select').click()
                page.get_by_role('tab',name='Lamp',exact=True).click();tab('Music');expect(tile('Box')).to_be_disabled()
                self.assertEqual(len(held),1);held.pop().fulfill(status=502,json={'error':'Probe failed.'});hold_probe=False
                call(state={'mac':None});select(second);before=call()['wire']
                for mode,name,opcode in [('Clock','Digital','34'),('Music','Box','41')]:
                    tab(mode);expect(tile(name)).to_be_enabled()
                    expect(page.locator('#control-'+mode.lower()+'-hint')).not_to_contain_text('MAC')
                    expect(page.locator('main')).not_to_contain_text('Nothing will be installed.')
                    self.assertEqual(call()['wire'],before)
                    with page.expect_request('**/api/studio/modes/start') as request: tile(name).click()
                    self.assertTrue(request.value.post_data_json['selection']);expect(status).to_contain_text('acknowledged')
                    after=call()['wire'];self.assertEqual([(w[0],w[2][:2]) for w in after[len(before):]],[(second,'60'),(second,opcode)]);before=after
                self.assertFalse(errors,errors);self.assertFalse(blocked,blocked);browser.close()
            finally:
                node.stdin.close()

if __name__=='__main__': unittest.main()
