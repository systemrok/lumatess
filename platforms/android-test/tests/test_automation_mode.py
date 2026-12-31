"""Offline only: stage source assets and compile Java, never invoke packaging or ADB."""
import contextlib,io,json,os,subprocess,sys,tempfile,unittest
from pathlib import Path
from xml.etree import ElementTree as ET
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
import build,studio_assets
QA=ROOT/'automation'
A='{http://schemas.android.com/apk/res/android}'
class Projection(unittest.TestCase):
    def test_private_only(self):
        self.assertTrue(hasattr(build,'private_inputs'), 'No private test variant')
        with tempfile.TemporaryDirectory() as temp:
            work=Path(temp);manifest,sources=build.private_inputs(work)
            doc=ET.parse(manifest).getroot();app=doc.find('application')
            self.assertEqual(doc.get('package'),'local.lumatess.automation')
            self.assertEqual(doc.get(A+'versionCode'),'114')
            self.assertIn('QaSession.assetKey(url,req.isForMainFrame(),session.reload())',(QA/'QaActivity.java').read_text(encoding='utf8'))
            self.assertEqual(doc.find('instrumentation').get(A+'targetPackage'),doc.get('package'))
            self.assertEqual([x.tag for x in doc],['uses-sdk','application','instrumentation'])
            self.assertEqual([x.tag for x in app],['activity'])
            self.assertEqual(app.find('activity').get(A+'exported'),'false')
            self.assertEqual(app.get(A+'allowBackup'),'false')
            self.assertEqual({p.name for p in sources},{'QaActivity.java','QaRunner.java','QaSession.java','WeatherData.java'})
            self.assertFalse(any('automation' in p.parts for p in build.java_sources()))
            self.assertNotIn('automation', (ROOT/'AndroidManifest.xml').read_text())
            self.assertTrue(all('QaRunner' not in p.read_text(encoding='utf8') for p in build.java_sources()))
            for p in sources:
                s=p.read_text(encoding='utf8')
                for token in ['java.net.','javax.net.','LocalStudio','Socket(','android.net.wifi','setWebContentsDebuggingEnabled(true)']:
                    self.assertNotIn(token,s)
            studio=work/'assets/studio'
            self.assertIn('qa-run.js',(studio/'studio.html').read_text(encoding='utf8'))
            self.assertNotIn(b'qa-run.js',studio_assets.public_bytes('studio.html'))
            self.assertNotIn(b'void probe(displayIp, record, true)',(studio/'studio-device.js').read_bytes())
            self.assertIn(b'void probe(displayIp, record, true)',studio_assets.public_bytes('studio-device.js'))
            self.assertFalse((work/'assets/setup').exists())
    def test_strict_projection(self):
        self.assertTrue((QA/'project.py').exists())
        from automation import project
        for value in [b'unknown',studio_assets.public_bytes('studio-device.js')*2]:
            with self.assertRaises(ValueError):project.suppress(value)
        for value in ('','--auto','--automatio'):
            with contextlib.redirect_stderr(io.StringIO()),self.assertRaises(SystemExit):build.arguments(['--out','scratch',value])
        self.assertFalse(build.arguments(['--out','scratch']).automation)
        self.assertTrue(build.arguments(['--out','scratch','--automation']).automation)

class Runtime(unittest.TestCase):
    def test_session(self):
        self.assertTrue((QA/'QaSession.java').exists(),'missing bounded session')
        with tempfile.TemporaryDirectory() as temp:
            subprocess.run(['javac','--release','8','-Xlint:-options','-encoding','UTF-8','-d',temp,QA/'QaSession.java',ROOT/'tests/QaSessionTest.java'],check=True)
            subprocess.run(['java','-cp',temp,'local.lumatess.preview.QaSessionTest'],check=True,timeout=8)
    def test_android_sources(self):
        self.assertTrue((QA/'QaRunner.java').exists(),'missing Android runner')
        sdk=Path(os.getenv('ANDROID_HOME') or os.getenv('ANDROID_SDK_ROOT') or Path(os.environ['LOCALAPPDATA'])/'Android/Sdk')
        jar=sdk/'platforms/android-35/android.jar'
        with tempfile.TemporaryDirectory() as temp:
            work=Path(temp);manifest,sources=build.private_inputs(work)
            subprocess.run(['javac','--release','8','-Xlint:-options','-encoding','UTF-8','-cp',jar,'-d',work,*sources],check=True,timeout=50)
            self.assertTrue((work/'local/lumatess/preview/QaRunner.class').exists())
            self.assertFalse(list(work.rglob('*.apk')))


class Browser(unittest.TestCase):
    def test_renderer(self):
        from playwright.sync_api import sync_playwright
        import mimetypes
        self.assertTrue((QA/'qa-run.js').exists(),'no mounted QA journey')
        with tempfile.TemporaryDirectory() as temp,sync_playwright() as pw:
            root=Path(temp);manifest,sources=build.private_inputs(root);assets=root/'assets';studio=assets/'studio'
            mapping=json.loads((studio/'media-map.json').read_bytes())
            modes=json.loads((studio/'qa-modes.json').read_bytes())
            evidence=Path(os.environ.get('LUMATESS_QA_EVIDENCE') or root/'screens')
            evidence.mkdir(exist_ok=True)
            browser=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
            cases=[('phone',411,777),('tablet',601,875),('wide',960,527),('short',865,375)]
            for name,w,h in cases:
                with self.subTest(view=name):
                    ctx=browser.new_context(viewport={'width':w,'height':h},is_mobile=True,has_touch=True,service_workers='block')
                    p=ctx.new_page();errors=[];events=[];calls=[];origin='https://offline.lumatess.invalid/'
                    p.on('pageerror',lambda e:errors.append(str(e)))
                    def serve(route):
                        url=route.request.url
                        if not url.startswith(origin):errors.append('external request');return route.abort()
                        name=url[len(origin):].split('?',1)[0];path=assets/mapping.get(name,'studio/'+name)
                        if not path.is_file() or not path.resolve().is_relative_to(assets):errors.append('unexpected: '+name);return route.abort()
                        return route.fulfill(body=path.read_bytes(),content_type='text/javascript' if name.endswith('.js') else mimetypes.guess_type(name)[0] or 'application/octet-stream')
                    p.route('**/*',serve)
                    def case_event(key,ok):
                        if ok and key in ('startup','faces','effects','new-music','factory','originals','city-results','logs','persisted'):
                            with (evidence/(name+'-'+key+'.png')).open('xb') as image:
                                image.write(p.screenshot())
                        events.append((key,ok))
                    p.expose_function('caseEvent',case_event)
                    p.expose_function('op',lambda s:calls.append(s))
                    p.add_init_script("""window.QaHost={layout:data=>{window.geometry=JSON.parse(data);sessionStorage.geometry=data},reloaded:()=>sessionStorage.reload==='1', fail:()=>caseEvent('aborted',false),check:async(k,ok)=>{
                        await caseEvent(k,ok);if(!ok)return;if(k==='reload')sessionStorage.reload='1';if(k!=='persisted')qaContinue(k)}};
                        window.AndroidStudio={legacy:()=>JSON.stringify({names:{},preferred:''}),leaveSettings:()=>{},serverBase:()=>'',modeCatalog:()=>JSON.stringify("""+json.dumps(modes)+"""),request:async(id,op,body)=>{
                         await window.op(op);const reply=op==='interfaces'?{interfaces:[]}:op==='studio/weather/cities'?{total:2,rows:[[2063523,'Perth','WA','AU'],[2640358,'Perth','Scotland','GB']]}:{ok:false,error:'Offline test'};androidReply(id,reply);
                        }};""")
                    p.goto(origin+'studio.html',wait_until='domcontentloaded')
                    import time
                    end=time.monotonic()+24
                    while time.monotonic()<end and not errors and not (events and (not events[-1][1] or events[-1][0]=='persisted')):p.wait_for_timeout(90)
                    self.assertEqual(len(p.evaluate('JSON.parse(sessionStorage.geometry || "[]")')),27)
                    self.assertEqual(errors,[]);self.assertTrue(set(calls)<={'interfaces','studio/weather/cities','studio/weather/current'},calls)
                    self.assertEqual(calls.count('studio/weather/cities'),1,(calls,events))
                    self.assertEqual(events,[(k,True) for k in 'startup tabs lamp wheel favorite brightness clock faces music effects sensitivity new-music animation factory originals preview weather short-query city-results unit settings logs closed reload persisted'.split()])
                    self.assertEqual(p.locator('#active-device').input_value(),'10.77.0.91');self.assertTrue(p.locator('#device-power').is_disabled());ctx.close()
            browser.close()
            self.check_renderer_evidence(evidence)


    def check_renderer_evidence(self,output):
        from automation.run import SCREENS,dimensions
        import hashlib
        for layer in ['phone','tablet','wide','short']:
            with self.subTest(layer=layer):
                data=[(Path(output)/(layer+'-'+key+'.png')).read_bytes() for key in SCREENS]
                sizes={dimensions(b,'portrait' if layer in ('phone','tablet') else 'landscape') for b in data}
                self.assertEqual(len(sizes),1)
                self.assertEqual(len({hashlib.sha256(b).digest() for b in data}),len(SCREENS),'ambiguous duplicate frame')

class NonShipping(unittest.TestCase):
    def test_scanner_and_private_scope(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);manifest,sources=build.private_inputs(root)
            for p in list((root/'assets').rglob('*'))+sources:
                if p.is_file():studio_assets.LOG_POLICY['reject_upload'](p.read_bytes(),p.name)
            package=(root/'assets/studio/qa-run.js').read_text(encoding='utf-8')
            self.assertNotIn('fetch(',package)
            self.assertNotIn('openApSetup',package)
            self.assertNotIn('openSmartSetup',package)
            self.assertNotIn('connect(',package)
            self.assertNotIn('setup/',package)
            self.assertNotIn('android.permission.INTERNET',manifest.read_text())

if __name__=='__main__':unittest.main()
