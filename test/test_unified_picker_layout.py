"""R3 acceptance in Chromium. Run: python -B test/test_unified_picker_layout.py

The actual Studio modules, catalogues, CSS and artwork are mounted at /lumatess/.
All traffic is intercepted; no server, saved device or hardware is needed.
"""
import json
import mimetypes
import os
import unittest
import re
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

APP = Path(__file__).resolve().parents[1] / 'app'
PUBLIC, RESOURCES = APP / 'public', APP / 'resources'
URL = 'http://studio.invalid/lumatess/'
MODES = ('lifting motion sand-min sand analog digital rotation glow illusion block ripple '
         'soundtrack sparks color-spectrum spectrum column heartbeat seesaw box').split()
WIDTHS = (320, 390, 480, 481, 601, 680, 681, 962, 1000, 1001, 1280)


def catalog(name):
    return json.loads((RESOURCES / name / 'manifest.json').read_text('utf-8'))['animations']


class PickerLayout(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        pw = sync_playwright().start()
        cls.addClassCleanup(pw.stop)
        edge = Path('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
        cls.browser = pw.chromium.launch(ignore_default_args=['--hide-scrollbars'],
            executable_path=os.environ.get('CHROMIUM_EXECUTABLE') or (str(edge) if edge.is_file() else None))
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        ctx = self.browser.new_context(service_workers='block')
        self.addCleanup(ctx.close)
        self.errors = []
        self.page = ctx.new_page()
        self.page.on('pageerror', lambda error: self.errors.append(str(error)))
        ctx.route('**/*', self.route)
        self.page.goto(URL)
        self.assertFalse(self.errors, self.errors)

    def route(self, route):
        url = route.request.url
        if url.startswith(URL) and route.request.method == 'GET':
            path = urlsplit(url[len(URL):]).path or 'studio.html'
            data = {'api/studio/modes': {'presets': MODES}, 'api/setup/capabilities': {'enabled': False},
                    'api/interfaces': {'interfaces': []}, 'api/saved-tittles': {'tittles': []}}
            if path in data:
                return route.fulfill(json=data[path])
            root = RESOURCES if path.startswith(('factory-pack/', 'originals/')) else PUBLIC
            file = (root / path).resolve()
            if file.is_relative_to(root) and file.is_file():
                mime = 'text/javascript' if file.suffix == '.js' else mimetypes.guess_type(path)[0]
                return route.fulfill(path=file, content_type=mime)
        self.errors.append(f'Unexpected {route.request.method} {url}')
        route.abort()

    def geometry(self, selector, count, width):
        p = self.page
        grid = p.locator(selector)
        cards = grid.locator(':scope > button:visible')
        expect(cards).to_have_count(count)
        if selector.startswith(('#factory-tools', '#originals-library')):
            # A broken raster replaced by the unavailable state cannot prove artwork fit.
            image = cards.locator('img').first
            expect(image).to_have_attribute('src',re.compile(r'.+'))
            image.evaluate("async i=>{i.loading='eager'; await i.decode()}")
        p.evaluate('window.scrollTo(0,0)')

        result = grid.evaluate('''g => {
            const box = e => e.getBoundingClientRect();
            const cards = [...g.children].filter(e => e.matches('button') && e.getClientRects().length);
            return {gap:getComputedStyle(g).gap, grid:box(g).toJSON(), footer:box(document.querySelector('footer')).top,
              overflow:document.documentElement.scrollWidth > document.documentElement.clientWidth,
              rows:cards.map(c => {
                const [stage, caption] = c.children, media = stage.querySelector('svg,img,canvas');
                const b=box(c), s=box(stage), m=media && box(media), cap=box(caption);
                const range=document.createRange(); range.selectNodeContents(caption.firstElementChild);
                const titleFits=[...range.getClientRects()].every(r=>r.left>=cap.left && r.right<=cap.right && r.top>=cap.top && r.bottom<=cap.bottom);
                const inset = !m || (Math.abs(m.width-s.width*.9)<.1 && Math.abs(m.height-s.height*.9)<.1 &&
                  Math.abs(m.left-s.left-s.width*.05)<.1 && Math.abs(m.top-s.top-s.height*.05)<.1 && getComputedStyle(media).objectFit==='cover');
                const style=getComputedStyle(caption);
                return [b.x,b.y,b.width,b.height,s.height,cap.height,titleFits,inset,
                  parseFloat(style.fontSize),style.fontWeight,getComputedStyle(stage).backgroundColor];
              })};
        }''')
        rows, g = result['rows'], result['grid']
        x, y, card_w, *_ = rows[0]
        columns = max(1, int((g['width']+7)//117))  # 110 px minimum card + 7 px gap
        self.assertEqual(result['gap'], '7px')
        self.assertFalse(result['overflow'])
        self.assertEqual(sum(row[1] == y for row in rows), min(count, columns))
        for i, (left, top, w, h, art, caption, title_fits, inset, font, weight, background) in enumerate(rows):
            self.assertAlmostEqual(w, card_w, delta=.05)
            self.assertAlmostEqual(left, x + (i % columns) * (card_w + 7), delta=.15)
            above = rows[i-columns] if i >= columns else None
            self.assertAlmostEqual(top, above[1]+above[3]+7 if above else y, delta=.05)
            self.assertAlmostEqual(art, w-2, delta=.05)
            self.assertGreaterEqual(caption, 36)
            self.assertGreaterEqual(h+.05, art+caption+2)
            self.assertTrue(inset, (selector, width, i, 'media inset or fit'))
            self.assertAlmostEqual(font, 14-96/72, places=2)
            self.assertEqual((weight, background), ('600', 'rgb(14, 25, 30)'))
            self.assertTrue(title_fits, (selector, width, i, 'caption clipped'))
        self.assertGreaterEqual(g['bottom'], rows[-1][1] + rows[-1][3])
        self.assertGreaterEqual(result['footer'], g['bottom'])
        return (g['x'], g['y'], g['width'], x, y, card_w)

    def test_weather_uses_bundled_motion_without_sending(self):
        p=self.page; p.emulate_media(reduced_motion='no-preference')
        city={'city_id':5809844,'weather_icon':11,'weather_description':'snow','temp':98,'humidity':77,'updated_at':1796539706}
        p.route('**/api/studio/weather/current?id=5809844',lambda r:r.fulfill(json=city))
        weather=p.locator('#tab-weather');weather.click();stage=p.locator('#weather-cube');img=stage.locator('img');panel=p.locator('#panel-weather')
        expect(img).to_have_attribute('src','factory-pack/previews/3891-excerpt.webp',timeout=1500)
        img.evaluate('i=>i.decode()');first=img.screenshot(); changed=False
        for _ in range(10):
            p.wait_for_timeout(140)
            if img.screenshot()!=first: changed=True; break
        self.assertTrue(changed,'Snow must change pixels on screen, without clicking Use Weather mode')
        self.assertNotIn('Pattern illustration',panel.inner_text());p.emulate_media(reduced_motion='reduce')
        expect(img).to_have_attribute('src','factory-pack/previews/3891.webp');img.evaluate('i=>i.decode()')
        still=img.screenshot();p.wait_for_timeout(250);self.assertEqual(still,img.screenshot())
        p.emulate_media(reduced_motion='no-preference');expect(img).to_have_attribute('src','factory-pack/previews/3891-excerpt.webp')
        p.locator('#tab-lamp').click();expect(img).to_have_count(0)
        city['weather_icon']=6;weather.click();expect(img).to_have_attribute('src','factory-pack/previews/3887.webp');img.evaluate('i=>i.decode()')
        p.locator('#tab-lamp').click();city['weather_icon']=18;weather.click();expect(img).to_have_attribute('src','factory-pack/previews/5504-excerpt.webp')
        self.assertEqual(self.errors,[])

    def test_weather_missing_media_does_not_disable_the_tab(self):
        p=self.page; city={'city_id':5809844,'weather_icon':8,'weather_description':'rain','temp':110,'humidity':77,'updated_at':1796539706}
        p.route('**/api/studio/weather/current?id=5809844',lambda r:r.fulfill(json=city))
        p.route('**/previews/3889-excerpt.webp',lambda r:r.fulfill(status=404));p.emulate_media(reduced_motion='no-preference')
        p.locator('#tab-weather').click();img=p.locator('#weather-cube img');expect(img).to_have_attribute('src','factory-pack/previews/3889.webp');img.evaluate('i=>i.decode()')
        p.locator('#tab-lamp').click();city['weather_icon']=10 # different assets: no previously decoded poster in memory
        p.route('**/previews/3890*.webp',lambda r:r.fulfill(status=404));p.locator('#tab-weather').click()
        expect(p.locator('#weather-cube')).to_have_text('Preview unavailable');expect(img).to_have_count(0)
        expect(p.locator('#weather-pattern')).to_have_text('Animation: Thunderstorm');self.assertEqual(self.errors,[])

    def test_control_illustrations_offline(self):
        # All traffic is intercepted by the default-deny route above. The city read is
        # the existing Weather lookup; drawing/browsing a preview needs nothing else.
        p = self.page
        p.emulate_media(reduced_motion='reduce')
        observation = {'city_id':5809844,'weather_icon':2,'weather_description':'clear sky',
                       'temp':110,'humidity':65,'updated_at':1796539706}
        reads=[]
        def weather(route):
            reads.append(route.request.method)
            if observation: return route.fulfill(json=observation)
            return route.fulfill(status=503)
        p.route('**/api/studio/weather/current?id=5809844',weather)
        directory=os.getenv('BLOOM_CONTROL_QA')
        if directory: Path(directory).mkdir(parents=True,exist_ok=True)
        for width in (1280,390,320):
            p.set_viewport_size({'width':width,'height':960})
            for mode in ('lamp','clock','music','weather'):
                p.locator('#tab-'+mode).click()
                panel=p.locator('#panel-'+mode)
                if mode=='lamp':
                    cube=panel.get_by_role('img',name='Lamp illustration: #FF6A00')
                    raster=lambda:p.locator('#lamp-cube .signal').evaluate('c=>c.toDataURL()')
                    before=raster();level=p.locator('#header-brightness');level.fill('0')
                    self.assertEqual(before,raster());expect(cube.locator('.emitters')).to_have_css('opacity','1')
                    level.fill('255');p.locator('#lamp-favorite-toggle').click()
                    p.locator('#lamp-wheel').press('ArrowRight');self.assertNotEqual(before,raster())
                    p.locator('#lamp-favorites button').first.click();expect(cube).to_be_visible();self.assertEqual(before,raster())
                    p.locator('#lamp-favorite-toggle').click()
                elif mode=='weather':
                    image=panel.get_by_role('img',name='Weather preview: Moon');expect(image).to_be_visible()
                    p.locator('#header-brightness').fill('0');expect(image).to_have_css('filter','none');p.locator('#header-brightness').fill('255')
                else:
                    for img in panel.locator('.preset-art img').all():
                        expect(img).to_have_attribute('src',re.compile(r'\.png$'));img.evaluate('i=>i.decode()')
                    expect(panel.locator('.preset-picker button[aria-pressed], .preset-check')).to_have_count(0)
                    art=panel.get_by_role('button',name='Digital' if mode=='clock' else 'Glow',exact=True).locator('.preset-art')
                    level=p.locator('#header-brightness')
                    old=art.screenshot();level.fill('0');self.assertEqual(old,art.screenshot())
                    if mode=='clock':expect(p.locator('#control-clock-time')).to_have_css('opacity','1')
                    level.fill('255')
                self.assertLessEqual(p.evaluate('document.documentElement.scrollWidth'),width)
                if directory: panel.screenshot(path=str(Path(directory)/f'{mode}-{width}.png'))
        observation.clear();p.locator('#tab-lamp').click();p.locator('#tab-weather').click()
        expect(p.locator('#weather-desc')).to_have_text('Weather unavailable for this city.')
        expect(p.get_by_role('img',name='Weather preview unavailable')).to_be_visible()
        for id in ('temp','rh','time','pattern'): expect(p.locator('#weather-'+id)).to_be_empty()
        expect(p.locator('#weather-cube img')).to_have_count(0)
        if directory:p.locator('#panel-weather').screenshot(path=str(Path(directory)/'weather-unavailable.png'))
        self.assertEqual(reads,['GET']*4);self.assertEqual(self.errors,[])

    def test_unavailable_canvas_does_not_break_controls(self):
        p=self.page
        p.add_init_script("HTMLCanvasElement.prototype.getContext=()=>null")
        p.reload();p.locator('#lamp-wheel').press('ArrowRight')
        expect(p.locator('#lamp-wheel')).not_to_have_attribute('aria-valuetext',re.compile('#FF6A00$'))
        expect(p.locator('#lamp-cube')).to_have_text('Illustration unavailable')
        p.locator('#tab-music').click();expect(p.get_by_role('button',name='Sparks')).to_be_disabled()
        self.assertEqual(self.errors,[])

    def test_reserved_header_with_held_device_replies(self):
        p = self.page
        desk, shelf = '192.0.2.11', '192.0.2.12'
        devices = {ip: dict(ipAddress=ip, name=name, source='device-info', macAddress=mac)
                   for ip, name, mac in [(desk, 'Desk', '02:00:00:00:00:11'),
                                         (shelf, 'Shelf', '02:00:00:00:00:12')]}
        held, calls = [], []
        def hold(route):
            calls.append((route.request.url.split('/')[-1], route.request.post_data_json['ip']))
            held.append(route)
        for endpoint in ('probe', 'light', 'off'):
            p.route('**/api/' + endpoint, hold)
        p.route('**/api/saved-tittles', lambda r: r.fulfill(json={'tittles': list(devices.values())}))
        menu = p.get_by_role('combobox', name='Device', exact=True)
        power = p.locator('header #device-power')
        message = p.locator('header').get_by_role('status')
        details = p.get_by_role('button', name='Details', exact=True)
        dialog = p.get_by_role('dialog', name='Device status')
        ack = {'ok': True, 'responseHex': '00 00 10 00 0d 0a'}
        p.clock.install()
        def choose(ip):
            with p.expect_request('**/api/probe'):
                menu.select_option(ip)
            expect(power).to_be_disabled()
            return held.pop()
        def send(endpoint):
            with p.expect_request('**/api/' + endpoint):
                power.press('Enter')
            expect(power).to_be_disabled()
            return held.pop()
        for width in (320, 390, 800, 1280):
            with self.subTest(width=width):
                p.set_viewport_size({'width': width, 'height': 844})
                p.evaluate('localStorage.clear()'); p.goto(URL + '#clock'); p.reload()
                expect(menu.locator('option:checked')).to_have_text('Choose a device…')
                expect(p.locator('#control-face > button')).to_have_count(7)
                lane = p.locator('header .header-status')
                expect(lane.get_by_text('Status', exact=True)).to_be_visible(timeout=1000)
                def geometry():
                    return p.evaluate('''() => Object.fromEntries(['header','.brand','nav','#active-device','#device-power',
                      '.header-status','#control-mode','#control-face','#control-face > button'].map(s=>{
                        const {x,y,width,height}=document.querySelector(s).getBoundingClientRect(); return [s,[x,y,width,height]];
                      }))''')
                base = geometry()
                expect(message).to_have_attribute('aria-atomic', 'true')
                expect(message).to_have_attribute('aria-live', 'polite')
                # The brand's grid track fitting is not enough: its text must not paint over navigation.
                brand_right = p.locator('.brand').evaluate('a=>{const r=document.createRange();r.selectNodeContents(a);return r.getBoundingClientRect().right}')
                bx,by,bw,bh=base['.brand']; dx,dy,dw,dh=base['#active-device']
                self.assertTrue(brand_right<=dx or by+bh<=dy)
                self.assertGreaterEqual(base['nav'][1],max(by+bh,dy+dh))
                self.assertEqual(base['.header-status'][3], 44)
                for s in ('#active-device', '#device-power'):
                    self.assertGreaterEqual(base[s][3], 44)
                def state(name, text):
                    expect(lane).to_have_attribute('data-state', name)
                    expect(message).to_have_text(text)
                    if name == 'error':
                        expect(details).to_be_visible()
                        self.assertGreaterEqual(details.bounding_box()['height'], 44)
                    else:
                        expect(details).to_be_hidden()
                    self.assertEqual(geometry(), base)
                    self.assertFalse(p.evaluate('document.documentElement.scrollWidth > innerWidth'))
                state('idle', '')
                start = len(calls)
                menu.focus(); menu.press('Alt+ArrowDown'); menu.press('Escape')
                self.assertEqual(len(calls), start)
                late = choose(shelf); state('checking', 'Checking Shelf…')
                chosen = choose(desk); state('checking', 'Checking Desk…')
                chosen.fulfill(json={'device': devices[desk]}); state('ok', 'Desk connected · mode check unavailable.')
                late.fulfill(json={'device': devices[shelf]}); expect(menu).to_have_value(desk)
                p.clock.fast_forward(5000); state('idle', '')
                request = send('off'); state('idle', '')
                request.fulfill(json=ack);expect(p.locator('#selection-mode')).to_have_text('Acknowledged: Off')
                state('idle', '')
                request = send('off'); request.fulfill(json={'ok':False,'error':'No acknowledgement.'})
                state('error', 'Off: send status unknown.'); p.clock.fast_forward(3000); state('error', 'Off: send status unknown.')
                details.focus(); details.press('Enter'); expect(dialog).to_contain_text(desk)
                expect(dialog).to_contain_text('cannot tell whether the device command was sent'); dialog.press('Escape'); expect(details).to_be_focused()
                retry = send('off'); state('idle','')
                chosen = choose(shelf); state('checking','Checking Shelf…')
                retry.fulfill(json=ack)
                chosen.fulfill(json={'device': devices[shelf]}); state('ok','Shelf connected · mode check unavailable.')
                expect(power).to_have_accessible_name('Turn device off')
                wrong = choose(desk); wrong.fulfill(json={'device': devices[shelf]})
                state('error','Could not connect to Desk.'); p.clock.fast_forward(3000); state('error','Could not connect to Desk.')
                expect(power).to_be_disabled(); expect(menu.locator('option:checked')).to_have_text(f'Desk · {desk}')
                details.click(); expect(dialog).to_be_visible(); expect(dialog).to_contain_text(desk)
                expect(dialog).to_contain_text('different or missing device address'); self.assertEqual(geometry(),base)
                dialog.get_by_role('button',name='Close').click(); expect(details).to_be_focused()
                p.get_by_role('tab',name='Settings',exact=True).click()
                expect(message).to_have_text('Could not connect to Desk.'); expect(details).to_be_visible()
                p.get_by_role('tab',name='Lamp',exact=True).click()
                p.get_by_role('tab',name='Clock').click(); state('error','Could not connect to Desk.')
                self.assertEqual(calls[start:], [('probe',shelf),('probe',desk),('off',desk),
                                                 ('off',desk),('off',desk),('probe',shelf),('probe',desk)])
                print(f'Header {width}px: {base}; state delta 0px')
        self.assertFalse(self.errors, self.errors)

    def test_only_picker_titles_are_transparent_but_still_headings(self):
        p = self.page
        titles = {'Clock': 'Clock faces', 'Music': 'Music effects', 'Animation': 'Animations'}
        for tab, title in titles.items():
            p.get_by_role('tab', name=tab, exact=True).click()
            heading = p.get_by_role('heading', name=title, level=2, exact=True)
            expect(heading).to_have_css('opacity', '0')
            box = heading.bounding_box()
            self.assertGreater(box['width'], 0)
            self.assertGreater(box['height'], 0)
        # Include headings in inactive panels and Settings, not just the current tab.
        p.get_by_role('tab', name='Settings', exact=True).click()
        transparent = p.locator('h1,h2,h3,h4,h5,h6,[role=heading]').evaluate_all('''nodes =>
            nodes.filter(h => getComputedStyle(h).opacity === '0').map(h => h.textContent.trim())''')
        self.assertCountEqual(transparent, titles.values())
        self.assertFalse(self.errors, self.errors)

    def test_clock_faces_are_alphabetical(self):
        self.page.get_by_role('tab', name='Clock', exact=True).click()
        tiles = self.page.locator('#control-face button strong')
        expect(tiles).to_have_count(7)
        self.assertEqual(tiles.all_text_contents(),
                         ['Analog', 'Digital', 'Lifting', 'Motion', 'Rotation', 'Sand', 'Sand(min)'])
        self.assertEqual(self.errors, [])

    def test_music_collections_filter_locally_in_alphabetical_order(self):
        p = self.page
        p.get_by_role('tab', name='Music', exact=True).click()
        panel = p.get_by_role('tabpanel', name='Music', exact=True)
        picker = panel.get_by_role('combobox', name='Music collection')
        tiles = panel.locator('#control-effect button strong')
        factory = ['Block', 'Box', 'Color Spectrum', 'Column', 'Glow', 'Heartbeat',
                   'Illusion', 'Ripple', 'Seesaw', 'Soundtrack', 'Sparks', 'Spectrum']
        expect(tiles).to_have_text(factory)
        expect(picker).to_have_value('factory')
        expect(picker.locator('option')).to_have_text(['Factory', 'New'])
        expect(panel.locator('select')).to_have_count(1)  # Music has no category.
        api = []
        p.on('request', lambda req: api.append(req.url) if '/api/' in req.url else None)
        picker.select_option(label='New')  # This catalog advertises no authored effects.
        expect(tiles).to_have_count(0)
        expect(panel.locator('#control-music-count')).to_have_text('0')
        expect(panel.locator('#control-music-hint')).not_to_contain_text('Connect a device')
        picker.select_option(label='Factory')
        expect(tiles).to_have_text(factory)
        expect(panel.locator('#control-music-count')).to_have_text('12')
        self.assertEqual(api, [])
        self.assertEqual(self.errors, [])

    def test_sound_terrain_preview_and_disconnected_click_are_local(self):
        p = self.page
        p.route(URL+'api/studio/modes', lambda r: r.fulfill(json={
            'policy': 'bundled', 'presets': [*MODES, 'sound-terrain', 'shockwave']}))
        p.reload()
        p.get_by_role('tab', name='Music', exact=True).click()
        picker = p.get_by_role('combobox', name='Music collection')
        tiles = p.get_by_role('group', name='Visualizer effect').get_by_role('button')
        expect(tiles).to_have_count(12)
        count = p.locator('#control-music-count')
        expect(count).to_have_role('status')
        expect(count).to_be_visible()
        expect(count).to_have_text('12')
        factory = [b.get_attribute('aria-label') for b in tiles.all()]
        api = []
        p.on('request', lambda req: api.append(req.url) if '/api/' in req.url else None)
        picker.select_option(label='New')
        expect(tiles).to_have_count(2)
        expect(count).to_have_text('2')
        self.assertEqual(tiles.locator('strong').all_text_contents(), ['Shockwave', 'Sound Terrain'])
        marks = p.locator('#control-effect button[aria-pressed], #control-effect .preset-check')
        expect(marks).to_have_count(0)
        for index, (slug, title) in enumerate([('shockwave', 'Shockwave'), ('sound-terrain', 'Sound Terrain')]):
            tile = tiles.nth(index)
            expect(tile).to_have_accessible_name(title)
            expect(tile).to_be_disabled()
            image = tile.locator('img')
            poster, motion = (f'preset-previews/{slug}.' + ext for ext in ('png', 'webp'))
            def decoded(src):
                expect(image).to_have_attribute('src', src)
                image.evaluate('img => img.decode()')
            p.emulate_media(reduced_motion='no-preference')
            decoded(poster)
            tile.hover(); decoded(motion)
            p.mouse.move(0, 0); decoded(poster)
            picker.focus()
            for _ in range(index + 1): p.keyboard.press('Tab')
            expect(tile).to_be_focused(); decoded(motion)
            p.emulate_media(reduced_motion='reduce'); decoded(poster)
            tile.press('Enter'); tile.click(force=True)
        picker.select_option(label='Factory')
        expect(tiles).to_have_count(12)
        self.assertEqual([b.get_attribute('aria-label') for b in tiles.all()], factory)
        self.assertEqual(api, [])
        self.assertEqual(self.errors, [])

    def test_verified_sound_terrain_click_posts_one_music_start_with_current_levels(self):
        p = self.page
        ip, token = '192.168.42.32', 'verified-music-fixture'
        device = dict(ipAddress=ip, source='device-status', name='Fixture',
                      firmwareVersionHigh=2, firmwareVersionLow=10, modeSelection=token)
        p.route(URL+'api/studio/modes', lambda r: r.fulfill(json={
            'policy': 'bundled', 'presets': [*MODES, 'sound-terrain', 'shockwave']}))
        p.route(URL+'api/probe', lambda r: r.fulfill(json={'ok': True, 'device': device}))
        p.route(URL+'api/studio/modes/start', lambda r: r.fulfill(json={
            'ok': True, 'modeAckVerified': True, 'preset': 'sound-terrain'}))
        p.route(URL+'api/saved-tittles', lambda r: r.fulfill(json={'tittles': [{'ipAddress': ip, 'name': 'Fixture'}]})
                if r.request.method == 'GET' else r.fallback())
        p.reload()  # A sole saved fixture is probed on startup; it is not itself a selection.
        expect(p.locator('#device-power')).to_be_enabled()
        expect(p.get_by_role('combobox', name='Device', exact=True)).to_have_value(ip)
        p.get_by_role('tab', name='Music', exact=True).click()
        expect(p.get_by_role('button', name='Glow', exact=True)).to_be_enabled()
        api = []
        p.on('request', lambda req: api.append((req.method, req.url, req.post_data_json))
             if '/api/' in req.url else None)
        picker = p.get_by_role('combobox', name='Music collection')
        picker.select_option(label='New'); picker.select_option(label='Factory')
        p.get_by_label('Brightness', exact=True).fill('87')
        p.get_by_label('Microphone sensitivity').fill('61')
        picker.select_option(label='New')
        self.assertEqual(api, [])
        p.get_by_role('button', name='Sound Terrain', exact=True).click()
        expect(p.locator('#power-status')).to_have_text('Sound Terrain command acknowledged.')
        marks = p.locator('#control-effect button[aria-pressed], #control-effect .preset-check')
        expect(marks).to_have_count(0)
        picker.select_option(label='Factory')
        expect(p.get_by_role('button', name='Glow', exact=True)).to_be_enabled()
        picker.select_option(label='New')
        expect(p.get_by_role('button', name='Sound Terrain', exact=True)).to_be_enabled()
        expect(marks).to_have_count(0)
        self.assertEqual(api, [('POST', URL+'api/studio/modes/start', {
            'ip': ip, 'selection': token, 'preset': 'sound-terrain', 'intensity': 87, 'sensitivity': 61})])
        self.assertEqual(self.errors, [])

    def test_music_sample_respects_motion_preference(self):
        p = self.page
        p.get_by_role('tab', name='Music', exact=True).click()
        tile=p.get_by_role('button',name='Glow',exact=True);active=tile.locator('img')
        expect(active).to_have_attribute('src','preset-previews/glow.png')
        p.emulate_media(reduced_motion='no-preference');tile.hover()
        expect(active).to_have_attribute('src','preset-previews/glow.webp');active.evaluate('i=>i.decode()')
        expect(p.locator('#control-effect img[src$=".webp"]')).to_have_count(1)
        p.emulate_media(reduced_motion='reduce');expect(active).to_have_attribute('src','preset-previews/glow.png')
        p.get_by_label('Microphone sensitivity').fill('0');expect(p.locator('#control-sensitivity-value')).to_have_text('0')
        self.assertFalse(self.errors, self.errors)

    def test_live_modes_share_tracks(self):
        p = self.page
        factory, new = catalog('factory-pack'), catalog('originals')
        collection, category, count = (p.locator('#' + name) for name in ('library-collection', 'factory-category', 'library-count'))
        for width in WIDTHS:
            with self.subTest(width=width):
                p.set_viewport_size({'width': width, 'height': 800})
                p.get_by_role('tab', name='Clock', exact=True).click()
                origin = self.geometry('#control-face', 7, width)
                expect(collection).to_be_hidden()
                expect(p.get_by_label('Brightness',exact=True)).to_be_visible()
                expect(p.locator('#control-clock-time')).to_be_visible()
                expect(p.locator('#panel-clock')).not_to_contain_text('Selected preset', use_inner_text=True)
                p.get_by_role('tab', name='Music', exact=True).click()
                self.assertEqual(self.geometry('#control-effect', 12, width), origin)
                expect(collection).to_be_hidden()
                expect(p.locator('#panel-music')).not_to_contain_text('Selected preset', use_inner_text=True)
                for label in ('Brightness', 'Microphone sensitivity'):
                    expect(p.get_by_role('slider',name=label,exact=True)).to_be_visible()
                p.get_by_role('tab', name='Animation', exact=True).click()
                collection.select_option('factory')
                level=p.locator('#header-brightness');level.fill('0')
                expect(p.locator('#panel-animation .factory-image img').first).to_have_css('filter','none');level.fill('255')
                expect(collection.locator('option')).to_have_text(['Factory', 'New'])
                expect(category.locator('option:checked')).to_have_text('All categories')
                expect(category).to_have_value('')
                self.assertEqual(self.geometry('#factory-tools .factory-grid', len(factory), width), origin)
                expect(count).to_have_text(str(len(factory)))
                heading = p.get_by_role('heading', name='Animations', exact=True)
                boxes = [loc.bounding_box() for loc in (heading, collection, category, count)]
                for a,b in zip(boxes, boxes[1:]):
                    self.assertLessEqual(a['x']+a['width'], b['x'])
                    self.assertLess(max(a['y'],b['y']), min(a['y']+a['height'],b['y']+b['height']))
                credit = p.get_by_text('Factory animations copyright 2016 SPIN-R Ltd.', exact=True)
                expect(credit).to_be_visible()
                self.assertGreaterEqual(credit.bounding_box()['y'], p.locator('#factory-tools .factory-grid').evaluate('g=>g.getBoundingClientRect().bottom'))
                group = factory[0]['group']
                category.select_option(label=group)
                self.assertEqual(self.geometry('#factory-tools .factory-grid', sum(r['group']==group for r in factory), width), origin)
                category.select_option('')
                collection.select_option('originals')
                expect(category).to_be_hidden()
                self.assertEqual(self.geometry('#originals-library .factory-grid', len(new), width), origin)
                expect(count).to_have_text(str(len(new)))
                expect(credit).to_be_hidden()
                expect(p.locator('footer').get_by_role('link', name='GitHub')).to_be_visible()
        self.assertFalse(self.errors, self.errors)


if __name__ == '__main__':
    unittest.main()