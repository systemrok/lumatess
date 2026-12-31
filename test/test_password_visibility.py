"""Desktop password visibility only. No setup page, form, bridge or network."""
import os
import re
import unittest
from pathlib import Path

from playwright.sync_api import sync_playwright


class PasswordVisibility(unittest.TestCase):
    def test_empty_choice_and_real_focus_boundaries(self):
        source = (Path(__file__).resolve().parents[1] / 'app/public/setup-wizard.js').read_text(encoding='utf8')
        helper, = re.findall(r'^function passwordVisibility\([\s\S]*?^\}', source, re.M)
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
            try:
                for touch in (False, True):
                    with self.subTest(touch=touch):
                        page = browser.new_page(offline=True, has_touch=touch, service_workers='block')
                        try:
                            self.check_control(page, helper, touch)
                        finally:
                            page.close()
            finally:
                browser.close()

    def check_control(self, page, helper, touch):
        unexpected = []
        page.on('request', lambda _: unexpected.append('request'))
        page.on('pageerror', lambda _: unexpected.append('error'))
        page.set_default_timeout(2500)
        page.set_content('<label>Field<input id="field" type="password" autocomplete="off"></label>'
                         '<label><input type="checkbox" autocomplete="off"><span>Show password</span></label>')
        page.evaluate("""() => {
          window.life = new AbortController();
          (""" + helper + """)(document.querySelector('#field'), document.querySelector('[type=checkbox]'), life.signal);
        }""")
        field = page.locator('#field')
        toggle = page.get_by_role('checkbox', name='Show password')
        label = page.get_by_text('Show password', exact=True)

        def check(shown):
            self.assertEqual(toggle.is_checked(), shown)
            self.assertEqual(field.get_attribute('type'), 'text' if shown else 'password')

        check(False)
        (label.tap if touch else label.click)()
        check(True)
        self.assertTrue(page.evaluate('document.hasFocus() && !document.hidden'))
        page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        check(True)
        field.focus()
        field.press_sequentially('example')
        check(True)
        field.fill('')
        check(True)
        field.press_sequentially('again')
        check(True)
        (toggle.tap if touch else toggle.click)()
        check(False)
        field.fill('')
        toggle.press('Space')
        check(True)
        page.evaluate("window.dispatchEvent(new Event('blur'))")
        check(False)
        page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        check(False)
        toggle.press('Space')
        check(True)
        page.evaluate('life.abort()')
        check(False)
        self.assertEqual(unexpected, [])
