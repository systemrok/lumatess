"""B5-015: measure Settings entry points offline. Never load or open a wizard."""
import os
from pathlib import Path
import sys
import unittest
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / 'app/public'
sys.path.insert(0, str(ROOT / 'platforms/android-test'))
from studio_assets import public_bytes


def settings_fragment(html):
    return '<section id="device" class="collection">' + html.split('<section id="device"', 1)[1].split('>', 1)[1].split('</section>', 1)[0] + '</section>'


def settings_script():
    # Only evaluate the real Settings mount prefix, stopping before wizard construction.
    src = (PUBLIC / 'setup-wizard.js').read_text('utf8')
    helpers = ''.join('function '+name+src.split('function '+name, 1)[1].split('\n}', 1)[0]+'\n}\n' for name in ('node(', 'button('))
    if src.count('if(!launch)return;') != 1:
        raise AssertionError('Settings/wizard boundary changed; do not execute the wizard')
    mount = 'async function mount() {' + src.split('async function mount() {', 1)[1].split('if(!launch)return;', 1)[0] + '}'
    return """async ({host, native, enabled}) => {
      if(native)window.lumatessSmartVisit={};
      const titles={ap:'AP setup',smart:'Smart setup'}, desktopTimeline=()=>({page:null,screens:[]}),
        documentJournal=()=>null, pageEnvironment=()=>null, dismissLogsOnBackdrop=()=>{},
        launchSetup=()=>{throw Error('Unexpected setup action')};
      const api=async path=>{if(path!=='setup/capabilities')throw Error(path);return {enabled, host, networkLog:true};};
""" + helpers + mount + ';await mount();}'


class EntryPlacement(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        pw = sync_playwright().start(); cls.addClassCleanup(pw.stop)
        cls.browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE') or None)
        cls.addClassCleanup(cls.browser.close)

    def render(self, edition, width, native=True, enabled=True, inventory=False):
        page=self.browser.new_page(viewport={'width':width,'height':800},offline=True)
        self.addCleanup(page.close)
        if inventory:
            base='https://settings.invalid/'
            def local(route):
                name=route.request.url.removeprefix(base)
                if name=='':return route.fulfill(content_type='text/html',body='<!DOCTYPE html>')
                if name in ('studio-device.js','mode-log-fields.js'):
                    return route.fulfill(content_type='application/javascript',body=(PUBLIC/name).read_bytes())
                route.abort()
            page.route('**/*',local)
            page.goto(base)
        html=public_bytes('studio.html').decode('utf8') if edition=='android' else (PUBLIC/'studio.html').read_text('utf8')
        css=''.join((PUBLIC/f).read_text('utf8') for f in ('studio.css','studio-factory.css'))
        page.set_content('<style>'+css+'</style>'+settings_fragment(html))
        page.locator('html').evaluate('(e, edition)=>e.dataset.helpEdition=edition',edition)
        page.locator('#device-tools').evaluate("e=>e.innerHTML='<div class=tool-grid><article class=tool-card><h2>Connect</h2></article><article class=tool-card><h2>Discover</h2></article><article class=tool-card><h2>Saved devices</h2></article></div>'")
        if edition!='android':
            page.evaluate(settings_script(),dict(host='mac' if edition=='macos' else 'win32',native=native,enabled=enabled))
        return page

    def test_setup_precedes_connect_at_phone_and_desktop_widths(self):
        for edition in ('windows','macos','android'):
            for width in (320,1200):
                with self.subTest(edition=edition,width=width):
                    page=self.render(edition,width)
                    launch=page.get_by_role('button',name='Set up a new Tittle',exact=True)
                    self.assertEqual(launch.count(),1)
                    box=launch.bounding_box();self.assertIsNotNone(box)
                    self.assertLessEqual(box['y']+box['height'],page.get_by_role('heading',name='Connect',exact=True).bounding_box()['y'])
                    self.assertLessEqual(box['x']+box['width'],width)
                    self.assertTrue(launch.evaluate("e=>!!(e.compareDocumentPosition(document.querySelector('#device-tools')) & Node.DOCUMENT_POSITION_FOLLOWING)"))
                    if edition!='android':
                        logs=page.get_by_role('button',name='Logs',exact=True)
                        self.assertEqual(logs.count(),1)
                        self.assertGreater(logs.bounding_box()['y'],page.get_by_role('heading',name='Saved devices').bounding_box()['y'])

    def test_tint_tracks_confirmed_empty_inventory(self):
        for edition in ('windows','macos','android'):
            with self.subTest(edition=edition):
                p=self.render(edition,390,inventory=True)
                if edition=='android': p.locator('html').evaluate("e=>e.dataset.androidStandalone='true'")
                launch=p.get_by_role('button',name='Set up a new Tittle',exact=True)
                def colors():
                    return launch.evaluate('e=>[getComputedStyle(e).backgroundColor,getComputedStyle(e).color,getComputedStyle(e).borderColor]')
                normal=colors(); box=launch.bounding_box()
                tint=['rgb(35, 62, 58)','rgb(201, 244, 233)','rgb(101, 151, 140)']
                p.evaluate("""async()=>{
                    const {mountDevice}=await import('./studio-device.js'); window.calls=[];
                    window.fetch=async(url,opts)=>{
                        const key=[url,opts?.method||'GET'].join(':'); calls.push(key);
                        if(key==='api/saved-tittles:DELETE' && JSON.parse(opts.body).ipAddress==='192.0.2.4')
                            return new Response(JSON.stringify({tittles:[]}));
                        if(key!=='api/saved-tittles:GET')throw Error('Unexpected request');
                        return new Promise(resolve=>window.release=body=>{window.release=null;resolve(new Response(JSON.stringify(body)))});
                    };
                    window.devices=mountDevice(document.querySelector('#device-tools'),undefined,null,undefined,null,null,true);
                }""")
                def pending():p.wait_for_function("typeof window.release==='function'");self.assertEqual(colors(),normal)
                def reply(payload):p.evaluate('(v)=>window.release(v)',payload);p.evaluate('()=>new Promise(requestAnimationFrame)')
                def refresh():p.evaluate("()=>dispatchEvent(new Event('lumatess:setup-saved'))");pending()
                pending();reply({'tittles':[]});p.evaluate('()=>devices.ready');self.assertEqual(colors(),tint)
                self.assertEqual(launch.bounding_box(),box)
                if edition=='android':
                    p.locator('html').evaluate('e=>delete e.dataset.androidStandalone');self.assertEqual(colors(),normal)
                    p.locator('html').evaluate("e=>e.dataset.androidStandalone='true'")
                refresh();reply({'ok':False});self.assertEqual(colors(),normal)
                refresh();reply({'tittles':[{'ipAddress':'192.0.2.4','name':'Offline Tittle'}]});self.assertEqual(colors(),normal)
                p.once('dialog',lambda dialog:dialog.accept())
                p.get_by_role('button',name='Remove saved device Offline Tittle (192.0.2.4)',exact=True).click()
                p.wait_for_function("document.querySelector('.saved-device-row')===null")
                self.assertEqual(colors(),tint)
                refresh();reply({'tittles':[]});self.assertEqual(colors(),tint)
                refresh();reply({'tittles':[{}]});self.assertEqual(colors(),normal)
                p.evaluate("()=>localStorage.setItem('tittleSavedDevices','broken')")
                refresh();reply({'tittles':[]});self.assertEqual(colors(),normal)
                p.evaluate("()=>localStorage.setItem('tittleSavedDevices','[{\"ipAddress\":\"192.0.2.8\"}]')")
                refresh();reply({'tittles':[]});self.assertEqual(colors(),normal)
                self.assertEqual(p.evaluate("calls.filter(k=>k==='api/saved-tittles:DELETE').length"),1)
                self.assertEqual(set(p.evaluate('calls')),{'api/saved-tittles:GET','api/saved-tittles:DELETE'})

    def test_no_bridge_or_no_capability_never_adds_setup(self):
        for native,enabled in [(False,True),(True,False)]:
            page=self.render('windows',320,native,enabled)
            self.assertEqual(page.get_by_role('button',name='Set up a new Tittle',exact=True).count(),0)
            self.assertEqual(page.get_by_role('button',name='Logs',exact=True).count(),int(enabled))
