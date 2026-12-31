"""Render inert typography and layout samples only. Never load or run the setup wizard."""
import os
from pathlib import Path
import unittest

from playwright.sync_api import sync_playwright

PUBLIC = Path(__file__).resolve().parents[1] / 'app/public'
SOURCE = (PUBLIC / 'setup-wizard.js').read_text('utf8')
STYLE = SOURCE.split("node(dialog,'style',`", 1)[1].split('`);', 1)[0]
SHELL = '\n'.join((PUBLIC / name).read_text('utf8') for name in ('studio.css', 'studio-factory.css'))


def specimen(content, primary='Continue', cancel=True, smart=True, title='Select an access point', retry=False):
    # Include the shell: its global details placement can introduce implicit columns.
    marker = 'smart-setup' if smart else ''
    first = f'<button class="primary">{primary}</button>' if primary else ''
    secondary = '<button class="secondary">Retry</button>' if retry else ''
    last = '<button>Cancel</button>' if cancel else ''
    return f"""<style>{SHELL}{STYLE}</style><section class="collection" id="device" inert>
      <dialog open id="setup-wizard" class="tool-card {marker}">
        <p class="setup-label">Smart setup · 2 of 5</p><h2>{title}</h2>
        <div class="setup-body">{content}</div><p class="panel-status"></p>
        <div class="setup-actions">{first}{secondary}{last}</div>
      </dialog></section>"""


class DesktopSmartLayout(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        pw = sync_playwright().start()
        cls.addClassCleanup(pw.stop)
        browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE') or None,
                                     chromium_sandbox=True)
        cls.addClassCleanup(browser.close)
        cls.page = browser.new_page(offline=True, java_script_enabled=False)

    def assert_stack(self, selector, count):
        boxes = [item.bounding_box() for item in self.page.locator(selector).all()]
        self.assertEqual(len(boxes), count)
        self.assertTrue(all(boxes))
        for a, b in zip(boxes, boxes[1:]):
            self.assertAlmostEqual(a['x'], b['x'], delta=1)
            self.assertAlmostEqual(a['width'], b['width'], delta=1)
            self.assertLessEqual(a['y'] + a['height'], b['y'] + 1)

    def test_match_and_expanded_details_never_split_the_card(self):
        for width in (1024, 375, 320):
            self.page.set_viewport_size(dict(width=width, height=780))
            for opened in ('', 'open'):
                with self.subTest(width=width, opened=opened):
                    self.page.set_content(specimen(f"""
                      <div class="setup-data"><bdi>{'W' * 32}</bdi><p>2.4 GHz · Using Ethernet</p>
                        <details {opened}><summary>Network details</summary><dl><dt>Interface</dt><dd>Ethernet</dd></dl></details>
                      </div><div class="smart-radios">
                        <p class="setup-hint auto-selected">Selected automatically</p>
                        <div class="smart-radios"><p>6 matching access points found. We selected the strongest signal at this PC.</p></div>
                        <details {opened}><summary>Advanced Wi-Fi settings</summary>
                          <div class="smart-radios"><select><option>Automatic · strongest signal here</option>
                            <option selected>{'W' * 32} · 02:AB:CD:12:34:56 · -35 dBm</option></select>
                          <button>Refresh access points</button></div><label class="field">Access point address (BSSID)<input></label>
                        </details></div>"""))
                    self.assert_stack('.setup-data > *', 3)
                    self.assert_stack('.setup-body > .smart-radios > *', 3)
                    self.assert_stack('.setup-actions > *', 2)
                    if opened:
                        self.assertAlmostEqual(self.page.locator('select').bounding_box()['width'],
                                               self.page.locator('.setup-body').bounding_box()['width'], delta=1)
                    self.assertTrue(self.page.locator('dialog').evaluate('d => d.scrollWidth <= d.clientWidth'))
                    self.assertTrue(self.page.locator('.setup-hint').evaluate("""el => {
                      const s = getComputedStyle(el);
                      return ['left','start'].includes(s.textAlign) && s.color === getComputedStyle(document.querySelector('.setup-label')).color
                        && getComputedStyle(el, '::before').content.includes('✓');
                    }"""))

    def test_wired_help_wraps_the_network_name_above_the_settings_button(self):
        for width in (1024, 375, 320):
            with self.subTest(width=width):
                self.page.set_viewport_size(dict(width=width, height=780))
                markup = specimen('<p>Turn on Wi-Fi so Lumatess can find the 2.4 GHz access point for '
                                  f'<bdi>{"W" * 32}</bdi>.</p><b>Keep Ethernet connected.</b>'
                                  '<p>You don’t need to join a Wi-Fi network.</p>'
                                  '<p class="setup-hint">We’ll search again when you return.</p>',
                                  'Open Wi-Fi settings', title='Turn on Wi-Fi', retry=True)
                self.page.set_content(markup)
                self.assertTrue(self.page.locator('dialog').evaluate('d => d.scrollWidth <= d.clientWidth'))
                self.assert_stack('.setup-actions > *', 3)

    def test_location_and_editable_ssid_fit_before_and_after_step_one(self):
        for width in (1024, 375, 320):
            self.page.set_viewport_size(dict(width=width, height=760))
            for heading, action in [('Allow location access', 'Open Location settings'),
                                    ('Enable Location Services', 'Open Location Services')]:
                with self.subTest(width=width, heading=heading):
                    self.assertIn(heading, SOURCE)
                    content = ('<p>Windows requires location access to find nearby Wi-Fi networks. '
                               'Lumatess doesn’t request your coordinates.</p>'
                               '<p>In Settings → Privacy &amp; security → Location, turn on:</p>'
                               '<ul class="location-options"><li>Location services</li>'
                               '<li>Let apps access your location</li><li>Let desktop apps access your location</li></ul>'
                               if heading.startswith('Allow') else '<p>In System Settings → Privacy &amp; Security → '
                               'Location Services, turn on Location Services and allow Lumatess to check Wi-Fi.</p>')
                    content += '<p class="setup-hint">We’ll check again when you return.</p>'
                    markup = specimen(content, action, title=heading, retry=True).replace(' · 2 of 5', '')
                    self.page.set_content(markup)
                    self.assertTrue(self.page.locator('dialog').evaluate('d => d.scrollWidth <= d.clientWidth'))
                    self.assert_stack('.setup-actions > *', 3)
            self.assertIn("function namePicker(input,names)", SOURCE)
            content = ('<div class="ssid-picker"><label class="field">Wi-Fi name (SSID)<input value="' + 'W' * 32 + '">'
                       '</label><button class="ssid-toggle" aria-label="Choose a nearby network"></button>'
                       '<div class="ssid-options" role="listbox"><div role="option">' + 'W' * 32 + '</div></div></div>'
                       '<label class="field">Wi-Fi password<input type="password"></label>')
            self.page.set_content(specimen(content, title='Your home Wi-Fi').replace(' · 2 of 5', ' · 1 of 5'))
            self.assert_stack('.field input', 2)
            box = self.page.locator('.ssid-toggle').bounding_box()
            field = self.page.locator('.field input').first.bounding_box()
            self.assertGreaterEqual(box['width'], 44)
            self.assertAlmostEqual(box['y'], field['y'], delta=1)
            self.assertAlmostEqual(box['x'] + box['width'], field['x'] + field['width'], delta=1)
            self.assertTrue(self.page.locator('dialog').evaluate('d => d.scrollWidth <= d.clientWidth'))

    def test_full_width_actions_only_in_smart(self):
        for primary, cancel in [('Continue', True), ('Connect', True), ('', True), ('Done', False)]:
            self.page.set_content(specimen('<p>Sample</p>', primary, cancel))
            row = self.page.locator('.setup-actions').bounding_box()
            for item in self.page.locator('button').all():
                box = item.bounding_box()
                self.assertAlmostEqual(box['width'], row['width'], delta=1)
                self.assertGreaterEqual(box['height'], 44)
        self.page.set_content(specimen('<p>Sample</p>', smart=False))
        a, b = [item.bounding_box() for item in self.page.locator('button').all()]
        self.assertEqual(a['y'], b['y'])
        self.assertLess(b['x'], a['x'])

    def test_renderer_recomputes_scope_and_distinguishes_manual_selection(self):
        screen = SOURCE.split('function screen(text,number){')[1].split('function cue(')[0]
        self.assertIn("dialog.classList.toggle('smart-setup',method==='smart')", screen)
        self.assertIn("'Selected automatically'", SOURCE)
        self.assertIn("'auto-selected'", SOURCE)
        self.assertIn("if(sender.wired)advanced.append(more)", SOURCE)
        self.assertIn("report.status==='recent'", SOURCE)
        self.assertIn('Using a manually entered address.', SOURCE)
