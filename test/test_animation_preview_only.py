"""Unavailable playback metadata must never select a gallery tile or send a command."""
import os
import unittest
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

PUBLIC = Path(__file__).resolve().parents[1] / 'app/public'


class PreviewOnly(unittest.TestCase):
    def test_preview_only_tap_names_item_without_selecting_or_sending(self):
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE') or pw.chromium.executable_path)
            page = browser.new_page(service_workers='block')
            unexpected = []
            def intercept(route):
                path = urlsplit(route.request.url).path
                if route.request.method == 'GET' and path == '/':
                    return route.fulfill(content_type='text/html', body='<main></main><output></output>')
                if route.request.method == 'GET' and path in ('/studio-factory.js', '/studio-preview.js', '/studio-play.js'):
                    return route.fulfill(content_type='text/javascript', path=PUBLIC / path[1:])
                unexpected.append((route.request.method, path)); route.abort()
            page.route('**/*', intercept); page.goto('http://fixture.invalid/')
            page.evaluate("""async()=>{
              const {createAnimationPicker}=await import('./studio-factory.js');
              const target={ip:'192.0.2.9',ipAddress:'192.0.2.9',port:9999};
              const picker=createAnimationPicker(document,{getTarget:()=>target,
                headerStatus:(_,text)=>document.querySelector('output').textContent=text});
              picker.refreshTarget(); document.querySelector('main').append(picker.cardFor({name:'Clouds',selection:null}));
            }""")
            tile=page.get_by_role('button',name='Clouds',exact=True);tile.click()
            expect(page.locator('output')).to_have_text('Clouds: preview only. Nothing sent.')
            self.assertIsNone(tile.get_attribute('aria-pressed'));expect(tile.locator('.preset-check')).to_have_count(0)
            self.assertEqual(unexpected,[]);browser.close()
