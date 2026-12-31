"""Run explicitly selected picker contracts against staged assets, never build an APK."""
import json, sys, tempfile, unittest
from pathlib import Path
from playwright.sync_api import expect
from test_shared_shell import ANDROID, ShellFixture, SharedShell
sys.path.insert(0,str(ANDROID))
from build import stage_inputs


class TapPreviews(ShellFixture):
    @classmethod
    def setUpClass(cls):
        tmp=tempfile.TemporaryDirectory();cls.addClassCleanup(tmp.cleanup)
        cls.root=Path(tmp.name);stage_inputs(cls.root/'assets')
        cls.mapping=json.loads((cls.root/'assets/studio/media-map.json').read_bytes())
        cls.start_browser()

    def read_member(self,key):
        return (self.root/key).read_bytes()

    test_offline_light_gallery_play=SharedShell.test_offline_light_gallery_play
    test_standalone_cached_controls=SharedShell.test_standalone_cached_controls
    test_offline_modes_and_upgrade=SharedShell.test_offline_modes_and_upgrade
    test_server_all_modes_and_model=SharedShell.test_server_all_modes_and_model

    def test_catalog_ready_signal_never_blocks_lamp(self):
        ctx=self.browser.new_context(service_workers='block');self.addCleanup(ctx.close)
        p=ctx.new_page();p.set_default_timeout(3200);base='https://offline.lumatess.invalid/'
        failed=[];self.addCleanup(self.assertEqual,failed,[])
        def serve(route):
            req=route.request
            if req.url.startswith(base) and req.method=='GET':
                path=self.root/'assets/studio'/req.url[len(base):]
                if path.is_file():return route.fulfill(path=path)
            failed.append(req.url);route.abort()
        ctx.route('**/*',serve);p.on('pageerror',lambda err:failed.append(str(err)))
        p.add_init_script("""window.calls=[];window.catalog=null;window.reads=0;
          window.AndroidStudio={legacy:()=>JSON.stringify({names:{}}),leaveSettings(){},
            modeCatalog:()=>{++reads;return catalog},
            request:(id,op)=>{calls.push(op);queueMicrotask(()=>androidReply(id,{interfaces:[]}))}}""")
        p.goto(base+'studio.html');expect(p.locator('#lamp-wheel')).to_be_visible()
        expect(p.locator('#studio-loading')).to_have_count(0)
        p.locator('#lamp-wheel').press('ArrowRight')
        p.locator('#tab-clock').click();expect(p.locator('#control-face button')).to_have_count(0)
        self.assertEqual(p.evaluate('reads'),1)
        expect(p.locator('#control-face')).to_have_text('Checking presets…',timeout=800)
        p.evaluate("catalog=JSON.stringify(['analog']);dispatchEvent(new Event('lumatess-catalog-ready'))")
        expect(p.locator('#control-face button')).to_have_count(1,timeout=2000)
        self.assertEqual(p.evaluate('calls'),['interfaces'])
        self.assertEqual(p.evaluate('reads'),2)

    def test_tap_stops_on_background_and_target_change(self):
        p=self.start(True);self.select()
        expect(p.locator('#device-power')).to_be_enabled()
        p.locator('#tab-animation').tap()
        tile=p.get_by_role('button',name='Matrix Reloaded',exact=True)
        preview=p.locator('[data-previewing]')
        tile.tap();expect(preview).to_have_count(1)
        p.evaluate("""() => {
            Object.defineProperty(document,'hidden',{value:true,configurable:true});
            document.dispatchEvent(new Event('visibilitychange'));
            delete document.hidden;document.dispatchEvent(new Event('visibilitychange'));
        }""")
        expect(preview).to_have_count(0)
        tile.tap();expect(preview).to_have_count(1)
        expect(p.locator('#device-power')).to_be_enabled()
        self.assertEqual(len(self.bodies('studio/device/play')),2)
        p.evaluate("""() => {
            const key='lumatess.studio.current-device.v1';
            localStorage.removeItem(key);
            window.dispatchEvent(new StorageEvent('storage',{key}));
        }""")
        expect(p.locator('#device-power')).to_be_disabled()
        expect(preview).to_have_count(0)
        self.assertEqual(len(self.bodies('studio/device/play')),2)

# Do not let unittest discover the imported APK test class.
del SharedShell
if __name__=='__main__':unittest.main()
