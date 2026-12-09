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
    def test_shared_module_and_native_city_directory(self):
        self.assertIn('studio-weather.js', assets.PUBLIC)
        self.assertEqual(assets.public_bytes('studio-weather.js'), (ROOT/'app/public/studio-weather.js').read_bytes())
        self.assertIn('weather/cities.gz', assets.RESOURCES)
        self.assertEqual(hashlib.sha256((RESOURCES/'weather/cities.gz').read_bytes()).hexdigest(),
                         'c5867a1ba1da7bf7cf0525aa7a1d9ce455349f221da5e79529f3b8d36d6b9538')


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

    def mount(self, fragment=''):
        base = 'https://offline.lumatess.invalid/'
        ctx = self.browser.new_context(viewport={'width':390,'height':844},has_touch=True,service_workers='block')
        self.addCleanup(ctx.close); self.issues = []; self.calls = []; self.addCleanup(self.assertEqual,self.issues,[])
        p = ctx.new_page(); p.on('pageerror',lambda error:self.issues.append(str(error)))
        def intercept(route):
            url = route.request.url; name = url.removeprefix(base)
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
        p.expose_function('bridgeFixture',self.reply)
        p.add_init_script("""window.AndroidStudio={legacy:()=>JSON.stringify({names:{}}), modeCatalog:()=>'[]', leaveSettings(){},
            request:async(id,op,b)=>androidReply(id,await bridgeFixture(op,JSON.parse(b)))};""")
        p.goto(base+'studio.html'+fragment)
        return p

    def reply(self,op,b):
        self.calls.append((op,b))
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
        card = p.get_by_role('button',name='Magnetic Sand',exact=True); card.click()
        expect(card).to_have_attribute('aria-pressed','true'); expect(p.locator('#power-status')).to_contain_text('Nothing sent')
        self.assertEqual(self.calls,[])
        tabs.filter(has_text='Weather').click()
        expect(p.locator('#weather-location')).to_have_text('Seattle, WA, US'); expect(p.locator('#weather-temp')).to_have_text('28.4 °F')
        preview = p.locator('#weather-cube img'); expect(preview).to_have_attribute('src','factory-pack/previews/3891-excerpt.webp')
        preview.evaluate('i=>i.decode()'); p.emulate_media(reduced_motion='reduce')
        expect(preview).to_have_attribute('src','factory-pack/previews/3891.webp'); preview.evaluate('i=>i.decode()')
        expect(p.get_by_role('button',name='Use Weather mode')).to_be_disabled()
        self.assertEqual(self.calls,[('studio/weather/current',{'id':5809844})])

    def test_city_paging_preferences_and_explicit_verified_apply(self):
        # Use actual web result rows, including regions and IDs, without a service or network.
        script = "import {weatherCities} from './app/src/studio-weather.js'; console.log(JSON.stringify(await Promise.all([0,40].map(n=>weatherCities('q=york&start='+n)))));"
        self.pages = dict(zip([0,40],json.loads(subprocess.check_output(['node','--input-type=module','-e',script],cwd=ROOT))))
        p = self.mount('#weather'); apply = p.get_by_role('button',name='Use Weather mode'); query = p.get_by_label('Find a city')
        expect(p.locator('#weather-temp')).to_have_text('28.4 °F'); expect(apply).to_be_disabled()
        query.fill('yo'); expect(p.locator('#weather-menu')).to_be_hidden(); p.wait_for_timeout(200)
        self.assertEqual(self.calls,[('studio/weather/current',{'id':5809844})])
        query.fill('york'); results=p.locator('#weather-matches button'); expect(results).to_have_count(40)
        p.locator('#weather-next').click(); expect(p.locator('#weather-total')).to_contain_text('41–')
        row = self.pages[40]['rows'][0]; results.first.click(); expect(p.locator('#weather-location')).to_have_text(', '.join(filter(None,row[1:4])))
        p.get_by_label('°C',exact=True).check(); expect(p.locator('#weather-temp')).to_have_text('-2 °C'); expect(apply).to_be_disabled()
        self.assertEqual(p.evaluate("JSON.parse(localStorage.getItem('lumatess.weather.v1'))"),dict(city=row[:4],unit='C'))
        p.reload(); expect(p.locator('#weather-temp')).to_have_text('-2 °C'); expect(p.get_by_label('°C',exact=True)).to_be_checked()
        search='studio/weather/cities'; current='studio/weather/current'; start='studio/weather/start'
        self.assertEqual(self.calls,[(current,{'id':5809844}),(search,{'q':'york','start':0}),(search,{'q':'york','start':40}),(current,{'id':row[0]}),(current,{'id':row[0]})])
        ip='10.77.0.91'; p.locator('#tab-settings').click(); p.get_by_label('IP ADDRESS',exact=True).fill(ip)
        p.get_by_role('button',name='Probe and select').click(); expect(p.locator('#device-power')).to_be_enabled()
        before=list(self.calls); p.locator('#tab-weather').click(); expect(apply).to_be_enabled()
        self.assertEqual(self.calls[len(before):],[(current,{'id':row[0]})]); self.assertFalse(any(op==start for op,b in before))
        apply.click(); expect(p.locator('#selection-mode')).to_have_text('Acknowledged: Weather'); expect(p.locator('#weather-temp')).to_have_text('22 °C')
        self.assertEqual(self.calls[len(before):],[(current,{'id':row[0]}),(start,dict(ip=ip,selection='mode-proof',cityId=row[0],brightness=255,unit='C'))])

    def test_selection_change_cancels_pending_weather_and_ignores_old_reply(self):
        p = self.mount(); ip='10.77.0.91'; p.locator('#tab-settings').click(); field=p.get_by_label('IP ADDRESS',exact=True)
        field.fill(ip); p.get_by_role('button',name='Probe and select').click(); expect(p.locator('#device-power')).to_be_enabled()
        p.locator('#tab-weather').click(); apply=p.get_by_role('button',name='Use Weather mode'); expect(apply).to_be_enabled()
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
        self.assertEqual(self.calls,[])


if __name__=='__main__': unittest.main()



