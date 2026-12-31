"""Hydrated Studio, real artwork, all requests intercepted. Optional RC38_PREVIEW_EVIDENCE saves frame pairs."""
import io
import mimetypes
import os
import re
import subprocess
import sys
import unittest
from pathlib import Path
from urllib.parse import urlsplit
from PIL import Image, ImageChops
from playwright.sync_api import expect

if __package__:
    from . import test_unified_picker_layout as shell
else:
    import test_unified_picker_layout as shell

ROOT = shell.APP.parent
sys.path.insert(0, str(ROOT/'platforms/android-test'))
from studio_assets import PUBLIC, public_bytes


def show(p, mode):
    p.evaluate('mode=>location.hash=mode',mode);expect(p.locator('#panel-'+mode)).to_be_visible()


def snap(art):
    return Image.open(io.BytesIO(art.screenshot())).convert('RGB')


class Preview(unittest.TestCase):
    setUpClass = classmethod(shell.PickerLayout.setUpClass.__func__)
    route = shell.PickerLayout.route
    setUp = shell.PickerLayout.setUp

    def tearDown(self):
        self.assertEqual(self.errors, [])  # Includes every unexpected GET, POST and page error.

    def moving_pixels(self,tile,label):
        art=tile.locator('.factory-image');first=snap(art)
        for _ in range(8):
            self.page.wait_for_timeout(150);second=snap(art);diff=ImageChops.difference(first,second)
            pixels=sum(n for n,c in diff.getcolors(diff.width*diff.height) if max(c)>4)
            if pixels>8:break
        self.assertGreater(pixels,8,label)
        if folder:=os.getenv('RC38_PREVIEW_EVIDENCE'):
            out=Path(folder);out.mkdir(parents=True,exist_ok=True)
            sheet=Image.new('RGB',(first.width*2,first.height));sheet.paste(first);sheet.paste(second,(first.width,0))
            sheet.save(out/(label+'.png'))
        return pixels

    def test_empty_public_catalog_has_no_actionable_or_advertised_presets(self):
        p=self.page
        p.route('**/api/studio/modes',lambda r:r.fulfill(json={'presets':[], 'policy':'bundled'}))
        p.reload()
        for kind,grid in [('clock','face'),('music','effect')]:
            show(p,kind)
            expect(p.locator('#control-'+grid+' button')).to_have_count(0)
            expect(p.locator('#control-'+kind+'-count')).to_have_text('0 faces' if kind=='clock' else '0')
            expect(p.locator('#control-'+grid)).to_contain_text('No verified')

    def test_all_19_disconnected_previews_and_idle(self):
        p=self.page; seen=[]
        for kind,grid,num in [('clock','face',7),('music','effect',12)]:
            show(p,kind);buttons=p.locator('#control-'+grid+' button');expect(buttons).to_have_count(num)
            for tile in buttons.all():
                slug=tile.get_attribute('value');seen.append(slug)
                img=tile.locator('img');expect(img).to_have_attribute('src',f'preset-previews/{slug}.png')
                img.evaluate('i=>i.decode()');expect(tile).to_be_disabled();tile.hover()
                expect(img).to_have_attribute('src',f'preset-previews/{slug}.webp');img.evaluate('i=>i.decode()')
                expect(p.locator('.preset-art img[src$=".webp"]')).to_have_count(1)
                if slug in ('lifting','motion','glow'):self.moving_pixels(tile,slug)
                p.mouse.move(0,0);expect(img).to_have_attribute('src',f'preset-previews/{slug}.png')
            expect(p.locator('#control-'+grid).locator('button[aria-pressed], .preset-check')).to_have_count(0)
        self.assertCountEqual(seen,shell.MODES)
        tile.hover();expect(img).to_have_attribute('src',f'preset-previews/{slug}.webp')
        p.emulate_media(reduced_motion='reduce');expect(img).to_have_attribute('src',f'preset-previews/{slug}.png');img.evaluate('i=>i.decode()')
        still=snap(img);p.wait_for_timeout(340);self.assertIsNone(ImageChops.difference(still,snap(img)).getbbox())
        p.emulate_media(reduced_motion='no-preference');expect(img).to_have_attribute('src',f'preset-previews/{slug}.webp')
        show(p,'lamp');expect(p.locator('.preset-art img[src$=".webp"]')).to_have_count(0)

    def test_keyboard_and_real_desktop_editions_with_verified_target(self):
        p=self.page;device=dict(ipAddress='10.88.254.24',source='device-status',name='Fixture',modeSelection='fixture')
        p.route('**/api/saved-tittles',lambda r:r.fulfill(json={'tittles':[device]}) if r.request.method=='GET' else r.fallback())
        probes=[]
        def probe(r):
            probes.append(r.request.post_data_json);r.fulfill(json={'ok':True,'device':device})
        p.route('**/api/probe',probe)
        for platform,edition in [('win32','windows'),('darwin','macos')]:
            # Actual platform substitution, without invoking a builder or opening a socket.
            script="import {serveStatic} from './app/src/rc-static.js';await serveStatic({method:'GET'},{setHeader(){},writeHead(s){if(s!==200)throw Error(s)},end:b=>process.stdout.write(b)},'/',process.argv[1]);"
            html=subprocess.check_output(['node','--input-type=module','-e',script,platform],cwd=ROOT)
            p.route(shell.URL,lambda r:r.fulfill(content_type='text/html',body=html));p.reload();show(p,'clock')
            expect(p.locator('html')).to_have_attribute('data-help-edition',edition);expect(p.locator('#device-power')).to_be_enabled()
            def check_order(selector, count):
                titles=p.locator(selector+' .preset-caption strong')
                expect(titles).to_have_count(count)
                labels=titles.all_text_contents()
                self.assertEqual(labels, sorted(labels, key=str.casefold), edition)
            check_order('#control-face', 7)
            tile=p.get_by_role('button',name='Motion',exact=True);expect(tile).to_be_enabled()
            p.get_by_role('button',name='Lifting',exact=True).focus();p.keyboard.press('Tab');expect(tile).to_be_focused()
            expect(tile.locator('.preset-art img[src$=".webp"]')).to_be_visible();self.assertIsNone(tile.get_attribute('aria-pressed'))
            show(p,'music');p.get_by_role('button',name='Ripple',exact=True).hover();expect(p.locator('.preset-art img[src$=".webp"]')).to_have_count(1)
            check_order('#control-effect', 12)
            starts=[]
            def start(route):
                starts.append(route.request.post_data_json);route.fulfill(json={'ok':True,'modeAckVerified':True,'preset':'ripple'})
            p.route('**/api/studio/modes/start',start)
            chosen=p.get_by_role('button',name='Ripple',exact=True);chosen.click();p.mouse.move(0,0)
            expect(p.locator('#power-status')).to_have_text('Ripple command acknowledged.')
            expect(chosen.locator('img')).to_have_attribute('src','preset-previews/ripple.png')
            expect(p.locator('#control-effect').locator('button[aria-pressed], .preset-check')).to_have_count(0)
            other=p.get_by_role('button',name='Glow',exact=True);other.hover()
            expect(other.locator('img')).to_have_attribute('src','preset-previews/glow.webp')
            expect(chosen.locator('img')).to_have_attribute('src','preset-previews/ripple.png')
            p.mouse.move(0,0);expect(p.locator('.preset-art img[src$=".webp"]')).to_have_count(0)
            p.emulate_media(reduced_motion='reduce');other.hover();expect(other.locator('img')).to_have_attribute('src','preset-previews/glow.png')
            self.assertEqual([body['preset'] for body in starts],['ripple']);p.unroute('**/api/studio/modes/start');p.emulate_media(reduced_motion='no-preference')
            show(p,'animation');p.get_by_role('button',name='virgo',exact=True).hover();expect(p.locator('#panel-animation [aria-pressed]')).to_have_count(0)
            p.locator('#library-collection').select_option('originals');p.get_by_role('button',name='Spiral Comet',exact=True).hover()
            check_order('#originals-library', 8)
            expect(p.locator('#panel-animation [aria-pressed]')).to_have_count(0);p.unroute(shell.URL)
        self.assertTrue(probes);self.assertTrue(all(x=={'ip':device['ipAddress'],'timeoutMs':3000} for x in probes))

    def test_unavailable_keyboard_activation_is_inert(self):
        p=self.page;show(p,'clock');a=p.get_by_role('button',name='Lifting',exact=True);b=p.get_by_role('button',name='Motion',exact=True)
        a.focus();p.keyboard.press('Tab');expect(b).to_be_focused();expect(b).to_be_disabled();expect(b.locator('.preset-art img[src$=".webp"]')).to_be_visible()
        p.keyboard.press('Enter');p.keyboard.press('Space');b.click(force=True)
        expect(p.locator('#control-face').locator('button[aria-pressed], .preset-check')).to_have_count(0)

    def test_every_catalog_card_uses_its_own_media(self):
        p=self.page;show(p,'animation');moving=p.locator('.factory-card img[src*="-excerpt.webp"], .factory-card img[src$="/motion.webp"]')
        for collection in ['factory','originals']:
            p.locator('#library-collection').select_option(collection)
            rows=shell.catalog('factory-pack' if collection=='factory' else 'originals')
            for row in rows:
                if collection=='factory':
                    name=row['name'];path=('factory-pack/'+row['motion']+'?v='+row['motionSha256']) if row.get('motion') else None
                else:name=row['title'];path=f"originals/{row['slug']}/motion.webp"
                tile=p.get_by_role('button',name=name,exact=True);tile.hover();self.assertIsNone(tile.get_attribute('aria-pressed'))
                if path:
                    expect(tile.locator('img')).to_have_attribute('src',path);expect(moving).to_have_count(1)
                    tile.locator('img').evaluate('i=>i.decode()')
                    if collection=='originals' or name in ('3D NET','New Year Fireworks','virgo'):self.moving_pixels(tile,name)
                else:
                    expect(moving).to_have_count(0)
                    if row.get('poster'):
                        img=tile.locator('img');expect(img).to_have_attribute('src','factory-pack/'+row['poster']+'?v='+row['posterSha256'])
                        img.evaluate('i=>i.decode()');a=snap(img);p.wait_for_timeout(240);self.assertIsNone(ImageChops.difference(a,snap(img)).getbbox())
                    else:expect(tile).to_contain_text('Preview unavailable')
            p.mouse.move(0,0);expect(moving).to_have_count(0)

    def test_gallery_motion_ends_on_leave_or_blur_even_after_activation(self):
        p=self.page;show(p,'animation');tile=lambda name:p.get_by_role('button',name=name,exact=True)
        a,b=tile('3D NET'),tile('New Year Fireworks');clip=re.compile('excerpt')
        motion=p.locator('#panel-animation img[src*="-excerpt.webp"], #panel-animation img[src$="/motion.webp"]')
        def appearance(card):
            return card.evaluate('e=>{const s=getComputedStyle(e);return [s.borderColor,s.boxShadow,s.backgroundColor]}')
        idle=appearance(a)
        a.click();expect(a.locator('img')).to_have_attribute('src',clip)
        b.hover();expect(b.locator('img')).to_have_attribute('src',clip);expect(a.locator('img')).not_to_have_attribute('src',clip)
        p.mouse.move(0,0);expect(motion).to_have_count(0)
        self.assertEqual(appearance(a),idle)
        p.keyboard.press('Tab');b.focus();expect(b.locator('img')).to_have_attribute('src',clip)
        p.emulate_media(reduced_motion='reduce');expect(p.locator('img[src*="excerpt"]')).to_have_count(0)
        before=snap(b.locator('img'));p.wait_for_timeout(250);self.assertIsNone(ImageChops.difference(before,snap(b.locator('img'))).getbbox())
        p.emulate_media(reduced_motion='no-preference');expect(b.locator('img')).to_have_attribute('src',clip)
        b.press('Enter');expect(b.locator('img')).to_have_attribute('src',clip)
        p.locator('#library-collection').focus();expect(motion).to_have_count(0)
        p.route('**/94-excerpt.webp*',lambda r:r.fulfill(status=404));v=tile('virgo');v.hover();expect(v.locator('img')).to_have_attribute('src',re.compile(r'/94\.webp'))
        expect(motion).to_have_count(0)
        p.mouse.move(0,0);p.locator('#factory-category').select_option(label='Weather');expect(p.locator('img[src*="excerpt"]')).to_have_count(0)
        p.locator('#factory-category').select_option('');expect(motion).to_have_count(0)
        p.locator('#library-collection').select_option('originals');expect(p.locator('img[src*="excerpt"]')).to_have_count(0)
        c,d=tile('Spiral Comet'),tile('Prism Tide');idle=appearance(c)
        c.click();d.hover();expect(c.locator('img')).to_have_attribute('src','originals/spiral-comet/poster.webp')
        expect(d.locator('img')).to_have_attribute('src','originals/prism-tide/motion.webp')
        p.mouse.move(0,0);expect(motion).to_have_count(0)
        self.assertEqual(appearance(c),idle)

    def test_touch_selects_only_in_android_not_mobile_web(self):
        for android in [False,True]:
            ctx=self.browser.new_context(has_touch=True,is_mobile=True,viewport={'width':390,'height':844},service_workers='block')
            self.addCleanup(ctx.close);p=ctx.new_page();p.on('pageerror',lambda e:self.errors.append(str(e)))
            if android:
                base='https://offline.lumatess.invalid/'
                def intercept(r):
                    key=urlsplit(r.request.url).path.lstrip('/')
                    if r.request.method=='GET' and r.request.url.startswith(base):
                        if key in PUBLIC or key=='android.js':
                            data=public_bytes(key) if key in PUBLIC else (ROOT/'platforms/android-test/studio/android.js').read_bytes()
                            return r.fulfill(body=data,content_type='text/javascript' if key.endswith('.js') else mimetypes.guess_type(key)[0])
                        if key.startswith(('factory-pack/','originals/')):return r.fulfill(path=shell.RESOURCES/key)
                    self.errors.append(r.request.url);r.abort()
                ctx.route('**/*',intercept);p.add_init_script("localStorage.setItem('android.prefsImported.v1','1'); window.nativeWrites=[];window.AndroidStudio={modeCatalog:()=>'[\"analog\"]',leaveSettings(){},request:(...args)=>nativeWrites.push(args)}")
                p.goto(base+'studio.html#clock')
            else:ctx.route('**/*',self.route);p.goto(shell.URL+'#clock')
            c=p.get_by_role('button',name='Analog',exact=True)
            if android:
                expect(c).to_be_enabled()
                c.dispatch_event('pointerenter',{'pointerType':'mouse'})
                expect(c.locator('img')).to_have_attribute('src','preset-previews/analog.png')
                c.tap();expect(c.locator('img')).to_have_attribute('src','preset-previews/analog.webp')
                c.locator('img').evaluate('i=>i.decode()')
                p.evaluate("window.dispatchEvent(new Event('blur'));window.dispatchEvent(new Event('focus'))")
                expect(c.locator('img')).to_have_attribute('src','preset-previews/analog.png')
                c.tap();expect(p.locator('[data-previewing]')).to_have_count(1)
            else:
                expect(c).to_be_disabled();c.tap(force=True)
                expect(p.locator('.preset-art img[src$=".webp"]')).to_have_count(0)
            show(p,'animation')
            expect(p.locator('[data-previewing]')).to_have_count(0)
            factory=next(r for r in shell.catalog('factory-pack') if r['name']=='virgo')
            for collection,name,poster in [('factory','virgo','factory-pack/'+factory['poster']+'?v='+factory['posterSha256']),
                                           ('originals','Magnetic Sand','originals/magnetic-sand/poster.webp')]:
                with self.subTest(android=android,collection=collection):
                    p.locator('#library-collection').select_option(collection);tile=p.get_by_role('button',name=name,exact=True)
                    tile.scroll_into_view_if_needed()
                    tile.dispatch_event('pointerenter',{'pointerType':'touch'});expect(tile.locator('img')).to_have_attribute('src',poster)
                    tile.tap();expect(p.locator('#power-status')).to_contain_text('Nothing sent')
                    motion=('factory-pack/'+factory['motion']+'?v='+factory['motionSha256'] if collection=='factory' else 'originals/magnetic-sand/motion.webp')
                    expect(tile.locator('img')).to_have_attribute('src',motion if android else poster)
                    self.assertIsNone(tile.get_attribute('aria-pressed'))
                    if android:
                        tile.locator('img').evaluate('i=>i.decode()')
                        expect(p.locator('[data-previewing]')).to_have_count(1)
                        if collection=='originals':
                            self.moving_pixels(tile,'Android-Magnetic-Sand')
                            p.emulate_media(reduced_motion='reduce');expect(tile.locator('img')).to_have_attribute('src',poster)
                            tile.tap();p.emulate_media(reduced_motion='no-preference')
                            expect(p.locator('[data-previewing]')).to_have_count(0)
                    if android:  # Startup Logs reads interfaces; browsing must add no calls.
                        self.assertEqual(p.evaluate('nativeWrites.map(([,op,body])=>[op,body])'), [['interfaces','{}']])

    def test_android_tap_animates_and_sends_once_per_preset(self):
        import json
        base='https://offline.lumatess.invalid/'
        ctx=self.browser.new_context(has_touch=True,is_mobile=True,viewport={'width':390,'height':844},service_workers='block');self.addCleanup(ctx.close)
        p=ctx.new_page();p.on('pageerror',lambda e:self.errors.append(str(e)))
        def route(r):
            key=r.request.url.removeprefix(base)
            if r.request.method=='GET':
                if key in PUBLIC: return r.fulfill(body=public_bytes(key),content_type='text/javascript' if key.endswith('.js') else mimetypes.guess_type(key)[0])
                if key=='android.js':return r.fulfill(path=ROOT/'platforms/android-test/studio/android.js',content_type='text/javascript')
                if key in ('factory-pack/manifest.json','originals/manifest.json'):return r.fulfill(path=shell.RESOURCES/key,content_type='application/json')
            self.errors.append(r.request.url);r.abort()
        ctx.route('**/*',route)
        p.add_init_script("""const device={ipAddress:'192.0.2.17',name:'Fixture',source:'device-status',modeSelection:'fixture-proof'};
          localStorage.setItem('android.prefsImported.v1','1');localStorage.setItem('tittleSavedDevices',JSON.stringify([device]));
          window.nativeCalls=[];window.AndroidStudio={leaveSettings(){},modeCatalog:()=>JSON.stringify(MODES),request:(id,op,b)=>{
            const body=JSON.parse(b);nativeCalls.push([op,body]);const reply=op==='probe'?{device,controlSelection:'control-proof'}:
              op==='studio/modes/start'?{ok:true,modeAckVerified:true,preset:body.preset}:op==='interfaces'?{interfaces:[]}:{ok:false};
            queueMicrotask(()=>androidReply(id,reply));}};""".replace('MODES',json.dumps(shell.MODES)))
        p.goto(base+'studio.html#clock');expect(p.locator('#device-power')).to_be_enabled()
        expect(p.locator('.preset-art img[src$=".webp"]')).to_have_count(0)
        for kind,slugs in [('clock',shell.MODES[:7]),('music',shell.MODES[7:])]:
            show(p,kind)
            for slug in slugs:
                b=p.locator(f'#panel-{kind} button[value="{slug}"]');img=b.locator('img')
                expect(img).to_have_attribute('src',f'preset-previews/{slug}.png');img.evaluate('i=>i.decode()')
                name=b.locator('.preset-caption strong').inner_text()
                b.tap();expect(p.locator('#header-status #power-status')).to_have_text(f'{name} command acknowledged.')
                expect(p.locator('#selection-mode')).to_be_empty()
                expect(p.locator(f'#panel-{kind}').locator('.preset-picker button[aria-pressed], .preset-check')).to_have_count(0)
                expect(img).to_have_attribute('src',f'preset-previews/{slug}.webp')
                img.evaluate('i=>i.decode()')
                expect(p.locator('.preset-art img[src$=".webp"]')).to_have_count(1)
                if slug=='illusion':self.moving_pixels(b,'Android-Illusion')
        calls=p.evaluate('nativeCalls');self.assertEqual([b['preset'] for op,b in calls if op=='studio/modes/start'],shell.MODES)
        self.assertTrue(all(b['selection']=='fixture-proof' and b['ip']=='192.0.2.17' for op,b in calls if op=='studio/modes/start'))
        self.assertFalse(set(op for op,_ in calls)-{'probe','interfaces','studio/modes/start'})

class SourceInventory(unittest.TestCase):
    def test_preview_module_in_both_desktop_inventories_and_android(self):
        # Pure inventory functions; never stage, sign, compile or run a native package.
        sys.path.insert(0,str(ROOT/'platforms/desktop'))
        from build_windows import common_sources
        from build_macos import stage_layout
        import hashlib,json
        approved=json.loads((ROOT/'tools/preset-previews.json').read_bytes())
        names={'preset-previews/'+n for n in approved}; desktop=common_sources(); mac=stage_layout(desktop)
        self.assertEqual({n for n in PUBLIC if n.startswith('preset-previews/')},names)
        self.assertEqual({n for n in desktop if n.startswith('app/public/preset-previews/')},{'app/public/'+n for n in names})
        for n in names:
            rel='app/public/'+n
            self.assertEqual(mac['app/'+rel],rel)
            self.assertEqual(hashlib.sha256(public_bytes(n)).hexdigest(),approved[n.split('/')[-1]])
        name='studio-preview.js';rel='app/public/'+name;desktop=common_sources()
        self.assertIn(rel,desktop);self.assertEqual(stage_layout(desktop)['app/'+rel],rel)
        self.assertIn(name,PUBLIC);self.assertEqual(public_bytes(name),(ROOT/rel).read_bytes())

if __name__ == '__main__': unittest.main()
