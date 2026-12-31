"""Source-only: in-memory Original, loopback mode read, and intercepted browser bridge."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class PlaybackLog(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        sdk = Path(os.getenv('ANDROID_HOME') or os.getenv('ANDROID_SDK_ROOT') or
                   Path.home()/'AppData/Local/Android/Sdk')/'platforms/android-35/android.jar'
        layout = Path(os.getenv('WEATHER_LAYOUTLIB') or
                      Path.home()/'AppData/Local/Programs/Android Studio/plugins/design-tools/lib/layoutlib.jar')
        tmp = tempfile.TemporaryDirectory(dir=os.getenv('TMPDIR'))
        cls.addClassCleanup(tmp.cleanup)
        cls.out = tmp.name
        cls.java = ['java', '-ea', '-cp', os.pathsep.join((cls.out, str(layout)))]
        subprocess.run(['javac', '--release', '8', '-Xlint:-options', '-encoding', 'UTF-8',
                        '-cp', str(sdk), '-sourcepath', 'src', '-d', cls.out, 'tests/PinnedWireTest.java',
                        'tests/CurrentModeTest.java', 'tests/OriginalPlayerTest.java', 'tests/PlaybackLogTest.java'],
                       cwd=ROOT, check=True, timeout=30)

    def test_native(self):
        for fixture in ('PlaybackLogTest', 'CurrentModeTest', 'PinnedWireTest'):
            subprocess.run([*self.java, 'local.lumatess.preview.'+fixture, self.out,
                            ROOT.parents[1]/'app/resources/originals'], check=True, timeout=20)

    def pinned_scripts(self, cases):
        lines = []
        for route, body, status, data, header in cases:
            if isinstance(header, dict):
                header = 'x-Lumatess-playback: '+json.dumps(header)+'\r\n'
            lines.append(json.dumps([route, json.dumps(body, separators=(',', ':')), status, json.dumps(data), header]))
        result = subprocess.run([*self.java, 'local.lumatess.preview.PlaybackLogTest', 'hosted'],
                                input='\n'.join(lines), text=True, stdout=subprocess.PIPE, check=True, timeout=10)
        self.assertNotIn('PRIVATE', result.stdout)
        scripts = result.stdout.splitlines()
        self.assertEqual(len(scripts), len(cases))
        return scripts

    def test_pinned_header_is_identity_only(self):
        probe = dict(kind='Music', id=0xffffffff, version=255, probe=True)
        header = 'X-Lumatess-Playback: '+json.dumps(probe)+'\r\n'
        invalid = ['', header*2, 'X-Lumatess-Playback: {\r\n', dict(probe, extra='x'*256),
                   header.replace('{', '{"id":1,'), header.replace('}', '}{}'),
                   dict(probe, kind='PRIVATE'), dict(probe, probe='true'), dict(probe, id='1'),
                   dict(probe, id=-1), dict(probe, id=0x100000000), dict(probe, id=1.5),
                   dict(probe, version=256), dict(probe, version=True)]
        body = dict(ip='10.77.0.91', includeCurrentMode=True)
        data = dict(ok=True, device=dict(ipAddress=body['ip'], currentMode='Music'))
        cases = [('probe', body, 200, data, value) for value in invalid]
        cases += [('probe', body, 409, dict(ok=False), probe), ('off', {}, 200, {}, probe),
                  ('studio/modes/start', {}, 200, {}, probe), ('studio/device/play', {}, 409, {},
                   dict(kind='Animation', id=0, version=1, originalSlug='magnetic-sand'))]
        for script in self.pinned_scripts(cases):
            self.assertTrue(script.endswith(',null)'), script)
        # No arbitrary strings, diagnostic bytes, transport records or probe acknowledgements.
        extra = dict(probe, outcome='uploaded', originalSlug='PRIVATE', probeReplyHex='PRIVATE', nested={'token':'PRIVATE'})
        script, = self.pinned_scripts([('probe', body, 200, data, extra)])
        self.assertEqual(json.loads(script.rsplit('),', 1)[1][:-1]), probe)

    def test_hosted_playback_without_hex(self):
        from playwright.sync_api import sync_playwright
        ip = '10.77.0.91'
        key = dict(kind='Animation', id=0x4c4f0101, version=9)  # hosted allocator can use another bank
        selected = dict(ok=True, device=dict(ipAddress=ip, currentMode='Animation'))
        failed = dict(ok=False, code='data_required')
        cases = [
            ('probe', dict(ip=ip, includeCurrentMode=True), 200, selected, dict(key, probe=True)),
            ('studio/device/play', dict(ip=ip, originalSlug='magnetic-sand'), 409, failed,
             dict(key, originalSlug='magnetic-sand')),
            ('studio/modes/start', dict(ip=ip, preset='lifting'), 200, dict(ok=True, modeAckVerified=True),
             dict(kind='Clock', id=5390, version=6, outcome='mode-ack')),
            ('probe', dict(ip=ip, includeCurrentMode=True), 200,
             dict(ok=True, device=dict(ipAddress=ip, currentMode='Music')),
             dict(kind='Music', id=2251, version=5, probe=True)),
        ]
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'))
            for pinned in (False, True):
                with self.subTest(pinned=pinned):
                    page = browser.new_page(service_workers='block')
                    base = 'https://lan-fixture.lumatess.invalid/' if pinned else 'https://hosted.invalid/subpath/'
                    requests = []

                    def intercept(route):
                        req = route.request
                        if req.url == base+'studio.html':
                            return route.fulfill(body='<html data-help-edition="android"><div id="device"></div></html>',
                                                 content_type='text/html')
                        for module in ('local-logs.js', 'mode-log-fields.js'):
                            if req.url == base+module:
                                return route.fulfill(path=ROOT.parents[1]/'app/public'/module, content_type='text/javascript')
                        if not pinned and req.url.startswith(base+'api/'):
                            _, _, status, data, identity = cases[len(requests)]
                            requests.append([req.method, req.url[len(base+'api/'):], req.post_data_json,
                                             [h for h in req.headers if h.startswith('x-lumatess-')]])
                            return route.fulfill(status=status, json=data, headers={'X-Lumatess-Playback':json.dumps(identity)})
                        return route.abort()

                    page.route('**/*', intercept)
                    page.goto(base+'studio.html')
                    if pinned:
                        scripts = self.pinned_scripts(cases)
                        page.evaluate("() => { window.replies=["+','.join('()=>'+s for s in scripts)+"]; }")
                        page.evaluate("""()=>{
                          window.calls=[];
                          window.LumatessLanServer={authority:()=>'lan.home.arpa:81',request(id,method,route,body,opt){
                            calls.push([method,route,JSON.parse(body),opt]);
                            replies[id-1]();
                          }};
                        }""")
                    page.add_script_tag(path=ROOT/'studio/android.js')
                    page.evaluate("""async()=>{
                      document.execCommand=()=>{window.copied=document.querySelector('textarea').value;return true};
                      (await import('./local-logs.js')).installLocalLogs(document);
                    }""")
                    page.get_by_role('button', name='Logs').click(timeout=2000)
                    self.assertEqual(page.get_by_role('dialog',name='Logs').get_by_role('checkbox').count(),0)
                    for op, body, status, data, identity in cases:
                        result = page.evaluate("""async ([op,body])=>{
                          const r=await fetch('api/'+op,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
                          return [r.status,await r.json(),r.logPlayback??JSON.parse(r.headers.get('X-Lumatess-Playback')),
                                  Object.keys(r).includes('logPlayback'),r.headers.get('X-Lumatess-Transport')];
                        }""", [op, body])
                        self.assertEqual(result, [status, data, identity, False, None])
                    self.assertEqual(page.evaluate('calls') if pinned else requests,
                                     [['POST', op, body, '' if pinned else []] for op, body, *_ in cases])
                    text = page.get_by_role('textbox').input_value()
                    self.assertIn('#0001 | Animation | Unknown animation | ID: 1280246017 | v9', text)
                    self.assertIn('#0002 | Animation | Magnetic Sand | ID: 1280246017 | v9 | HTTP error | 409', text)
                    self.assertIn('#0003 | Clock | Lifting | ID: 5390 | v6', text)
                    self.assertIn('#0004 | Music | Sparks | ID: 2251 | v5', text)
                    self.assertNotIn('Reply:', text)
                    page.get_by_role('button', name='Copy log').click(timeout=2000)
                    self.assertEqual(page.evaluate('window.copied'), text)
                    page.close()
            browser.close()

    def test_new_identity_copyable_log(self):
        from playwright.sync_api import sync_playwright
        base = 'https://offline.lumatess.invalid/'
        def intercept(route):
            if route.request.url == base+'studio.html':
                return route.fulfill(body='<html data-help-edition="android"><div id="device"></div></html>', content_type='text/html')
            for module in ('local-logs.js', 'mode-log-fields.js'):
                if route.request.url == base+module:
                    return route.fulfill(path=ROOT.parents[1]/'app/public'/module, content_type='text/javascript')
            return route.abort()
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'))
            page = browser.new_page(service_workers='block')
            page.route('**/*', intercept)
            page.goto(base+'studio.html')
            page.evaluate("""()=>{
              localStorage.setItem('android.prefsImported.v1','1');
              window.AndroidStudio={request(id,op){
                window.androidReply(id,op==='probe'?{ok:true,controlSelection:'PRIVATE',device:{ipAddress:'192.0.2.1'}}:
                  {ok:false,code:'cube_identity',status:409,factoryOutcome:'not-sent',originalReason:window.reason,error:'PRIVATE'});
              }};
              document.execCommand=()=>{window.copied=document.querySelector('textarea').value;return true};
            }""")
            page.add_script_tag(path=ROOT/'studio/android.js')
            page.evaluate("""async()=>{
              (await import('./local-logs.js')).installLocalLogs(document);
              const send=(op,b)=>fetch('api/'+op,{method:'POST',body:JSON.stringify({ip:'192.0.2.1',...b})});
              await send('probe',{});
              for(const [originalSlug,reason] of [['spiral-comet','MISSING_PIN'],['droplight','IDENTITY_UNAVAILABLE'],
                ['magnetic-sand','IDENTITY_MISMATCH'],['droplight','PRIVATE']]){
                window.reason=reason;await send('studio/device/play',{originalSlug,brightness:32});
              }
            }""")
            page.get_by_role('button', name='Logs').click(timeout=2000)
            page.get_by_role('button', name='Copy log').click(timeout=2000)
            copied = page.evaluate('window.copied')
            self.assertEqual(copied, page.get_by_role('textbox').input_value())
            for title, reason in [('Spiral Comet','No verified identity at selection'), ('Droplight','Identity unavailable'),
                                  ('Magnetic Sand','Identity mismatch')]:
                self.assertIn(f'{title} | New | Adapter error | 409 | Not sent | {reason} | Native status 409', copied)
            self.assertIn('Droplight | New | Adapter error | 409 | Not sent | Native status 409', copied)
            self.assertNotIn('PRIVATE', copied)
            browser.close()

    def test_inventory_log_reason_allowlist(self):
        # Viewer only: no native setup Activity, wizard or setup handoff.
        from playwright.sync_api import sync_playwright
        base='https://offline.lumatess.invalid/'
        def intercept(route):
            if route.request.url == base+'studio.html':
                return route.fulfill(body='<html data-help-edition="android" data-android-standalone="true"><div id="device"></div></html>',content_type='text/html')
            for module in ('local-logs.js','mode-log-fields.js'):
                if route.request.url==base+module:
                    return route.fulfill(path=ROOT.parents[1]/'app/public'/module,content_type='text/javascript')
            return route.abort()
        with sync_playwright() as pw:
            browser=pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'))
            page=browser.new_page(service_workers='block');page.route('**/*',intercept);page.goto(base+'studio.html')
            page.evaluate("""async()=>{
              const logs=(await import('./local-logs.js')).installLocalLogs(document);
              document.execCommand=()=>{window.copied=document.querySelector('textarea').value;return true};
              for(const value of ['INVENTORY_CONFLICT','INVENTORY_FULL','INVENTORY_READ','INVENTORY_WRITE','INVENTORY_READBACK',
                'PRIVATE','__proto__',['INVENTORY_WRITE'],{detail:'PRIVATE'}])logs.setupSaveFailure?.(value);
            }""")
            page.get_by_role('button',name='Logs').click(timeout=2000)
            page.get_by_role('button',name='Copy log').click(timeout=2000)
            copied=page.evaluate('window.copied')
            self.assertEqual(copied.count('Setup | Save detail | '),5)
            for stage in ['CONFLICT','FULL','READ','WRITE','READBACK']:
                self.assertIn('Setup | Save detail | INVENTORY_'+stage,copied)
            self.assertNotIn('PRIVATE',copied);self.assertNotIn('__proto__',copied)
            browser.close()

    def test_hosted_passthrough(self):
        from playwright.sync_api import sync_playwright
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'))
            for pinned in (False, True):
                page = browser.new_page(service_workers='block')
                url = 'https://hosted.invalid/subpath/studio.html'
                page.route('**/*', lambda route: route.fulfill(body='<html></html>', content_type='text/html')
                           if route.request.url == url else route.abort())
                page.goto(url)
                page.evaluate("""pinned=>{
                  window.calls=[];
                  if(pinned)window.LumatessLanServer={authority:()=>'example.invalid',request(id,...args){
                    calls.push(args);window.lumatessLanReply(id,200,{ok:true},window.metadata);
                  }};
                  window.fetch=(url,opts)=>{
                    calls.push([url,opts.headers]);
                    return new Response('{"ok":true}',{headers:{'X-Lumatess-Playback':'{"kind":"Clock","id":7,"version":2,"probe":true}'}});
                  };
                }""", pinned)
                page.add_script_tag(path=ROOT/'studio/android.js')
                result = page.evaluate("""async()=>{
                  const r=await fetch('api/probe',{method:'POST',body:'{"includeCurrentMode":true}',headers:{'X-Lumatess-Transport':'1'}});
                  return [calls,await r.json(),r.logPlayback??JSON.parse(r.headers.get('X-Lumatess-Playback'))];
                }""")
                if pinned:
                    self.assertEqual(result, [[['POST', 'probe', '{"includeCurrentMode":true}', '']], {'ok': True}, None])
                    result = page.evaluate("""async()=>{
                      window.metadata={kind:'Music',id:2251,version:5,probe:true,secret:'PRIVATE',probeReplyHex:'abcd'};
                      const r=await fetch('api/probe',{method:'POST',body:'{"includeCurrentMode":true}',headers:{'X-Lumatess-Probe-Reply':'1'}});
                      return [calls[1],await r.json(),r.logPlayback];
                    }""")
                    self.assertEqual(result, [['POST', 'probe', '{"includeCurrentMode":true}', '1'], {'ok': True},
                                              dict(kind='Music', id=2251, version=5, probe=True)])
                else:
                    self.assertEqual(result, [[['api/probe', {'X-Lumatess-Transport': '1'}]], {'ok': True},
                                              dict(kind='Clock', id=7, version=2, probe=True)])
                page.close()
            browser.close()

    def test_adapter(self):
        from playwright.sync_api import sync_playwright
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'))
            page = browser.new_page(service_workers='block')
            origin = 'https://offline.lumatess.invalid/studio.html'
            page.route('**/*', lambda route: route.fulfill(body='<html></html>', content_type='text/html')
                       if route.request.url == origin else route.abort())
            page.goto(origin)
            page.evaluate("""() => {
              localStorage.setItem('android.prefsImported.v1','1');
              window.calls=[];
              window.AndroidStudio={request(id,op,raw){
                calls.push([op,JSON.parse(raw)]);window.androidReply(id,reply,metadata);
              }};
              window.post=async ([op,body,result,diagnostic])=>{
                window.reply=result;window.metadata=diagnostic;
                const response=await fetch('api/'+op,{method:'POST',body:JSON.stringify(body)});
                return [response.status,await response.json(),response.logPlayback??null,
                        Object.keys(response).includes('logPlayback')];
              };
            }""")
            page.add_script_tag(path=ROOT/'studio/android.js')
            ip = '10.77.0.91'
            probe = dict(ip=ip, includeCurrentMode=True)
            device = dict(ipAddress=ip, currentMode='Music')
            selected = dict(device=device, controlSelection='proof')
            record = dict(kind='Music', id=0xfe12ab34, version=250)
            post = lambda *args: page.evaluate('args=>post(args)', list(args))
            probe_result = post('probe', probe, selected, dict(record, raw='private', outcome='uploaded'))
            self.assertEqual(probe_result, [200, selected, dict(record,probe=True), False])
            self.assertEqual(page.evaluate('calls'), [['probe', probe]])  # no raw-hex flag
            known = dict(kind='Animation', id=0x4c4f0001, version=2, originalSlug='magnetic-sand')
            current = dict(device=dict(ipAddress=ip,currentMode='Animation'),controlSelection='proof')
            self.assertEqual(post('probe',probe,current,known)[2],dict(known,probe=True))
            self.assertNotIn('originalSlug',post('probe',probe,current,dict(known,originalSlug='SECRET'))[2])
            post('saved-tittles', probe_result[1]['device'], {}, None)
            self.assertEqual(page.evaluate('JSON.parse(localStorage.tittleSavedDevices)'), [dict(device, name='Tittle @ '+ip, macAddress='')])
            play = 'studio/device/play'
            body = dict(ip=ip, originalSlug='magnetic-sand', brightness=100)
            assigned = dict(kind='Animation', id=0x4c4f0001, version=2)
            identity = dict(assigned, originalSlug=body['originalSlug'])
            for outcome in ('uploaded', 'selected-cached', 'unexpected'):
                result = dict(ok=True, kind='scene', originalSlug=body['originalSlug'], outcome=outcome)
                expected = identity if outcome=='unexpected' else dict(identity, outcome=outcome)
                self.assertEqual(post(play, body, result, dict(assigned, token='private')),
                                 [200, result, expected, False])
            failure = dict(ok=False, code='data_required', factoryOutcome='sent-unverified')
            self.assertEqual(post(play, body, failure, dict(assigned, outcome='uploaded')),
                             [409, failure, identity, False])
            self.assertEqual(page.evaluate('calls.slice(3)'), [[play, dict(body, selection='proof')]]*4)
            for bad in (None, {}, record, dict(assigned, id='1'), dict(assigned, version=True),
                        dict(assigned, id=-1), dict(assigned, version=256), dict(assigned, id=1.5)):
                self.assertEqual(post(play, body, failure, bad), [409, failure, None, False])
            for conflict in (dict(id=2369), dict(id=0x4c4f0002), dict(id=0x4c4f0101), dict(version=0),
                             dict(originalSlug='spiral-comet'), dict(probe=True)):
                for result in (failure, dict(ok=True, kind='scene', originalSlug='magnetic-sand', outcome='uploaded')):
                    self.assertIsNone(post(play, body, result, dict(assigned, **conflict))[2])
            for conflict in (dict(originalSlug='neon-relay'), dict(id=2369), dict(version=1), dict(kind='factory')):
                self.assertIsNone(post(play, body, dict(failure, **conflict), assigned)[2])
            # Exercise the adapter with every actual Android assignment, including gaps for retired IDs.
            manifest = ROOT.parents[1]/'app/resources/originals/manifest.json'
            slugs = [row['slug'] for row in json.loads(manifest.read_bytes())['animations']]
            lanes = json.loads(subprocess.check_output([*self.java, 'local.lumatess.preview.PlaybackLogTest',
                                                       'lanes', self.out, *slugs], timeout=10))
            for slug, slot in lanes.items():
                key = dict(assigned, id=slot)
                self.assertEqual(post(play, dict(body, originalSlug=slug), failure, key)[2], dict(key, originalSlug=slug))
                self.assertEqual(post('probe', probe, current, dict(key, originalSlug=slug))[2],
                                 dict(key, probe=True, originalSlug=slug))
                # A lane alone, or a recognized but conflicting slug, is not confirmation.
                self.assertEqual(post('probe', probe, current, key)[2], dict(key, probe=True))
                other = 'magnetic-sand' if slug!='magnetic-sand' else 'droplight'
                self.assertEqual(post('probe', probe, current, dict(key, originalSlug=other))[2], dict(key, probe=True))
            for retired in (0x4c4f0006, 0x4c4f0007, 0x4c4f0008):
                self.assertIsNone(post(play, body, failure, dict(assigned, id=retired))[2])
            self.assertEqual(post('probe', probe, current, dict(known, version=0))[2], dict(assigned, probe=True, version=0))
            self.assertIsNone(post(play, dict(ip=ip, id=1), failure, assigned)[2])
            self.assertIsNone(post(play, body, dict(ok=True, originalSlug='other'), assigned)[2])
            self.assertIsNone(post('off', dict(ip=ip), dict(ok=True), assigned)[2])
            self.assertIsNone(post('probe', probe, selected, assigned)[2])
            self.assertIsNone(post('probe', dict(ip=ip), selected, record)[2])
            self.assertIsNone(post('probe', probe, dict(selected, ok=False), record)[2])
            self.assertIsNone(post('probe', probe, selected, dict(record, id=0x100000000))[2])
            # A diagnostics-only property failure must not lose the response or trigger a retry.
            page.evaluate("""() => {
              const define=Object.defineProperty;
              Object.defineProperty=(obj,key,desc)=>{
                if(key==='logPlayback')throw Error('cannot annotate');
                return define(obj,key,desc);
              };
            }""")
            self.assertEqual(post('probe', probe, selected, record), [200, selected, None, False])
            browser.close()


if __name__ == '__main__':
    unittest.main()