"""Click the release shell with all writes and external requests blocked (no hardware)."""
import json, mimetypes, os, re, subprocess, sys, tempfile, unittest
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
ANDROID = ROOT / 'platforms/android-test'
sys.path.insert(0, str(ANDROID))
from studio_assets import PUBLIC, EXTRAS, public_bytes

SERVER = """import {createStudioServer} from './app/src/server.js';
const [platform,dataDir]=process.argv.slice(1), desktopModes=platform!=='web';
const server=createStudioServer({dataDir,desktopModes,desktopPlatform:platform,authorizeClient:desktopModes?()=>true:undefined});
server.listen(0,'127.0.0.1',()=>console.log(server.address().port));"""

class PlatformHelp(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        pw = sync_playwright().start(); cls.addClassCleanup(pw.stop)
        cls.browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE') or pw.chromium.executable_path)
        cls.addClassCleanup(cls.browser.close)

    def exercise(self, edition, platform, base):
        android = edition == 'android'
        if not android:
            tmp = tempfile.TemporaryDirectory(); self.addCleanup(tmp.cleanup)
            node = subprocess.Popen(['node','--input-type=module','-e',SERVER,platform,tmp.name],cwd=ROOT,
                                    stdout=subprocess.PIPE,text=True)
            self.addCleanup(lambda: (node.terminate(),node.wait(),node.stdout.close()))
            port = int(node.stdout.readline())
        ctx = self.browser.new_context(user_agent='Android Windows Macintosh', viewport={'width':320,'height':568}, service_workers='block')
        self.addCleanup(ctx.close); p = ctx.new_page(); blocked=[]; errors=[]; loaded={}
        p.on('pageerror', lambda e: errors.append(str(e)))
        if base.startswith('https://offline.'):
            p.add_init_script("window.AndroidStudio={modeCatalog:()=>'[]',legacy:()=>JSON.stringify({names:{}}),leaveSettings:()=>{},request:(id)=>window.androidReply(id,{interfaces:[]})}")
        if base.startswith('https://lan-fixture.'):
            p.add_init_script("""window.LumatessLanServer={authority:()=>'fixture',request:(id,m,op)=>{
                const fixture={'studio/modes':{presets:[]},'interfaces':{interfaces:[]},'saved-tittles':{tittles:[]}};
                if(m!=='GET'||!Object.hasOwn(fixture,op))throw Error('Unexpected bridge operation: '+op);
                window.lumatessLanReply(id,200,fixture[op]);}};""")

        def route(r):
            req=r.request
            if req.method!='GET' or not req.url.startswith(base):
                blocked.append((req.method,req.url));return r.abort()
            name=req.url[len(base):]
            if name.startswith('api/'):
                fixtures={'api/studio/modes':{'presets':[]},'api/saved-tittles':{'tittles':[]},'api/interfaces':{'interfaces':[]},'api/setup/capabilities':{'enabled':False}}
                if name in fixtures:return r.fulfill(json=fixtures[name])
                blocked.append(name);return r.abort()
            if android:
                if name in PUBLIC:data=public_bytes(name)
                elif name in EXTRAS:data=(ANDROID/'studio'/name).read_bytes()
                else:blocked.append(name);return r.abort()
                mime='text/javascript' if name.endswith('.js') else mimetypes.guess_type(name)[0]
            else:
                with urlopen(f'http://127.0.0.1:{port}/'+name,timeout=5) as response:
                    data=response.read();mime=response.headers['Content-Type']
            loaded[name]=data;return r.fulfill(body=data,content_type=mime)

        hosted_android = android and not base.startswith('https://offline.')
        ctx.route('**/*',route); p.goto(base+('studio.html' if android else '')+('#weather' if hosted_android else ''))
        mark = p.locator('.brand img.mark')
        mark.evaluate('img => img.decode()')
        self.assertEqual(mark.evaluate('img => img.currentSrc'), base + 'lumatess-mark.svg')
        self.assertEqual(p.locator('link[rel=icon]').evaluate('link => link.href'), base + 'lumatess-mark.svg')
        self.assertEqual(loaded['lumatess-mark.svg'], (ROOT / 'app/public/lumatess-mark.svg').read_bytes())
        pages=['Lamp','Clock','Music','Animation']+([] if hosted_android else ['Weather'])+['Settings']
        tabs=p.get_by_role('navigation',name='Main').get_by_role('tab'); expect(tabs).to_have_text(pages)
        if hosted_android:
            expect(p).to_have_url(base+'studio.html#lamp')
            boxes=[t.bounding_box() for t in tabs.all()]
            self.assertEqual([r['y'] for r in boxes],[boxes[0]['y']]*3+[boxes[3]['y']]*2)
            self.assertGreater(boxes[3]['y'],boxes[0]['y']); self.assertGreater(boxes[3]['width'],boxes[0]['width'])
        expect(p.get_by_role('tabpanel',name='Lamp')).to_be_visible()
        if android:
            expect(p.locator('#library-collection option[value=originals]')).to_have_text('New')
        label={'web':'Web','windows':'Windows','macos':'macOS','android':'Android'}[edition]+' help'
        footer=p.get_by_role('contentinfo')
        version='v'+json.loads((ROOT/'package.json').read_bytes())['version']
        expect(footer.locator('.app-version')).to_have_text(version, timeout=1500)
        self.assertLess(abs(footer.locator('.app-version').bounding_box()['x']-footer.bounding_box()['x']),2)
        expect(footer).to_have_text(re.compile(r'^\s*'+re.escape(version)+r'\s+Help\s+GitHub\s*$'), timeout=1500)
        link=footer.get_by_role('link',name='Help',exact=True)
        expect(link).to_be_visible(timeout=1500)
        # Dropping the left brand must not separate the existing pair of links.
        gap=footer.evaluate('f=>f.lastElementChild.getBoundingClientRect().left-f.querySelector("a").getBoundingClientRect().right')
        self.assertLessEqual(gap,24)
        expect(p.get_by_role('link',name='GitHub')).to_have_attribute('href','https://github.com/systemrok/lumatess')
        expected=json.loads(subprocess.check_output(['node','--input-type=module','-e',
            "import {guides} from './app/public/platform-guide-content.js'; console.log(JSON.stringify(guides))"],cwd=ROOT,encoding='utf8'))[edition]
        self.assertNotIn('platform-guide-content.js',loaded)
        sys.path.insert(0,str(ROOT/'platforms/desktop'))
        from picker_qa import check_platform_help
        check_platform_help(p,label)  # Same startup click used by the final native suites.
        self.assertEqual(loaded['platform-guide-content.js'],(ROOT/'app/public/platform-guide-content.js').read_bytes())
        for view,dismiss in [('Lamp','Close'),('Settings','Escape'),('Settings','Back')]:
            p.get_by_role('navigation',name='Main').get_by_role('tab',name=view).click();p.wait_for_load_state('networkidle')
            # Settings reads its adapter list after loading saved devices. Wait for that
            # normal route work before counting calls attributable to opening help.
            if view=='Settings':
                expect(p.locator('#power-status')).to_contain_text('No Ethernet or Wi-Fi adapter')
                self.assertEqual(p.url,base+('studio.html' if android else '')+'#settings')
                if hosted_android or edition=='web':
                    self.assertTrue(p.evaluate('''() => ['lumatessBeginSetup','lumatessCompleteSetup',
                        'lumatessCancelSetup','lumatessAndroidSetup'].every(key=>!(key in window))'''))
            before=p.url
            p.evaluate("""()=>{window.helpCalls=[]; if(window.helpGuard)return; window.helpGuard=true;
                const watch=(obj,key)=>{if(!obj?.[key])return;const old=obj[key];obj[key]=function(...args){window.helpCalls.push([key,args[0],args[1]?.method]);return old.apply(this,args)}};
                watch(window,'fetch');for(const op of ['setItem','removeItem','clear'])watch(Storage.prototype,op);
                for(const bridge of [window.AndroidStudio,window.LumatessLanServer])for(const op of Object.keys(bridge||{}))watch(bridge,op)}""")
            link.click();d=p.get_by_role('dialog',name=label,exact=True);expect(d).to_be_visible()
            heading=d.get_by_role('heading',level=2,name=label,exact=True);expect(heading).to_be_visible()
            self.assertTrue(heading.evaluate("(h,html)=>{const t=document.createElement('template');t.innerHTML=html;return h.parentNode.innerHTML===t.innerHTML}",expected))
            article=d.locator('article')
            self.assertEqual(article.locator('details[open]').count(),0)
            compact=article.inner_text()
            self.assertLessEqual(len(compact.split()),550)
            for term in ['Credits and licenses','OpenWeather','GeoNames','SPIN-R','Check power, network and address.','Use device']:
                self.assertIn(term,compact)
            if edition!='web':
                self.assertIn('without encryption',compact)
                self.assertEqual(article.locator('details.help-topic > summary').all_text_contents(),['AP setup','Smart setup'])
            self.assertNotIn('IN NO EVENT',compact)
            self.assertNotIn('Setup results',article.text_content())
            self.assertNotIn('This edition uses Electron',article.text_content())
            self.assertNotIn('Desktop software licenses',article.text_content())
            self.assertEqual(article.locator('details.notices > summary').all_text_contents(),
                             ['Open source licenses'] if edition in ('windows','macos') else [])
            self.assertNotIn('netsh wlan',compact)
            self.assertTrue(article.evaluate('a=>{a.scrollTop=a.scrollHeight;return a.scrollTop>0 && a.scrollWidth<=a.clientWidth}'))
            for toc in d.locator('a[href^="#"]').all():
                target=toc.get_attribute('href');toc.click()
                self.assertTrue(d.evaluate("(d,id)=>{const t=d.querySelector('#'+CSS.escape(id.slice(1)));const b=t.getBoundingClientRect();return document.activeElement===t && b.top>=0 && b.top<innerHeight && b.left>=0 && b.right<=innerWidth}",target))
            self.assertEqual(p.url,before)
            # Follow the offline credits with the keyboard, including expandable licenses.
            if dismiss=='Close':
                toc=article.get_by_role('link',name='Credits and licenses',exact=True)
                toc.focus();toc.press('Enter')
                expect(article.locator('#licenses')).to_be_focused()
                self.assertEqual(compact.count('City directory data provided by'),1)
                self.assertNotIn('Weather and location data',article.text_content())
                self.assertEqual(article.locator('details.notices').count(),int(edition in ('windows','macos')))
                for summary in article.locator('details.notices > summary').all():
                    notices=article.locator('details.notices')
                    headings=notices.locator('h4')
                    names=['Electron']+(['Mantle','ReactiveObjC','Squirrel.Mac'] if edition=='macos' else [])
                    self.assertEqual(headings.all_text_contents(),names)
                    self.assertEqual(notices.locator('details').count(),0)
                    expect(headings.first).to_be_hidden()
                    summary.press('Enter')
                    for heading in headings.all():expect(heading).to_be_visible()
                    expect(summary.locator('..')).to_have_attribute('open','')
                    self.assertTrue(article.evaluate('a=>a.scrollWidth<=a.clientWidth'))
                    summary.press('Enter')
                    for heading in headings.all():expect(heading).to_be_hidden()
                self.assertEqual(article.locator('details.sources').count(),0)
                self.assertNotIn('Source URLs',article.text_content())
                titles=['Lumatess MIT License']
                self.assertEqual(article.locator('details:not([class]) > summary').all_text_contents(),titles)
                for summary in article.locator('details:not([class]) > summary,details.legal > summary').all():
                    summary.press('Enter')
                    expect(summary.locator('..')).to_have_attribute('open','')
                    self.assertTrue(article.evaluate('a=>a.scrollWidth<=a.clientWidth'))
                self.assertEqual(p.url,before)
            if dismiss=='Close':d.get_by_role('button',name='Close',exact=True).click()
            elif dismiss=='Escape':p.keyboard.press('Escape')
            else:p.evaluate('history.back()')
            expect(d).to_be_hidden();expect(link).to_be_focused();self.assertEqual(p.url,before)
            expect(p.get_by_role('navigation',name='Main').locator('[aria-current=page]')).to_have_text(view)
            self.assertEqual(p.evaluate('window.helpCalls'),[],(view,dismiss,p.evaluate('window.helpCalls')));self.assertEqual(len(ctx.pages),1)
        self.assertEqual(errors,[]);self.assertEqual(blocked,[])

    def test_native_setup_articles_offline(self):
        # Mount only the compiled Help articles. No server, app bootstrap or wizard.
        guides=json.loads(subprocess.check_output(['node','--input-type=module','-e',
            "import {guides} from './app/public/platform-guide-content.js'; console.log(JSON.stringify(guides))"],cwd=ROOT,encoding='utf8'))
        ctx=self.browser.new_context(offline=True,viewport={'width':320,'height':568})
        self.addCleanup(ctx.close)
        page=ctx.new_page()
        page.set_content('<dialog id="platform-help" open><article></article></dialog>')
        page.add_style_tag(path=ROOT/'app/public/studio.css')
        article=page.locator('article')
        for edition in ('windows','macos','android'):
            with self.subTest(edition=edition):
                article.evaluate('(a,html)=>a.innerHTML=html',guides[edition])
                for topic in ('smart-setup','ap-setup'):
                    article.locator('details.help-topic').filter(has=page.locator('#'+topic)).locator('summary').click()
                    section=article.locator('section.setup-guide').filter(has=page.locator('#'+topic))
                    self.assertEqual(section.count(),1)
                    first='Your home Wi-Fi' if topic=='smart-setup' and edition!='android' else 'Your Wi-Fi'
                    self.assertIn(first,section.locator('h4').first.inner_text())
                    self.assertIn('without encryption',section.locator('blockquote').inner_text())
                    self.assertEqual(section.locator('a[href="#setup-results"]').count(),0)
                    commands={'windows':['netsh wlan show interfaces'],'macos':['sudo wdutil info'],'android':[]}
                    self.assertEqual(section.locator('code').all_text_contents(),commands[edition] if topic=='smart-setup' else [])
                    self.assertLessEqual(len(section.inner_text().split()),250)
                self.assertTrue(article.evaluate('a=>a.scrollWidth<=a.clientWidth'))

    def test_release_help_payload(self):
        sys.path.insert(0,str(ROOT/'platforms/desktop'))
        from build_windows import common_sources  # Shared by both desktop inventories; no preset pack needed.
        desktop=set(common_sources()); docker=(ROOT/'.dockerignore').read_text().splitlines()
        for name in ('platform-guide-content.js','platform-help.js'):
            with self.subTest(asset=name):
                self.assertTrue('app/public/'+name in desktop, 'Desktop package is missing '+name)
                self.assertIn('!app/public/'+name,docker)
                self.assertIn(name,PUBLIC)
                self.assertEqual(public_bytes(name),(ROOT/'app/public'/name).read_bytes())

    def test_web_subpath(self):self.exercise('web','web','https://proxy.invalid/lumatess/')
    def test_windows(self):self.exercise('windows','win32','http://127.0.0.1:45177/')
    def test_macos(self):self.exercise('macos','darwin','http://127.0.0.1:45177/')
    def test_android_standalone(self):self.exercise('android',None,'https://offline.lumatess.invalid/')
    def test_android_pinned_http(self):self.exercise('android',None,'https://lan-fixture.lumatess.invalid/')
    def test_android_hosted(self):self.exercise('android',None,'https://private.invalid/lumatess/')

if __name__=='__main__':unittest.main()