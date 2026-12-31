"""Real Web log panel, isolated same-origin HTTP responses; no device or build."""
import json
import os
import unittest
from pathlib import Path
from playwright.sync_api import sync_playwright

PUBLIC = Path(__file__).resolve().parents[1] / 'app/public'

class WebTransportLog(unittest.TestCase):
    def test_clock_events_precede_result_and_copy_without_raw_data(self):
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
            p = browser.new_page()
            seen = []
            def respond(r):
                path = r.request.url.split('/app/')[1]
                if path == '':
                    return r.fulfill(content_type='text/html', body='<html data-help-edition="web"><body><div id="device"></div></body></html>')
                if path in ('local-logs.js','mode-log-fields.js'):
                    return r.fulfill(content_type='text/javascript',body=(PUBLIC/path).read_bytes())
                seen.append((path,r.request.headers.get('x-lumatess-transport')))
                rows=[[1750000000000,d,'mode exchange','TCP','192.0.2.97',9999,n] for d,n in [('send',20),('receive',6)]]
                rows.append([1750000000000,'receive','SECRET','TCP','192.0.2.97',9999,1])
                return r.fulfill(json={'ok':True,'private':'SECRET'},headers={'X-Lumatess-Transport':json.dumps({'events':rows,'omitted':0})})
            p.route('**/*',respond);p.goto('http://web.test/app/')
            p.evaluate("async()=>{const {installLocalLogs}=await import('./local-logs.js');installLocalLogs(document);}")
            for route in ['studio/modes/start','saved-tittles']:
                p.evaluate("route=>fetch('api/'+route,{method:'POST',body:'{}'}).then(r=>r.json())",route)
            self.assertEqual(seen,[('api/studio/modes/start','1'),('api/saved-tittles',None)])
            p.get_by_role('button',name='Logs').click();text=p.get_by_role('textbox').input_value()
            send='SEND | Clock / Music | mode exchange | TCP | 192.0.2.97:9999 | 20 B | write attempt'
            receive='RECEIVE | Clock / Music | mode exchange | TCP | 192.0.2.97:9999 | 6 B | received'
            self.assertLess(text.index(send),text.index(receive));self.assertLess(text.index(receive),text.index('HTTP result | Clock / Music | 200'))
            self.assertNotIn('SECRET',text);self.assertNotIn('Reply:',text)
            p.evaluate("document.execCommand=()=>{window.copied=document.querySelector('textarea').value;return true}")
            p.get_by_role('button',name='Copy log').click();self.assertEqual(p.evaluate('window.copied'),text)
