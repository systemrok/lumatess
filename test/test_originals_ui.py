"""Offline browser regressions: python test/test_originals_ui.py (requires Playwright).
Set CHROMIUM_EXECUTABLE to use a system Chromium. Every request is intercepted.
"""
import json
import mimetypes
import os
from pathlib import Path
import unittest

from playwright.sync_api import sync_playwright, expect

PUBLIC = Path(__file__).resolve().parents[1] / 'app/public'
URL = 'http://studio.invalid/lumatess/'
RESOURCES = PUBLIC.parent / 'resources'
ROWS = json.loads((RESOURCES / 'originals/manifest.json').read_text('utf-8'))['animations']
CATALOG = json.loads((RESOURCES / 'factory-pack/manifest.json').read_text('utf-8'))['animations']
FACTORY = CATALOG[:len(ROWS)]
IMAGES = {f"originals/{row['slug']}/{kind}.webp" for row in ROWS for kind in ('poster', 'motion')}
IMAGES.update('factory-pack/' + row[k] for row in CATALOG for k in ('poster','motion') if row.get(k))
SCENE = 'title Saved draft\nloop 2\ntick 100\npoint 1 1 1 255 0 0'


class Studio(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw = sync_playwright().start()
        edge = Path('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
        cls.browser = cls.pw.chromium.launch(ignore_default_args=['--hide-scrollbars'], executable_path=os.environ.get('CHROMIUM_EXECUTABLE') or (str(edge) if edge.exists() else None))

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()

    def setUp(self):
        self.cx = self.browser.new_context(viewport={'width': 390, 'height': 844}, service_workers='block')
        self.addCleanup(self.cx.close)
        self.page = self.cx.new_page()
        self.page.set_default_timeout(3000)
        self.rows = list(ROWS)
        self.factory = FACTORY
        self.requests, self.blocked, self.errors, self.allowed_posts = [], [], [], {}
        self.saved_tittles = []
        self.page.on('pageerror', lambda e: self.errors.append(str(e)))
        self.cx.route('**/*', self.route)
        self.page.goto(URL + '#control')

    def tearDown(self):
        self.assertEqual(self.blocked, [])
        self.assertEqual(self.errors, [])

    def route(self, route):
        req = route.request
        path = req.url.removeprefix(URL)
        self.requests.append((req.method, path, req.post_data_json if req.post_data else None))
        data = {'api/setup/capabilities': {'enabled': False}, 'api/studio/model': {'configured': True, 'model': 'fixture'},
                'api/studio/scenes': {'scenes': [{'id': 'saved', 'revision': 1, 'title': 'Saved draft', 'source': SCENE}]},
                'factory-pack/manifest.json': {'animations': self.factory},
                'originals/manifest.json': {'animations': self.rows}}
        data.update({'api/studio/modes': {'presets': []}, 'api/interfaces': {'interfaces': []}, 'api/saved-tittles': {'tittles': self.saved_tittles}})
        if req.method == 'POST' and path in self.allowed_posts:
            reply = self.allowed_posts.pop(path)
            if path == 'api/saved-tittles': self.saved_tittles = reply['tittles']
            route.fulfill(json=reply); return
        if req.method == 'GET' and path in data:
            route.fulfill(json=data[path]); return
        if req.method == 'GET' and path.partition('?')[0] in IMAGES:
            route.fulfill(path=RESOURCES / path.partition('?')[0], content_type='image/webp'); return
        if req.method == 'GET' and not path:
            route.fulfill(path=PUBLIC / 'studio.html',content_type='text/html'); return
        if req.method == 'GET' and '/' not in path and (PUBLIC / path).is_file():
            route.fulfill(path=PUBLIC / path, content_type='text/javascript' if path.endswith('.js') else mimetypes.guess_type(path)[0]); return
        self.blocked.append((req.method, path)); route.abort()

    def button(self, name):
        return self.page.get_by_role('button', name=name, exact=True)

    def tab(self, name):
        self.page.get_by_role('navigation').get_by_text(name, exact=True).click()

    def animation(self):
        self.page.get_by_role('tab',name='Animation',exact=True).click()

    def open_originals(self):
        self.animation(); self.collection('originals')

    def collection(self, value):
        self.page.locator('#library-collection').select_option(value)

    def paths(self):
        return [p for _, p, _ in self.requests]

    def assert_plain_gallery(self):
        panel = self.page.locator('#panel-animation')
        expect(panel.locator('.factory-card[aria-pressed], .factory-card[aria-selected], .preset-check')).to_have_count(0)

    def test_factory_tile_activates_in_place_without_a_device(self):
        self.animation()
        row = FACTORY[0]
        card = self.page.locator('#factory-tools .factory-card').filter(has_text=row['name'])
        card.click()
        self.assert_plain_gallery()
        expect(card).to_have_accessible_name(row['name'])
        expect(self.page.locator('.animation-feedback')).not_to_be_visible()
        expect(card.locator('.preset-caption strong')).to_have_text(row['name'])
        expect(card.locator('.preset-caption')).to_have_text(row['name'])
        expect(self.page.get_by_role('dialog')).to_have_count(0)
        expect(card.locator('img')).to_have_attribute('src', 'factory-pack/'+row['motion']+'?v='+row['motionSha256'])
        self.page.mouse.move(0,0)
        expect(card.locator('img')).to_have_attribute('src', 'factory-pack/'+row['poster']+'?v='+row['posterSha256'])
        card.hover()
        self.page.emulate_media(reduced_motion='reduce')
        expect(card.locator('img')).to_have_attribute('src', 'factory-pack/'+row['poster']+'?v='+row['posterSha256'])
        self.assertFalse(any(m != 'GET' for m, _, _ in self.requests))

    def test_library_sections_and_static_cards(self):
        self.animation()
        expect(self.page.locator('#library-collection')).to_have_value('factory')
        expect(self.page.locator('#factory-tools').get_by_text(FACTORY[0]['name'], exact=True)).to_be_visible()
        expect(self.button('My scenes')).to_have_count(0)
        self.assertFalse(any(p.startswith('originals/') for p in self.paths()))
        self.collection('originals')
        expect(self.page.locator('#library-collection')).to_have_value('originals')
        cards = self.page.locator('#originals-library button.factory-card')
        expect(cards).to_have_count(len(ROWS))
        self.assert_plain_gallery()
        ordered = sorted(ROWS, key=lambda row: row['title'].casefold())
        for card, row in zip(cards.all(), ordered, strict=True):
            expect(card.locator('.preset-caption')).to_have_text(row['title'])
            expect(card).to_have_accessible_name(row['title'])
            expect(card.locator('img')).to_have_attribute('loading', 'lazy')
            expect(card.locator('img')).to_have_attribute('src', f"originals/{row['slug']}/poster.webp")
        panel = self.page.locator('#originals-library')
        expect(panel.locator('h2:visible')).to_have_count(0)
        expect(self.page.locator('#library-count')).to_have_text(str(len(ROWS)))
        expect(self.button('Open Saved draft')).not_to_be_visible()
        self.assertEqual(self.paths().count('originals/manifest.json'), 1)
        self.assertFalse(any(p.endswith('motion.webp') for p in self.paths()))
        self.collection('factory'); expect(self.page.locator('#factory-tools').get_by_text(FACTORY[0]['name'], exact=True)).to_be_visible()


    def test_factory_geometry_on_phone_and_desktop(self):
        def geometry(panel):
            cards = self.page.locator(panel + ' .factory-card')
            expect(cards).to_have_count(len(ROWS))
            # Layout can precede the viewport observer's first source assignment.
            image=cards.first.locator('img[src]')
            expect(image).to_be_visible()
            image.evaluate('img => img.decode()')
            self.assertGreater(image.evaluate('img=>img.naturalWidth'),0)
            return cards.evaluate_all("""cards => {
                const boxes = cards.map(c => c.getBoundingClientRect());
                const card = boxes[0], grid = getComputedStyle(cards[0].parentNode);
                const image = cards[0].querySelector('.factory-image').getBoundingClientRect();
                return {columns:boxes.filter(b => b.top === card.top).length,
                    x:card.x, width:card.width, height:card.height, imageHeight:image.height,
                    gap:grid.gap, overflow:document.documentElement.scrollWidth > innerWidth};
            }""")

        self.animation()
        for width, height in [(390, 844), (1280, 900)]:
            with self.subTest(width=width):
                self.page.set_viewport_size({'width': width, 'height': height})
                self.collection('factory')
                factory = geometry('#factory-tools')
                self.collection('originals')
                originals = geometry('#originals-library')
                self.assertGreaterEqual(factory['columns'], 2)
                self.assertFalse(originals['overflow'])
                # A wrapped caption may increase row height; the art must not resize.
                for geom in (originals, factory):
                    self.assertGreaterEqual(geom['height'], geom['imageHeight']+38-.1)
                for key in ['columns', 'x', 'width', 'imageHeight', 'gap']:
                    self.assertEqual(originals[key], factory[key], (key, originals, factory))

    def test_collection_bar_and_grid_anchors(self):
        self.factory = CATALOG
        self.animation()
        p = self.page
        # Force a classic scrollbar even on hosts configured for overlay scrollbars.
        p.add_style_tag(content='::-webkit-scrollbar { width:15px }')
        def bounds(loc):
            return loc.evaluate('e => {const {x,y,width,right,bottom}=e.getBoundingClientRect(); return {x,y,width,right,bottom}}')
        def capture(name):
            if folder := os.environ.get('LUMATESS_LIBRARY_CAPTURES'):
                dest = Path(folder); dest.mkdir(parents=True, exist_ok=True)
                p.screenshot(path=dest / f'{width}-{name}.png')
        category = p.locator('#factory-category'); library = p.locator('#library-collection')
        measurements = {}
        for width, height in [(320,640), (390,844), (960,800), (1280,900)]:
            with self.subTest(width=width):
                p.set_viewport_size({'width':width,'height':height}); self.collection('factory')
                cards = p.locator('#factory-tools .factory-card:visible')
                expect(cards).to_have_count(len(CATALOG)); first = bounds(cards.first)
                bar = [bounds(x) for x in (library, category, p.locator('#library-count'))]
                for left, right in zip(bar, bar[1:]):
                    self.assertLessEqual(left['right'],right['x']); self.assertLess(right['y'],left['bottom'])
                capture('factory'); category.select_option('12 constellations')
                self.assertEqual(bounds(cards.first), first)
                capture('filtered'); category.select_option(''); self.assertEqual(bounds(cards.first),first)
                self.collection('originals'); expect(category).to_be_hidden()
                item=p.locator('#originals-library .factory-card').first; expect(item).to_be_visible()
                for key in ('x','y','width','right'):
                    self.assertEqual(bounds(item)[key], first[key])
                measurements[width]=dict(factory=first, originals=bounds(item), controls=bar)
                capture('originals'); self.assertFalse(p.evaluate('document.documentElement.scrollWidth>innerWidth'))
        if folder := os.environ.get('LUMATESS_LIBRARY_CAPTURES'):
            (Path(folder) / 'geometry.json').write_text(json.dumps(measurements, indent=2), encoding='utf-8')

    def test_originals_use_factory_collation_on_display_titles(self):
        # Neither manifest order, slug order nor case-sensitive sorting matches this sequence.
        self.rows = [dict(row, title=title) for row, title in zip(ROWS,
            ['Zulu', 'alpha', 'Éclair', 'Bravo', 'golf', 'Delta', 'Hotel', 'Foxtrot'], strict=True)]
        self.open_originals()
        labels = self.page.locator('#originals-library .preset-caption strong')
        expect(labels).to_have_count(8)
        self.assertEqual(labels.all_text_contents(),
                         ['alpha', 'Bravo', 'Delta', 'Éclair', 'Foxtrot', 'golf', 'Hotel', 'Zulu'])

    def test_factory_collation_ties_use_numeric_id(self):
        # The real pack has no tied names. Use reverse ID order and base-equivalent labels.
        self.factory = [{'id': 2188, 'name': 'écho', 'group': 'Café'},
                        {'id': 94, 'name': 'ECHO', 'group': 'cafe'}]
        self.animation()
        expect(self.page.locator('#factory-tools .factory-card strong')).to_have_text(['ECHO', 'écho'])

    def test_filter_navigation_never_sends(self):
        self.factory = CATALOG; self.animation()
        category = self.page.locator('#factory-category')
        cards = self.page.locator('#factory-tools .factory-card:visible')
        expected = self.page.evaluate("""rows => {
            const {compare} = new Intl.Collator('en', {sensitivity: 'base'});
            return rows.sort((a,b) => compare(a.name,b.name) || a.id-b.id);
        }""", CATALOG)
        expect(cards).to_have_count(138)
        expect(cards.locator('strong')).to_have_text([r['name'] for r in expected]); expect(cards.locator('small')).to_have_count(0)
        for group in sorted({r['group'] for r in expected}):
            category.select_option(group); subset = [r['name'] for r in expected if r['group']==group]
            expect(cards.locator('strong')).to_have_text(subset); expect(self.page.locator('#library-count')).to_have_text(str(len(subset)))
        self.collection('originals'); expect(category).to_be_hidden(); self.tab('Settings')
        self.page.go_back(); expect(self.page.locator('#originals-library')).to_be_visible()
        self.collection('factory'); expect(cards).to_have_count(len(subset)); category.select_option('')
        expect(cards).to_have_count(138)
        self.assertFalse(any(m!='GET' for m,_,_ in self.requests))
        self.assertFalse(any('excerpt.webp' in path or 'motion.webp' in path for path in self.paths()))

    def test_no_active_tile_on_collection_or_tab_return(self):
        self.open_originals(); row=ROWS[2]; card=self.button(row['title'])
        self.page.locator('#library-collection').press('Tab'); card.focus(); card.press('Enter')
        expect(card.locator('img')).to_have_attribute('src',f"originals/{row['slug']}/motion.webp")
        expect(self.page.get_by_role('dialog')).to_have_count(0)
        self.collection('factory'); factory=self.button(FACTORY[0]['name']); factory.click()
        self.assert_plain_gallery()
        self.collection('originals'); self.tab('Lamp'); self.animation()
        expect(card).to_be_visible(); self.assert_plain_gallery()
        expect(card.locator('img')).to_have_attribute('src',f"originals/{row['slug']}/poster.webp")
        self.page.emulate_media(reduced_motion='reduce'); card.click()
        self.assert_plain_gallery(); expect(card.locator('img')).to_have_attribute('src',f"originals/{row['slug']}/poster.webp")
        self.assertFalse(any(m!='GET' for m,_,_ in self.requests))

    def connect(self):
        self.tab('Settings'); self.page.get_by_label('IP ADDRESS').fill('192.0.2.10')
        device = {'ipAddress': '192.0.2.10', 'port': 9999, 'name': 'Fixture', 'source': 'device-status'}
        self.allowed_posts['api/probe'] = {'device': device}
        self.allowed_posts['api/saved-tittles'] = {'tittles': [device]}
        self.button('Probe and select').click(); expect(self.page.get_by_text('Selected: Fixture · 192.0.2.10:9999')).to_be_visible()

    def test_play_is_explicit_and_sends_only_original_slug(self):
        self.connect()
        header=self.page.locator('header').get_by_role('combobox',name='Device',exact=True)
        expect(header.locator('option:checked')).to_have_text('Fixture · 192.0.2.10');self.tab('Lamp')
        for width in (320,390,1280):
            self.page.set_viewport_size({'width':width,'height':844})
            tabs=self.page.get_by_role('tablist',name='Pages').bounding_box()
            self.assertAlmostEqual(tabs['x'],self.page.locator('main').bounding_box()['x'],delta=1)
            self.assertLessEqual(header.bounding_box()['x']+header.bounding_box()['width'],width)
            self.assertEqual(self.page.locator('[data-mode-panel] > h2:visible').count(),0)
            self.assertFalse(self.page.evaluate('document.documentElement.scrollWidth>innerWidth'))
        header.select_option(label='Manage devices…');expect(self.page.locator('#device')).to_be_visible()
        self.open_originals(); play=self.button(ROWS[3]['title'])
        expect(self.page.locator('#panel-animation .studio-play-button')).to_have_count(0)
        self.assertNotIn('api/studio/device/play', self.paths())
        cached={'ok':True,'originalSlug':ROWS[3]['slug'],'outcome':'selected-cached','uploadPackets':0}
        self.allowed_posts['api/studio/device/play'] = cached
        play.press('Enter'); self.assert_plain_gallery()
        receipt='New: command acknowledged · '+ROWS[3]['title']
        expect(self.page.locator('#selection-mode')).to_have_text(receipt)
        self.allowed_posts['api/off']={'ok':True,'responseHex':'00 00 10 00 0d 0a'}
        self.page.locator('#device-power').click();expect(self.page.locator('#selection-mode')).to_have_text('Acknowledged: Off')
        self.allowed_posts['api/studio/device/play']=cached;self.page.locator('#device-resume').click()
        expect(self.page.locator('#selection-mode')).to_have_text(receipt)
        first={'ip':'192.0.2.10','brightness':255,'originalSlug':ROWS[3]['slug']}
        self.assertEqual([body for method,p,body in self.requests if p=='api/studio/device/play'],[first,dict(first,cacheOnly=True)])


    def explicit_lamp(self):
        ip=self.page.locator('#active-device').input_value();level=int(self.page.locator('#header-brightness').input_value())
        self.allowed_posts['api/light']={'ok':True,'responseHex':'00 00 10 00 0d 0a'}
        n=len(self.requests);self.page.locator('#device-resume').click()
        expect(self.page.locator('#selection-mode')).to_have_text('Acknowledged: Lamp')
        self.assertEqual([r for r in self.requests[n:] if r[0]=='POST'],[('POST','api/light',dict(ip=ip,red=255,green=106,blue=0,intensity=level))])

    def test_original_slug_must_match_before_power_can_resume(self):
        self.connect();self.open_originals();card=self.button(ROWS[0]['title'])
        self.allowed_posts['api/studio/device/play']={'ok':True,'originalSlug':ROWS[1]['slug'],'outcome':'selected-cached','uploadPackets':0}
        card.click();expect(self.page.locator('#power-status')).to_contain_text('No matching New receipt')
        self.page.locator('#header-brightness').fill('41');on=self.page.locator('#device-resume')
        expect(on).to_have_attribute('aria-pressed','false');self.explicit_lamp()
        self.assertEqual(self.paths().count('api/studio/device/play'),1)

    def test_pending_tile_blocks_both_collections_and_surfaces_ack_failure(self):
        self.factory=CATALOG; self.page.set_viewport_size({'width':1280,'height':900})
        self.connect(); self.animation(); card=self.page.locator('#factory-tools .factory-card').nth(5)
        row=next(r for r in CATALOG if r['name']==card.get_attribute('aria-label'))
        held=[]; self.page.route('**/api/studio/device/play',lambda r:held.append(r))
        with self.page.expect_request('**/api/studio/device/play',timeout=3000): card.click()
        before=card.bounding_box(); self.collection('originals'); new=self.button(ROWS[0]['title']); new.click()
        self.assert_plain_gallery(); self.collection('factory'); card.click()
        self.assertEqual([r.request.post_data_json for r in held],[{'id':row['id'],'ip':'192.0.2.10','brightness':255}])
        held[0].fulfill(status=502,json={'ok':False,'error':'Selection ACK missing'})
        error=self.page.locator('#header-status #power-status'); expect(error).to_contain_text('Selection ACK missing')
        self.assertEqual(card.bounding_box(),before)
        expect(self.page.locator('main')).not_to_contain_text('Selection ACK missing')
        self.tab('Settings'); self.page.go_back(); expect(card).to_be_visible(); self.assert_plain_gallery()
        self.explicit_lamp()
        self.assertEqual(len(held),1)

    def test_late_ack_cannot_advance_the_new_peer_or_replay_a_selection(self):
        self.connect(); self.animation(); row=FACTORY[0]; card=self.button(row['name'])
        held=[]; self.page.route('**/api/studio/device/play',lambda r:held.append(r))
        with self.page.expect_request('**/api/studio/device/play'): card.click()
        self.tab('Settings'); self.page.get_by_label('IP ADDRESS').fill('192.0.2.11')
        other={'ipAddress':'192.0.2.11','name':'Other fixture','source':'device-status'}
        self.allowed_posts['api/probe']={'device':other}; self.allowed_posts['api/saved-tittles']={'tittles':[other]}
        self.button('Probe and select').click(); expect(self.page.get_by_text('Selected: Other fixture · 192.0.2.11:9999')).to_be_visible()
        with self.page.expect_response('**/api/studio/device/play'): held[0].fulfill(json={'ok':True})
        self.animation(); expect(card).to_be_visible(); self.assert_plain_gallery()
        self.explicit_lamp()
        self.assertEqual([r.request.post_data_json for r in held],[{'ip':'192.0.2.10','id':row['id'],'brightness':255}])
        with self.page.expect_request('**/api/studio/device/play'): card.click()
        self.assertEqual(held[1].request.post_data_json,{'ip':'192.0.2.11','id':row['id'],'brightness':255})
        held[1].fulfill(json={'ok':True,'outcome':'selected-cached','id':row['id'],'uploadPackets':0}); expect(self.page.locator('#selection-mode')).to_have_text('Factory: command acknowledged · '+row['name'])

    def test_ack_on_a_then_switch_to_b_never_highlights_or_replays(self):
        a,b = '192.0.2.10','192.0.2.11'
        devices = [dict(ipAddress=ip,name=name,source='device-status',port=9999) for ip,name in [(a,'Desk'),(b,'Shelf')]]
        self.saved_tittles = devices
        self.page.reload(); self.animation()
        menu = self.page.get_by_role('combobox',name='Device',exact=True)
        def choose(device):
            self.allowed_posts['api/saved-tittles'] = {'tittles':devices}
            self.allowed_posts['api/probe'] = {'device':device}
            menu.select_option(device['ipAddress'])
            expect(self.page.locator('#power-status')).to_contain_text(device['name']+' connected')
            expect(self.page.locator('#device-power')).to_be_enabled()
        choose(devices[0]); row = FACTORY[0]; card = self.button(row['name'])
        self.allowed_posts['api/studio/device/play'] = dict(ok=True,id=row['id'],outcome='selected-cached',uploadPackets=0)
        card.click(); expect(self.page.locator('#selection-mode')).to_have_text('Factory: command acknowledged · '+row['name'])
        choose(devices[1]); expect(menu).to_have_value(b)
        expect(self.page.locator('#selection-mode')).to_have_text('Mode not reported')
        self.page.mouse.move(0,0); expect(card.locator('img')).to_have_attribute('src','factory-pack/'+row['poster']+'?v='+row['posterSha256'])
        self.collection('originals'); self.button(ROWS[0]['title']).hover(); self.tab('Lamp'); self.animation()
        self.collection('factory'); expect(card).to_be_visible(); self.assert_plain_gallery()
        self.assertEqual([path for method,path,_ in self.requests if method!='GET'], [
            'api/probe','api/saved-tittles','api/studio/device/play','api/probe','api/saved-tittles'])
        self.assertEqual([body for _,path,body in self.requests if path=='api/studio/device/play'],
                         [{'ip':a,'id':row['id'],'brightness':255}])

    def test_original_refusals_show_stage_in_header_without_replay(self):
        self.connect(); self.open_originals(); card=self.button(ROWS[0]['title']); calls=[]
        for code,summary,detail in [('cube_identity','not sent','Cannot identify this Tittle. Nothing sent. Open Settings → Probe and select.'),
                            ('unverified_slot','not sent','Stored copy unverified. Choose a different animation.'),
                            ('unverified_cache','cache unverified','Cached scene selected; contents unverified. No upload sent.'),
                            ('unverified_cache','cache unverified','No confirmed slot for this animation. Nothing sent.')]:
            def reply(route):
                calls.append(route.request.post_data_json)
                route.fulfill(status=409,json={'ok':False,'code':code,'error':detail})
            self.page.route('**/api/studio/device/play',reply)
            card.click()
            expect(self.page.locator('#power-status')).to_have_text(f"New: {summary} · {ROWS[0]['title']}. {detail}",timeout=1500)
            self.page.unroute('**/api/studio/device/play',reply)
        self.assertEqual(calls,[{'ip':'192.0.2.10','originalSlug':ROWS[0]['slug'],'brightness':255}]*4)

    def test_shared_sender_requires_reviewed_replacement(self):
        # Mount the production managed sender without the retired personal-library screen.
        bodies=[]
        def reply(route):
            bodies.append(route.request.post_data_json)
            if 'replacement' in bodies[-1]: route.fulfill(json={'ok':True})
            else: route.fulfill(status=409,json={'code':'replacement_required','choices':[{'token':'one-token','label':'Old scene'}]})
        self.page.route('**/api/studio/device/play',reply)
        self.page.evaluate("""async ()=>{
          const {mountDevicePlay}=await import('./studio-play.js');
          const host=document.createElement('div'); document.body.append(host);
          const peer={ip:'192.0.2.10',ipAddress:'192.0.2.10',port:9999,name:'Fixture'};
          mountDevicePlay(host,{getTarget:()=>peer,selection:{sceneId:'saved',revision:3},name:'Saved scene'});
        }""")
        play=self.button('Play on device: Saved scene'); play.click(); confirm=self.button('Confirm replacement')
        expect(confirm).to_be_disabled(); chooser=self.page.get_by_label('Animation to replace'); chooser.select_option('one-token')
        self.button('Cancel replacement').click(); body={'ip':'192.0.2.10','sceneId':'saved','revision':3}; self.assertEqual(bodies,[body])
        play.click(); chooser.select_option('one-token'); expect(self.page.get_by_text('Replace “Old scene” with “Saved scene” on Fixture (192.0.2.10)?')).to_be_visible()
        confirm.click(); expect(self.page.locator('.studio-play-status')).to_contain_text('acknowledged')
        self.assertEqual(bodies,[body,body,{**body,'replacement':'one-token'}])

    def test_suspect_factory_asset_is_not_a_source_of_playback_authority(self):
        row=dict(FACTORY[0], original='../unexpected.bin',poster='https://invalid.example/poster',motion='/elsewhere.webp')
        self.factory=[row]; self.connect(); self.animation(); card=self.button(row['name']); card.click()
        expect(card.locator('img')).to_have_count(0)
        expect(self.page.locator('#header-status #power-status')).to_contain_text('Nothing sent')
        self.assertNotIn('api/studio/device/play',self.paths())

    def test_corrupt_collection_never_loads_assets_and_can_retry(self):
        self.rows[4] = dict(ROWS[4], slug='../escape')
        self.open_originals(); expect(self.button('Retry')).to_be_visible()
        self.assertEqual([p for p in self.paths() if p.startswith('originals/')], ['originals/manifest.json'])
        self.rows = ROWS[:-1]; self.button('Retry').click(); expect(self.button('Retry')).to_be_visible()
        self.rows = ROWS; self.button('Retry').click()
        expect(self.page.locator('#originals-library button.factory-card')).to_have_count(len(ROWS))

    def test_first_level_navigation(self):
        nav=self.page.get_by_role('navigation', name='Main', exact=True)
        tabs=nav.get_by_role('tab'); names=['Lamp','Clock','Music','Animation','Weather','Settings']
        expect(tabs).to_have_text(names,timeout=1200)
        expect(self.page).to_have_url(URL+'#lamp')  # old #control entry is canonicalized
        for width in (320,390,580,581,730,731,1240):
            self.page.set_viewport_size({'width':width,'height':840})
            boxes=[t.bounding_box() for t in tabs.all()]
            self.assertEqual(len({r['y'] for r in boxes}),2 if width<=580 else 1)
            if width<=580:
                brand=self.page.locator('.brand').bounding_box();picker=self.page.locator('#active-device').bounding_box()
                self.assertLess(abs(brand['y']+brand['height']/2-picker['y']-picker['height']/2),1)
                self.assertGreaterEqual(self.page.locator('#device-power').bounding_box()['y'],picker['y']+picker['height'])
            for i,r in enumerate(boxes):
                self.assertGreaterEqual(r['height'],44);self.assertLessEqual(r['x']+r['width'],width)
                self.assertTrue(tabs.nth(i).locator('svg').is_visible())
            for name in ('Settings','Clock','Music','Animation','Lamp'):
                tab=nav.get_by_role('tab',name=name,exact=True);tab.focus();tab.press('Enter')
                expect(self.page).to_have_url(URL+'#'+name.lower())
                expect(tab).to_have_attribute('aria-current','page');expect(tab).to_have_attribute('aria-selected','true')
                expect(tab).to_have_css('background-color','rgb(156, 235, 217)')
                expect(self.page).to_have_title('Lumatess · '+name)
                expect(self.page.get_by_role('tabpanel',name=name,exact=True)).to_be_visible()
            status=self.page.locator('#header-status').bounding_box();self.assertGreaterEqual(status['y'],max(r['y']+r['height'] for r in boxes))
        self.page.go_back();expect(self.page.get_by_role('tabpanel',name='Animation')).to_be_visible()
        self.page.go_forward();expect(self.page.get_by_role('tabpanel',name='Lamp')).to_be_visible()
        self.assertFalse(any(m!='GET' for m,_,_ in self.requests))

    def test_retired_views_and_factory_credit(self):
        expect(self.page.get_by_role('navigation').get_by_role('tab')).to_have_text(['Lamp','Clock','Music','Animation','Weather','Settings'])
        expect(self.page.get_by_role('combobox',name='Device',exact=True).locator('option:checked')).to_have_text('Not connected')
        for hash_,dest in [('create','lamp'),('control','lamp'),('device','settings'),('library','animation'),
                           ('lamp','lamp'),('settings','settings'),('clock','clock'),('music','music'),('animation','animation')]:
            self.page.goto(URL+'studio.html#'+hash_);self.page.reload()
            expect(self.page).to_have_url(URL+'studio.html#'+dest)
            expect(self.page.get_by_role('tabpanel',name=dest.title(),exact=True)).to_be_visible()
            expect(self.page.get_by_role('tab',name=dest.title(),exact=True)).to_have_attribute('aria-current','page')
            expect(self.page.locator('#revision-form, #model-settings-form')).to_have_count(0)
        self.assertFalse(any(m!='GET' for m,_,_ in self.requests))
        self.animation()
        grid = self.page.locator('#factory-tools .factory-grid')
        expect(grid.locator('button').first).to_be_visible()
        expect(self.page.get_by_role('heading',name='Factory animations')).to_have_count(0)
        credit = self.page.get_by_text('Factory animations copyright 2016 SPIN-R Ltd.',exact=True)
        expect(credit).to_be_visible()
        self.assertGreaterEqual(credit.bounding_box()['y'],grid.evaluate('e=>e.getBoundingClientRect().bottom')-1)
        self.collection('originals')
        expect(self.page.locator('#personal-view, #personal-library')).to_have_count(0)
        expect(credit).not_to_be_visible()
        self.assertFalse(any(p.startswith(('api/studio/model','api/studio/settings','api/studio/revise')) for p in self.paths()))


if __name__ == '__main__':
    unittest.main()
