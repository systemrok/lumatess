"""Physical rename UI with intercepted device routes only; no LAN traffic or APK."""
from playwright.sync_api import expect

if __package__:
    from . import test_device_autosave_ui as store
else:
    import test_device_autosave_ui as store

A, B = store.A, store.B
MAC = '02:00:00:00:00:aa'
OTHER = '02:00:00:00:00:bb'


def device(ip=A, mac=MAC, name='Studio', firmware='2.10'):
    return dict(ipAddress=ip, macAddress=mac, name=name, firmwareVersionLabel=firmware, source='device-status')


class PhysicalRename(store.MountedStore):
    def select(self, fixture=None):
        self.reply = fixture or device()
        with self.page.expect_response(lambda r:r.url.endswith('/api/saved-tittles') and r.request.method == 'POST'):
            self.probe(self.reply['ipAddress'])
        expect(self.page.locator('#device-power')).to_be_enabled()
        return self.rows.filter(has_text=self.reply['ipAddress'])

    def test_requires_selection_known_mac_and_current_firmware(self):
        p = self.page
        self.discovered = [device(), device(B, OTHER)]
        p.get_by_role('button',name='Discover',exact=True).click()
        expect(self.rows).to_have_count(2)
        a, b = self.rows.nth(0), self.rows.nth(1)
        b.locator('input').fill('Shelf')
        expect(b).to_contain_text('Use device', timeout=1200)
        expect(b.locator('.saved-device-confirm')).to_be_disabled()
        b.locator('input').press('Enter')
        for firmware in ('2.4','2.6','2.9','2.11','', '2.1','2.50','3.5'):
            self.select(device(firmware=firmware))
            a.locator('input').fill('Living room')
            expect(a).to_contain_text('requires firmware 2.5 or 2.10', timeout=1200)
            expect(a.locator('.saved-device-confirm')).to_be_disabled()
            a.locator('input').press('Enter')
        self.select(device())
        expect(b.locator('.saved-device-confirm')).to_be_disabled()
        expect(b).to_contain_text('Select this Tittle')
        expect(a.locator('.saved-device-confirm')).to_be_enabled()
        expect(a).not_to_contain_text('Select this Tittle')
        missing = self.select(device(store.C, ''))
        missing.locator('input').fill('Unknown')
        expect(missing).to_contain_text('Use Discover, then select')
        expect(missing.locator('.saved-device-confirm')).to_be_disabled()
        missing.locator('input').press('Enter')
        self.assertNotIn('api/rename', self.posts)

    def test_fw25_rename_requires_same_version_and_keeps_it_in_inventory(self):
        p = self.page
        row = self.select(device(firmware='2.5'))
        field, send = row.locator('input'), row.locator('.saved-device-confirm')
        p.on('dialog', lambda d:d.accept())
        name = 'Lumatess Boundary 25'
        calls = []
        def reply(route):
            calls.append(route.request.post_data_json)
            route.fulfill(json=dict(ok=True, verified=True, device=device(name=name, firmware=version)))
        p.route('**/api/rename', reply)
        field.fill(name)
        expect(send).to_be_enabled(timeout=1200)
        version = '2.10'
        send.click()
        expect(row).to_contain_text('Rename unconfirmed')
        self.assertEqual(self.records()[0]['name'], 'Studio')
        version = '2.5'
        field.fill(name); send.click()
        expect(row).to_contain_text('Rename verified')
        self.assertEqual(calls, [dict(ip=A,expectedMac=MAC,name=name)] * 2)
        self.assertEqual(self.records()[0]['name'], name)
        self.assertEqual(self.records()[0]['firmwareVersionLabel'], '2.5')

    def test_physical_confirmation_count_exact_input_and_cancel(self):
        p = self.page
        row = self.select()
        field, send = row.locator('input'), row.locator('.saved-device-confirm')
        for text in ('', ' ', ' left', 'right ', 'tab\tname', 'café', 'A\x7f', 'x'*21, 'x'*82):
            field.fill(text)
            expect(field).to_have_value(text)
            expect(send).to_be_disabled()
            expect(row).to_contain_text(f'{len(text)}/20', timeout=1200)
            expect(row).to_contain_text('printable ASCII')
            field.press('Enter')
        field.fill('Z'); expect(send).to_be_enabled()
        field.evaluate('''el=>{const data=new DataTransfer(); data.setData('text/plain','Line1\\nLine2');
            el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,cancelable:true}));}''')
        expect(row).to_contain_text('line breaks')
        expect(send).to_be_disabled()
        field.press('Escape'); expect(field).to_have_value('Studio')
        self.assertEqual(self.posts, ['api/probe','api/saved-tittles'])
        name = 'Desk  !' + '~'*13
        for width in (320, 1280):
            p.set_viewport_size(dict(width=width,height=820))
            field.fill(name)
            expect(row).to_contain_text('20/20')
            expect(row).to_contain_text('physical Tittle')
            expect(send).to_be_enabled()
            self.assertFalse(p.evaluate('document.documentElement.scrollWidth>innerWidth'))
            boxes = [el.bounding_box() for el in [field,send,row.locator('.saved-device-cancel'),row.locator('.saved-device-remove')]]
            for left, right in zip(boxes,boxes[1:]):
                self.assertLessEqual(left['x'] + left['width'], right['x'])
            row.locator('.saved-device-cancel').click(); expect(field).to_have_value('Studio')
        prompts = []
        def dismiss(dialog):
            prompts.append(dialog.message); dialog.dismiss()
        field.fill(name); p.once('dialog',dismiss); send.click()
        self.assertEqual(len(prompts),1)
        for fact in [A, MAC, name, 'physical Tittle']: self.assertIn(fact,prompts[0])
        self.assertEqual(self.posts, ['api/probe','api/saved-tittles'])
        p.once('dialog',lambda d:d.accept()); send.click()
        expect(row).to_contain_text('Rename verified')
        self.assertEqual(self.renames,[dict(ip=A,expectedMac=MAC,name=name)])
        self.assertEqual(self.records()[0]['name'],name)
        expect(send).to_be_hidden()


    def test_refusal_ambiguous_or_malformed_reply_does_not_save_or_retry(self):
        p = self.page
        row = self.select()
        current = p.evaluate('key=>localStorage[key]',store.CURRENT)
        initial = self.records()
        calls = []
        def respond(route):
            calls.append(route.request.post_data_json)
            if not reply: return route.abort()
            route.fulfill(status=status,json=reply)
        p.route('**/api/rename', respond)
        p.on('dialog', lambda d:d.accept())
        confirmed = device(name='Office')
        good = dict(ok=True,verified=True,device=confirmed)
        refusals = ['Could not verify this Tittle. No rename sent.', 'Tittle identity changed. Rename not sent.']
        busy = 'A rename is already in progress.'
        errors = [(502,{'error':refusals[0]},refusals[0]),(409,{'ok':False,'error':refusals[1]},refusals[1]),
                  (409,{'error':busy},busy)]
        ambiguous = [(409,{'ok':False,'error':'Rename unconfirmed.'}), (502,good), (200,None),
                     (200,dict(good,verified='true')), (200,dict(good,ok=1)), (200,dict(ok=True)),
                     (200,dict(good,device=None))]
        for change in [dict(name='Office '),dict(ipAddress=B),dict(macAddress=OTHER),dict(firmwareVersionLabel='2.11'),dict(firmwareVersionLabel='2.5')]:
            ambiguous.append((200,dict(good,device={**confirmed,**change})))
        errors.extend((status,reply,'Rename unconfirmed') for status,reply in ambiguous)
        for i,(status,reply,expected) in enumerate(errors,1):
            field = row.locator('input'); field.fill('Office'); field.press('Enter')
            expect(row.locator('.saved-device-notice')).to_contain_text(expected, timeout=1200)
            expect(field).to_have_value('Studio')
            expect(p.locator('#active-device option:checked')).to_have_text(f'Studio · {A}')
            expect(p.locator('#device-power')).to_be_enabled()
            self.assertEqual(len(calls),i)
            self.assertEqual(p.evaluate('key=>localStorage[key]',store.CURRENT), current)
            self.assertEqual(self.posts, ['api/probe','api/saved-tittles'])
        self.assertEqual(self.records(),initial)

    def test_selection_change_during_confirmation_or_pending_reply_is_not_a_new_authority(self):
        p = self.page
        row = self.select()
        self.discovered = [device(B,OTHER,'Other')]
        p.get_by_role('button',name='Discover',exact=True).click()
        expect(self.rows).to_have_count(2)
        # Simulate an intervening selection inside a platform confirmation dialog.
        p.evaluate("""()=>{window.originalConfirm=confirm;window.confirm=()=>{
            document.querySelector('.saved-device-row [aria-pressed=false]').click();return true;};}""")
        self.reply = device(B,OTHER,'Other')
        field = row.locator('input'); field.fill('Wrong'); field.press('Enter')
        expect(row).to_contain_text('Rename not sent')
        expect(p.locator('#device-power')).to_be_enabled()
        self.assertEqual(self.renames,[])
        p.evaluate('window.confirm=window.originalConfirm')
        self.select()
        held = []
        p.route('**/api/rename',lambda r:held.append(r))
        p.on('dialog',lambda d:d.accept())
        field.fill('Late')
        with p.expect_request('**/api/rename'): field.press('Enter')
        expect(row.locator('.saved-device-confirm')).to_be_disabled()
        field.press('Enter'); row.locator('.saved-device-confirm').dispatch_event('click')
        self.assertEqual(len(held),1)
        self.reply = device(B,OTHER,'Other')
        menu = p.locator('#active-device')
        menu.select_option(B); expect(p.locator('#device-power')).to_be_enabled()
        expect(menu).to_have_value(B)
        with p.expect_response(lambda r:r.url.endswith('/api/saved-tittles') and r.request.method=='POST'):
            held[0].fulfill(json=dict(ok=True,verified=True,device=device(name='Late')))
        expect(row).to_contain_text('Rename unconfirmed')
        expect(self.rows.nth(1).locator('.saved-device-notice')).to_have_text('')
        expect(menu.locator('option:checked')).to_have_text(f'Other · {B}')
        expect(field).to_have_value('Studio')
        self.assertEqual(len(held),1)
        self.assertNotIn('Late',[r['name'] for r in self.saves])
        self.assertEqual([r['name'] for r in self.records()],['Studio','Other'])


    def test_status_only_selection_cannot_follow_a_replacement_at_the_same_address(self):
        p = self.page
        self.discovered = [device()]
        discover = p.get_by_role('button', name='Discover', exact=True)
        discover.click(); expect(self.rows).to_have_count(1)
        row = self.select(device(mac=''))
        field = row.locator('input'); field.fill('First draft')
        expect(row.locator('.saved-device-confirm')).to_be_enabled()
        self.discovered = [device(mac=OTHER,name='Replacement')]
        discover.click(); expect(row).to_contain_text(OTHER)
        expect(field).to_have_value('Replacement')
        field.fill('Changed'); expect(row.locator('.saved-device-confirm')).to_be_disabled(timeout=1200)
        expect(row).to_contain_text('Select this Tittle')
        field.press('Enter'); self.assertEqual(self.renames,[])


class DesktopNames(store.MountedStore):
    server_args = store.DesktopOrder.server_args

    def test_startup_probe_and_discovery_supersede_legacy_browser_alias(self):
        p = self.page
        cached = dict(device(), name='Old nickname', customName=True)
        p.evaluate('d=>localStorage.tittleSavedDevices=JSON.stringify([d])', cached)
        self.reply = device(name='Fresh probe')
        p.reload()
        expect(p.locator('#device-power')).to_be_enabled()
        selected = p.locator('#active-device option:checked')
        connection = p.locator('#device-tools article').first.get_by_role('status')
        expect(connection).to_contain_text('Selected: Fresh probe', timeout=1500)
        expect(selected).to_have_text(f'Fresh probe · {A}')
        expect(self.rows.locator('input')).to_have_value('Fresh probe')
        self.assertEqual(self.posts, ['api/probe'])
        self.discovered = [device(name='Fresh scan')]
        p.get_by_role('button', name='Discover', exact=True).click()
        expect(selected).to_have_text(f'Fresh scan · {A}')
        expect(connection).to_contain_text('Selected: Fresh scan')
        expect(self.rows.locator('input')).to_have_value('Fresh scan')
        self.assertNotIn('customName', self.saves[-1])
        self.assertEqual(self.saves[-1]['name'], 'Fresh scan')
        self.assertEqual(self.posts, ['api/probe','api/scan','api/saved-tittles'])
