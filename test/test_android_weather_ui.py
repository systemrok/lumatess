"""Mount the source Android shell with intercepted native operations. Never build an APK."""
import hashlib
import json
import mimetypes
import os
import subprocess
import sys
import unittest
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
ANDROID = ROOT / 'platforms/android-test'
RESOURCES = ROOT / 'app/resources'
sys.path.insert(0, str(ANDROID))
import studio_assets as assets


class WeatherInventory(unittest.TestCase):
    def test_local_logs_source_closure_no_hosted_diagnostics(self):
        shell=assets.public_bytes('studio.js')
        self.assertNotIn(b'hosted-logs.js',shell)
        self.assertNotIn('hosted-logs.js',assets.PUBLIC)
        for name in ('local-logs.js','mode-log-fields.js'):
            self.assertIn(name,assets.PUBLIC)
            self.assertEqual(assets.public_bytes(name),(ROOT/'app/public'/name).read_bytes())
        html=assets.public_bytes('studio.html'); self.assertIn(b"script-src 'self'",html)
        self.assertNotIn(b'setup-wizard.js',html)

    def test_shared_module_and_native_city_directory(self):
        self.assertIn('studio-weather.js', assets.PUBLIC)
        self.assertEqual(assets.public_bytes('studio-weather.js'), (ROOT/'app/public/studio-weather.js').read_bytes())
        self.assertIn('weather/cities.idx', assets.RESOURCES)
        self.assertNotIn('weather/cities.gz', assets.RESOURCES)
        self.assertEqual(hashlib.sha256((RESOURCES/'weather/cities.idx').read_bytes()).hexdigest(),
                         '8ebf26d4dd319478bae3bc635051514d064ffade9ad87c836c30ba0815f9f0d8')


class AndroidWeather(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        pw = sync_playwright().start(); cls.addClassCleanup(pw.stop)
        cls.browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE') or pw.chromium.executable_path)
        cls.addClassCleanup(cls.browser.close)
        # The Activity maps URLs to gallery members. Resolve those member names independently
        # from the two catalogues, not by falling back to a file at the requested URL.
        cls.mapping, cls.gallery = assets.mappings(), {}
        for kind, folder in [('factory','factory-pack'), ('originals','originals')]:
            for row in json.loads((RESOURCES/folder/'manifest.json').read_bytes())['animations']:
                key = row['id'] if kind == 'factory' else row['slug']
                for typ in ('poster', 'motion'):
                    if digest := row.get(typ+'Sha256'):
                        file = row[typ] if kind == 'factory' else f'{key}/{typ}.webp'
                        cls.gallery[f'gallery/{kind}/{key}-{typ}.webp'] = (RESOURCES/folder/file, digest)

    def mount(self, fragment='', hosted=False):
        base = 'https://fixture.test/lumatess/' if hosted else 'https://offline.lumatess.invalid/'
        ctx = self.browser.new_context(viewport={'width':390,'height':844},has_touch=True,service_workers='block')
        self.addCleanup(ctx.close); self.issues = []; self.calls = []; self.addCleanup(self.assertEqual,self.issues,[])
        p = ctx.new_page(); p.on('pageerror',lambda error:self.issues.append(str(error)))
        def intercept(route):
            url = route.request.url; name = url.removeprefix(base)
            if hosted and url.startswith(base+'api/'):
                op=name.removeprefix('api/'); self.calls.append((op,route.request.post_data_json))
                if op=='studio/modes': return route.fulfill(json={'presets':[]})
                if op=='saved-tittles': return route.fulfill(json={'tittles':[]})
                if op in self.native_results: return route.fulfill(json=self.native_results[op])
                self.issues.append(op); return route.abort()
            if url.startswith(base) and route.request.method == 'GET':
                if name in assets.PUBLIC: data = assets.public_bytes(name)
                elif name in assets.EXTRAS: data = (ANDROID/'studio'/name).read_bytes()
                elif name in ('factory-pack/manifest.json','originals/manifest.json'): data = (RESOURCES/name).read_bytes()
                elif self.mapping.get(name.partition('?')[0]) in self.gallery:
                    # The WebView maps the path (not its ?v= digest) to an asset.
                    path,sep,query = name.partition('?')
                    file, digest = self.gallery[self.mapping[path]]; data = file.read_bytes()
                    if sep: self.assertEqual(query,'v='+digest)
                    name = path
                    self.assertEqual(hashlib.sha256(data).hexdigest(),digest)
                else: data = None
                if data is not None:
                    return route.fulfill(body=data,content_type='text/javascript' if name.endswith('.js') else mimetypes.guess_type(name)[0])
            self.issues.append(url); route.abort()
        ctx.route('**/*',intercept)
        if not hosted:
            p.expose_function('bridgeFixture',self.reply)
            p.add_init_script("""window.AndroidStudio={legacy:()=>JSON.stringify({names:{}}), modeCatalog:()=>'[]', leaveSettings(){},
                request:async(id,op,b)=>androidReply(id,await bridgeFixture(op,JSON.parse(b)))};""")
        p.goto(base+'studio.html'+fragment)
        return p

    def reply(self,op,b):
        self.calls.append((op,b))
        if op in getattr(self,'native_results',{}): return self.native_results[op]
        if op=='studio/weather/current':
            return dict(city_id=b['id'],city_name='Fixture',weather_description='snow',temp=98,humidity=77,updated_at=1796539706,weather_icon=11)
        if op=='studio/weather/cities': return getattr(self,'pages',{}).get(b['start'],{'total':0,'rows':[]})
        if op=='interfaces': return {'interfaces':[]}
        if op=='probe': return {'device':dict(name='Fixture',source='device-status',ipAddress=b['ip'],port=9999,modeSelection='mode-proof'),
                                'controlSelection':'separate-control-proof'}
        if op=='studio/weather/start':
            fresh = dict(city_id=b['cityId'],city_name='Fixture',weather_description='fresh reading',temp=122,humidity=41,updated_at=1796539999,weather_icon=2)
            return dict(ok=True,weatherAckVerified=True,cityId=b['cityId'],unit=b['unit'],observation=fresh)
        self.issues.append(op); return {'ok':False}

    def test_weather_touch_targets_focus_city_search(self):
        self.native_results={'studio/weather/current':{'ok':False,'code':'weather_unavailable'}}
        self.pages={0:{'total':1,'rows':[[5809844,'Seattle','WA','US']]}}
        p=self.mount('#lamp');p.locator('#tab-weather').tap()
        q=p.locator('#weather-query');location=p.locator('#weather-location')
        expect(q).to_be_enabled();expect(p.locator('#weather-desc')).to_have_text('Weather unavailable for this city.')
        for width,height in [(390,844),(800,1280)]:
            p.set_viewport_size({'width':width,'height':height})
            location.tap();expect(q).to_be_focused(timeout=1200)
            p.keyboard.type('Sea');expect(p.locator('#weather-matches button')).to_have_count(1)
            p.set_viewport_size({'width':width,'height':height-280});expect(q).to_be_focused()
            expect(q).to_have_value('Sea');q.fill('');p.locator('#tab-lamp').tap()
            p.locator('#tab-weather').tap();q.tap();expect(q).to_be_focused()
        self.assertNotIn('studio/weather/start',[op for op,_ in self.calls])

    def test_android_navigation_two_full_rows(self):
        self.native_results = {'interfaces': {'interfaces': []}}
        for hosted in (False, True):
            p = self.mount(hosted=hosted)
            expect(p.locator('#panel-lamp')).to_be_visible()
            labels = ['Lamp', 'Clock', 'Music', 'Animation', 'Settings']
            if not hosted:
                labels.insert(4, 'Weather')
            tabs = p.locator('#control-mode [role=tab]:visible')
            expect(tabs).to_have_text(labels)
            for legacy in (True, False):
                # WebView 101 drops the entire selector list if it contains :has().
                if legacy:
                    p.evaluate('''() => {
                      function prune(sheet) {
                        for (let i=sheet.cssRules.length-1;i>=0;i--) {
                          const rule=sheet.cssRules[i];
                          if (rule.selectorText?.includes(':has(')) sheet.deleteRule(i);
                          else if (rule.media && rule.cssRules) prune(rule);
                        }
                      }
                      for (const sheet of document.styleSheets) prune(sheet);
                    }''')
                else:
                    p.reload(); expect(tabs).to_have_text(labels)
                for width,height in [(601,937),(962,577),(390,844),(580,800),(581,800),(730,900),(731,900)]:
                    with self.subTest(hosted=hosted, legacy=legacy, width=width):
                        p.set_viewport_size({'width':width,'height':height})
                        boxes = tabs.evaluate_all('''nodes => nodes.map(n=>{
                          const r=n.getBoundingClientRect();
                          return [r.left,r.right,r.top,r.height,n.scrollWidth<=n.clientWidth,getComputedStyle(n).flexDirection];
                        })''')
                        top, bottom = boxes[:3], boxes[3:]
                        self.assertLess(top[0][2], bottom[0][2])
                        for row in (top, bottom):
                            self.assertEqual(len({b[2] for b in row}), 1)
                            self.assertAlmostEqual(row[0][0], top[0][0], delta=.1)
                            self.assertAlmostEqual(row[-1][1], top[-1][1], delta=.1)
                            for left,right,y,h,fits,direction in row:
                                self.assertAlmostEqual(right-left,row[0][1]-row[0][0],delta=.1)
                                self.assertGreaterEqual(h,50 if width>580 else 44)
                                self.assertTrue(fits)
                                self.assertEqual(direction,'row')
                        self.assertFalse(p.evaluate('document.documentElement.scrollWidth>innerWidth'))
            p.close()

    def test_local_logs_before_selection(self):
        p=self.mount('#settings')
        expect(p.get_by_label('Network interface')).to_be_visible()
        from tools.log_dialog_checks import check_log_dismissal
        before=list(self.calls)
        check_log_dismissal(p, fullscreen=True)
        p.get_by_role('button',name='Logs',exact=True).tap(timeout=2000)
        field=p.get_by_label('Log entries')
        self.assertIn('Startup | Lumatess Android standalone',field.input_value())
        expect(p.get_by_label('Include diagnostic reply bytes')).to_have_count(0)
        self.assertIn('Handset Discover interfaces | None available',field.input_value())
        self.assertEqual(self.calls,before)

    def test_android_logs_fill_viewport(self):
        self.native_results = {'interfaces': {'interfaces': []}}
        for hosted in (False, True):
            p = self.mount('#settings', hosted=hosted)
            expect(p.get_by_label('Network interface')).to_be_visible()
            before = list(self.calls)
            p.get_by_role('button', name='Logs', exact=True).tap()
            dialog = p.get_by_role('dialog', name='Logs')
            field = dialog.get_by_label('Log entries')
            expect(field).to_be_visible()
            buttons = ['Copy log', 'Close']
            entries = field.input_value() + '\n' + ('Reply: ' + '70 05 30 00 ' * 64 + '\n') * 60
            for width, height in [(390,844), (844,390), (601,937), (962,577), (320,568), (568,320)]:
                with self.subTest(hosted=hosted, width=width):
                    p.set_viewport_size(dict(width=width, height=height))
                    self.assertEqual(dialog.bounding_box(), dict(x=0, y=0, width=width, height=height))
                    expect(field).to_have_css('font-size', '13px')
                    expect(field).to_have_css('line-height', '17px')
                    box = field.bounding_box()
                    self.assertGreaterEqual(box['width'], width - 24)
                    self.assertGreaterEqual(box['height'], height - 128)
                    controls = dialog.locator('label,button')
                    expect(dialog.get_by_role('checkbox')).to_have_count(0)
                    self.assertCountEqual(dialog.get_by_role('button').all_text_contents(), buttons)
                    self.assertEqual(controls.count(), len(buttons))
                    for control in controls.all():
                        b = control.bounding_box()
                        self.assertGreaterEqual(b['height'], 44)
                        self.assertTrue(b['y'] + b['height'] <= box['y'] or b['y'] >= box['y'] + box['height'])
                    self.assertTrue(dialog.evaluate('d => d.scrollHeight <= d.clientHeight && d.scrollWidth <= d.clientWidth'))
                    field.evaluate('''(el, text) => { el.value = text; el.scrollTop = el.scrollHeight; }''', entries)
                    self.assertTrue(field.evaluate('el => el.scrollTop > 0 && el.scrollWidth <= el.clientWidth'))
                    self.assertEqual(field.bounding_box(), box)
            # Exercise Copy independently even when a preceding layout subtest fails.
            field.evaluate('(el, text) => { el.value = text; }', entries)
            p.evaluate("document.addEventListener('copy', () => {const f=document.activeElement; window.copied=f.value.slice(f.selectionStart,f.selectionEnd)},{once:true})")
            dialog.get_by_role('button', name='Copy log').tap()
            self.assertEqual(p.evaluate('window.copied'), entries)
            dialog.get_by_role('button', name='Close').tap()
            expect(dialog).to_be_hidden()
            self.assertEqual(self.calls, before)
            p.close()

    def test_reply_capture_and_startup_source(self):
        ip='10.77.0.4'; frame='70050102030405060708090a0bffffffffff0d0a'; label='Include diagnostic reply bytes'
        self.native_results: dict={
            'interfaces': {'interfaces':[dict(kind='Wi-Fi',interface='wlan0',address='10.77.0.1',bssid='private-id')]},
            'probe': {'device':dict(ipAddress=ip,source='device-status',name='Fixture'), 'probeReplyHex':frame,'raw':'private-raw'}}
        for hosted,source in [(False,'Handset'),(True,'Server')]:
            with self.subTest(hosted=hosted):
                # Native success has a verified device and 200, but need not have an ok field.
                if hosted: self.native_results['probe']['ok']=True
                p=self.mount(hosted=hosted); expect(p.locator('#panel-lamp')).to_be_visible(); p.wait_for_load_state('networkidle')
                self.assertEqual([op for op,_ in self.calls if op=='interfaces'],['interfaces']); self.assertFalse(any(op=='probe' for op,_ in self.calls))
                p.locator('#tab-settings').click(); expect(p.get_by_label('Network interface')).to_be_enabled()
                # Observe the existing adapter boundary. The fixture never authorizes or sends a real probe.
                p.evaluate("""() => { const original=window.fetch; window.probeOptions=[];
                    window.fetch=(path,opts)=>{if(path==='api/probe')probeOptions.push([opts.method,opts.cache,opts.redirect,opts.mode,
                        new Headers(opts.headers).get('X-Lumatess-Probe-Reply'),JSON.parse(opts.body)]); return original(path,opts)}; }""")
                p.get_by_label('IP ADDRESS',exact=True).fill(ip); p.get_by_role('button',name='Probe and select').click()
                expect(p.locator('#active-device')).to_have_value(ip)
                self.assertEqual(p.evaluate('probeOptions'),[['POST','no-store','error','same-origin',None,dict(ip=ip,timeoutMs=3000,includeCurrentMode=True)]])
                p.get_by_role('button',name='Logs',exact=True).click(); expect(p.get_by_label(label)).to_have_count(0)
                field=p.get_by_label('Log entries')
                self.assertIn(source+' Discover interface | Wi-Fi | wlan0 | 10.77.0.1',field.input_value())
                text=field.input_value(); self.assertNotIn('Reply:',text); self.assertNotIn(frame,text)
                self.assertNotIn('private-',text); self.assertNotIn(ip,text); self.assertNotIn(frame,p.evaluate('JSON.stringify([localStorage,sessionStorage])'))
                p.close()

    def test_local_native_operation_summaries(self):
        # Adapter calls resolve from fixture native results, not presumed on-wire events.
        p=self.mount('#weather'); expect(p.locator('#weather-temp')).to_have_text('28.4 °F')
        p.locator('#tab-settings').click(); expect(p.get_by_label('Network interface')).to_be_visible()
        start='studio/weather/start'
        for reply in [dict(ok=False,weatherAckVerified=False,code='weather_ack_unverified',status=504,error='private-error',responseHex='private-raw'),
                      dict(ok=False,code='private-token',status='private-status'),dict(ok=True,weatherAckVerified=True)]:
            self.native_results={start:reply}
            p.evaluate("fetch('api/studio/weather/start',{method:'POST',body:JSON.stringify({ip:'192.0.2.1',selection:'private-proof',cityId:42,brightness:12,unit:'C'})})")
        self.assertEqual(sum(op==start for op,_ in self.calls),3)
        before=list(self.calls); p.get_by_role('button',name='Logs',exact=True).click(); field=p.get_by_label('Log entries')
        displayed=field.input_value()
        self.assertIn('Adapter result | Weather observation | 200',displayed)
        self.assertIn('Weather preview | Observation available',displayed)
        self.assertIn('Adapter error | Weather start | 409 | weather_ack_unverified | Native status 504',displayed)
        self.assertIn('Adapter error | Weather start | 409 | Native operation failed',displayed)
        self.assertIn('Adapter result | Weather start | 200 | Weather acknowledgement verified',displayed)
        for secret in ('private-','192.0.2.1','SEND','RECEIVE','mode-proof','Fixture','Reply:'):
            self.assertNotIn(secret,displayed)
        p.evaluate("document.addEventListener('copy',()=>{const f=document.activeElement;window.exported=f.value.slice(f.selectionStart,f.selectionEnd)},{once:true})")
        p.get_by_role('button',name='Copy log').tap(); self.assertEqual(p.evaluate('window.exported'),displayed)
        p.get_by_role('button',name='Close').tap(); p.get_by_role('button',name='Logs',exact=True).tap()
        self.assertEqual(field.input_value(),displayed); self.assertEqual(self.calls,before)

    def test_every_weather_preview_resolves_to_verified_gallery_bytes(self):
        script = """import {weatherPattern,weatherPreview} from './app/public/studio-weather.js';
            let urls = new Set();for(let icon of [1,2,3,4,5,6,7,8,9,10,11,12,13,18])
              for(let motion of [false,true])urls.add(weatherPreview(weatherPattern(icon),motion));
            console.log(JSON.stringify([...urls]));"""
        urls = json.loads(subprocess.check_output(['node','--input-type=module','-e',script],cwd=ROOT))
        self.assertEqual(len(urls),22)  # twelve patterns; two have stills only
        for url in urls:
            with self.subTest(url=url):
                name=Path(url).stem; id_,sep,_=name.partition('-')
                member=f"gallery/factory/{id_}-{'motion' if sep else 'poster'}.webp"
                self.assertEqual(self.mapping[url],member)
                file,digest=self.gallery[member];self.assertEqual(hashlib.sha256(file.read_bytes()).hexdigest(),digest)

    def test_standalone_navigation_and_preview(self):
        p = self.mount(); tabs = p.get_by_role('navigation',name='Main').get_by_role('tab')
        expect(p.locator('#panel-lamp')).to_be_visible()
        expect(tabs).to_have_text(['Lamp','Clock','Music','Animation','Weather','Settings'])
        for width in (320,390,800):
            p.set_viewport_size({'width':width,'height':844}); boxes = [t.bounding_box() for t in tabs.all()]
            self.assertEqual([r['y'] for r in boxes], [boxes[0]['y']]*3+[boxes[3]['y']]*3)
            self.assertGreater(boxes[3]['y'],boxes[0]['y'])
            self.assertAlmostEqual(boxes[-1]['x']+boxes[-1]['width'],boxes[2]['x']+boxes[2]['width'],delta=1)
        for name in ('Clock','Music','Lamp'):
            tabs.filter(has_text=name).click(); expect(p.get_by_role('tabpanel',name=name)).to_be_visible()
        expect(p.locator('#library-collection option[value=originals]')).to_have_text('New')
        tabs.filter(has_text='Animation').click(); p.get_by_label('Animation collection').select_option('originals')
        card = p.get_by_role('button',name='Magnetic Sand',exact=True); card.tap()
        expect(p.locator('#power-status')).to_contain_text('Nothing sent')
        self.assertIsNone(card.get_attribute('aria-pressed'))
        expect(card.locator('img')).to_have_attribute('src','originals/magnetic-sand/motion.webp')
        card.locator('img').evaluate('i=>i.decode()')
        self.assertEqual(self.calls,[('interfaces',{})])
        tabs.filter(has_text='Weather').click()
        expect(p.locator('img[src="originals/magnetic-sand/motion.webp"]')).to_have_count(0)
        expect(p.locator('#weather-location')).to_have_text('Seattle, WA, US'); expect(p.locator('#weather-temp')).to_have_text('28.4 °F')
        preview = p.locator('#weather-cube img'); expect(preview).to_have_attribute('src','factory-pack/previews/3891-excerpt.webp')
        preview.evaluate('i=>i.decode()'); p.emulate_media(reduced_motion='reduce')
        expect(preview).to_have_attribute('src','factory-pack/previews/3891.webp'); preview.evaluate('i=>i.decode()')
        expect(p.get_by_role('button',name='Use Weather mode')).to_be_disabled()
        self.assertEqual(self.calls,[('interfaces',{}),('studio/weather/current',{'id':5809844})])

    def test_city_paging_preferences_and_explicit_verified_apply(self):
        # Use actual web result rows, including regions and IDs, without a service or network.
        script = "import {weatherCities} from './app/src/studio-weather.js'; console.log(JSON.stringify(await Promise.all([0,40].map(n=>weatherCities('q=york&start='+n)))));"
        self.pages = dict(zip([0,40],json.loads(subprocess.check_output(['node','--input-type=module','-e',script],cwd=ROOT))))
        p = self.mount('#weather'); apply = p.get_by_role('button',name='Use Weather mode'); query = p.get_by_label('Find a city')
        expect(p.locator('#weather-temp')).to_have_text('28.4 °F'); expect(apply).to_be_disabled()
        query.fill('yo'); expect(p.locator('#weather-menu')).to_be_hidden(); p.wait_for_timeout(200)
        self.assertEqual(self.calls,[('interfaces',{}),('studio/weather/current',{'id':5809844})])
        query.fill('york'); results=p.locator('#weather-matches button'); expect(results).to_have_count(40)
        p.locator('#weather-next').click(); expect(p.locator('#weather-total')).to_contain_text('41–')
        city_id=4260619; selected='Little York, Indiana, US'
        results.first.click(); expect(p.locator('#weather-location')).to_have_text(selected)
        p.get_by_label('°C',exact=True).check(); expect(p.locator('#weather-temp')).to_have_text('-2 °C'); expect(apply).to_be_disabled()
        self.assertEqual(p.evaluate("JSON.parse(localStorage.getItem('lumatess.weather.v1'))"),dict(city=[city_id,'Little York','Indiana','US'],unit='C'))
        p.reload(); expect(p.locator('#weather-temp')).to_have_text('-2 °C'); expect(p.get_by_label('°C',exact=True)).to_be_checked()
        expect(p.locator('#weather-location')).to_have_text(selected)
        search='studio/weather/cities'; current='studio/weather/current'; start='studio/weather/start'
        self.assertEqual(self.calls,[('interfaces',{}),(current,{'id':5809844}),(search,{'q':'york','start':0}),(search,{'q':'york','start':40}),(current,{'id':city_id}),('interfaces',{}),(current,{'id':city_id})])
        ip='10.77.0.91'; other='10.77.0.92'; location=p.locator('#weather-location'); temp=p.locator('#weather-temp')
        def verify_new_target(address):
            before=len(self.calls)
            p.locator('#tab-settings').click(); p.get_by_label('IP ADDRESS',exact=True).fill(address)
            p.get_by_role('button',name='Probe and select').click()
            expect(p.locator('#active-device')).to_have_value(address); expect(p.locator('#device-power')).to_be_enabled()
            p.locator('#tab-weather').click(); expect(location).to_have_text('No city selected')
            expect(temp).to_be_empty(); expect(apply).to_be_disabled(); expect(p.get_by_label('°C',exact=True)).to_be_checked()
            self.assertFalse(any(op in (current,start) for op,_ in self.calls[before:]),self.calls[before:])

        verify_new_target(ip)
        before=len(self.calls); query.fill('york'); results.first.click()
        target_id=2057277; target_label='York, Western Australia, AU · #2057277'
        expect(location).to_have_text(target_label); expect(apply).to_be_enabled(); expect(temp).to_have_text('-2 °C')
        self.assertFalse(any(op==start for op,_ in self.calls))
        apply.click(); expect(p.locator('#power-status')).to_contain_text('acknowledged Weather for York'); expect(temp).to_have_text('22 °C')
        expect(p.locator('#power-status')).to_be_empty(timeout=6500); expect(p.locator('#selection-mode')).to_be_empty(timeout=500)
        payload=dict(ip=ip,selection='mode-proof',cityId=target_id,brightness=255,unit='C')
        self.assertEqual(self.calls[before:],[(search,{'q':'york','start':0}),(current,{'id':target_id}),(start,payload)])

        verify_new_target(other)
        query.fill('york'); results.nth(2).click(); expect(location).to_have_text('York, England, GB'); expect(apply).to_be_enabled()
        p.get_by_label('°F',exact=True).check(); expect(temp).to_have_text('28.4 °F')
        self.assertEqual(p.evaluate("JSON.parse(localStorage.getItem('lumatess.weather.v1'))"),
                         dict(city=[city_id,'Little York','Indiana','US'],unit='F'))
        # Recreate the shell on Lamp; re-probe each saved address through the picker.
        p.locator('#tab-lamp').click(); p.reload(); picker=p.locator('#active-device')
        expect(picker).to_have_value(other); expect(p.locator('#device-power')).to_be_enabled()
        for address,id_,label in [(ip,target_id,target_label),(other,2633352,'York, England, GB')]:
            before=len(self.calls); picker.select_option(address); expect(p.locator('#device-power')).to_be_enabled()
            p.locator('#tab-weather').click(); expect(location).to_have_text(label); expect(apply).to_be_enabled()
            expect(p.get_by_label('°F',exact=True)).to_be_checked(); expect(temp).to_have_text('28.4 °F')
            self.assertEqual([b['ip'] for op,b in self.calls[before:] if op=='probe'],[address])
            self.assertEqual([b for op,b in self.calls[before:] if op==current],[{'id':id_}])
            p.locator('#tab-lamp').click()
        self.assertEqual([b for op,b in self.calls if op==start],[payload])

    def test_selection_change_cancels_pending_weather_and_ignores_old_reply(self):
        p = self.mount(); ip='10.77.0.91'; p.locator('#tab-settings').click(); field=p.get_by_label('IP ADDRESS',exact=True)
        field.fill(ip); p.get_by_role('button',name='Probe and select').click(); expect(p.locator('#device-power')).to_be_enabled()
        self.pages={0:{'total':1,'rows':[[5809844,'Seattle','WA','US']]}}
        p.locator('#tab-weather').click(); apply=p.get_by_role('button',name='Use Weather mode')
        expect(p.locator('#weather-location')).to_have_text('No city selected'); expect(apply).to_be_disabled()
        self.assertFalse(any(op.startswith('studio/weather/') for op,_ in self.calls))
        p.get_by_label('Find a city').fill('Seattle'); p.locator('#weather-matches button').click()
        expect(p.locator('#weather-location')).to_have_text('Seattle, WA, US'); expect(apply).to_be_enabled()
        p.evaluate("""()=>{const bridge=AndroidStudio, request=bridge.request;
            window.cancels=[]; bridge.cancelWeather=id=>cancels.push(id);
            bridge.request=(id,op,b)=>op==='studio/weather/start'?(window.heldStart={id,b:JSON.parse(b)}):request(id,op,b)}""")
        apply.click(); p.wait_for_function('!!window.heldStart'); expect(apply).to_be_disabled()
        p.locator('#tab-settings').click(); field.fill('10.77.0.92'); p.get_by_role('button',name='Probe and select').click()
        expect(p.locator('#active-device')).to_have_value('10.77.0.92')
        self.assertEqual(p.evaluate('cancels'),[p.evaluate('heldStart.id')])
        p.evaluate("()=>androidReply(heldStart.id,{ok:true,weatherAckVerified:true,cityId:heldStart.b.cityId,unit:heldStart.b.unit})")
        expect(p.locator('#selection-mode')).not_to_contain_text('Acknowledged: Weather')
        expect(p.locator('#device-resume')).to_have_attribute('aria-pressed','false')

    def test_weather_bridge_only_accepts_named_routes_and_fields(self):
        p = self.mount(); expect(p.locator('#panel-lamp')).to_be_visible()
        for path, method, body in (
            ('current?id=12.5','GET',None), ('current?id=4294967296','GET',None),
            ('current?id=12&id=13','GET',None), ('current?id=1&url=https://example.invalid','GET',None),
            ('cities?q=x&start=-1','GET',None), ('cities?q=x&start=1.5','GET',None),
            ('cities?q=x&url=https://example.invalid','GET',None), ('start','GET',None),
            ('current?id=1','POST',{}), ('arbitrary','POST',{}),
            ('start','POST',dict(ip='10.77.0.91',selection='mode-proof',cityId=5809844,brightness=255,unit='C',url='https://example.invalid')),
        ):
            with self.subTest(path=path,method=method):
                self.assertFalse(p.evaluate("async ([path,method,b])=>(await fetch('api/studio/weather/'+path,{method,body:b?JSON.stringify(b):undefined})).ok",[path,method,body]))
        self.assertTrue(p.evaluate("async()=>{try{await fetch('https://example.invalid/api/studio/weather/current?id=1');return false}catch{return true}}"))
        self.assertEqual(self.calls,[('interfaces',{})])


if __name__=='__main__': unittest.main()


