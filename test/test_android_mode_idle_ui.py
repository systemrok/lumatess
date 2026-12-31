"""Real shared picker + Android adapter. Only synthetic native/server replies, no APK."""
from playwright.sync_api import expect
from test_animation_receipts_ui import SourceShell, A, B


class ModeIdle(SourceShell):
    def mount_modes(self):
        self.start()
        self.page.evaluate("([a,b])=>{sessionStorage['probeMac:'+a]='02:00:00:00:00:0a';sessionStorage['probeMac:'+b]='02:00:00:00:00:0b'}", [A,B])
        self.select(A)
        self.assertEqual(self.page.evaluate('requests[0]'), {'op':'interfaces','body':{}})
        self.page.evaluate("""()=>{
          const request=AndroidStudio.request;
          window.modes=[]; AndroidStudio.cancelMode=id=>cancelled.push(id);
          AndroidStudio.request=(id,op,raw)=>{
            if(op!=='studio/modes/start')return request(id,op,raw);
            modes.push({id,body:JSON.parse(raw)});
          };
        }""")

    def ack(self):
        self.page.evaluate("""()=>{const {id,body}=modes.at(-1);
          androidReply(id,{ok:true,preset:body.preset,modeAckVerified:true});}""")
        expect(self.page.locator('#device-power')).to_be_enabled()

    def test_tablet_touch_after_upload_checks_active_music_once(self):
        self.mount_modes(); p=self.page; p.set_viewport_size({'width':602,'height':938})
        p.locator('#tab-music').tap();tile=p.get_by_role('button',name='Glow',exact=True);tile.tap()
        p.evaluate("androidReply(modes[0].id,{ok:true,preset:'glow',modeAckVerified:false,uploadAckVerified:true})")
        expect(self.status).to_contain_text('Music data acknowledged')
        slider=p.locator('#control-sensitivity');slider.scroll_into_view_if_needed(); box=slider.bounding_box()
        cdp=p.context.new_cdp_session(p)
        def touch(kind,ratio=None):
            pts=[] if ratio is None else [{'x':box['x']+box['width']*ratio,'y':box['y']+box['height']/2}]
            cdp.send('Input.dispatchTouchEvent',dict(type=kind,touchPoints=pts))
        touch('touchStart',.5);touch('touchMove',.72);touch('touchMove',.94);touch('touchEnd')
        expect(tile).to_be_disabled();self.assertGreater(int(slider.input_value()),80)
        self.assertEqual(self.sent(),[['glow',True,None],['glow',None,True]])
        self.assertTrue(p.evaluate('modes[1].body.verifyActiveMusic===true'))
        # An unconfirmed key must discard all later points, not send the end of the drag.
        p.evaluate("androidReply(modes[1].id,{ok:false,code:'music_unverified',modeAckVerified:false})")
        expect(self.status).to_contain_text('Tap the Music preset');slider.press('ArrowLeft')
        self.assertEqual(len(self.sent()),2)

    def test_only_explicit_standalone_tile_may_renew(self):
        self.mount_modes(); p=self.page; slider=p.locator('#header-brightness')
        expected=[]
        for kind,preset in [('clock','analog'),('music','glow')]:
            p.locator('#tab-'+kind).click(); tile=p.get_by_role('button',name=preset.title(),exact=True)
            tile.click(); expect(tile).to_be_disabled(); tile.dispatch_event('click'); self.ack()
            expected.append([preset,True,None]); self.assertEqual(self.sent(),expected)
            slider.fill('66' if kind=='clock' else '77'); self.ack()
            expected.append([preset,None,True]); self.assertEqual(self.sent(),expected)
            p.locator('#device-resume').click(); self.ack()
            expected.append([preset,None,True]); self.assertEqual(self.sent(),expected)
        self.assertEqual(p.evaluate('requests.map(r=>r.op)'),['interfaces','probe'])

    def test_expired_durable_restore_waits_for_a_new_tap(self):
        self.mount_modes(); p=self.page
        for ip,kind,name in [(A,'music','Glow'),(B,'clock','Analog')]:
            if ip==B: self.select(B)
            p.locator('#tab-'+kind).click(); p.get_by_role('button',name=name,exact=True).click(); self.ack()
        self.select(A); p.locator('#tab-music').click()
        self.assertEqual(len(self.sent()),2)  # Switching back restores neither device automatically.
        p.locator('#device-resume').click()
        held=p.evaluate('modes.at(-1)'); self.assertEqual(held['body']['ip'],A)
        self.assertEqual(self.sent()[-1],['glow',None,True])
        p.evaluate("id=>androidReply(id,{ok:false,code:'mode_expired',modeOutcome:'not-sent'})",held['id'])
        expect(self.status).to_contain_text('Tap a Clock or Music preset')
        tile=p.get_by_role('button',name='Glow',exact=True); expect(tile).to_be_enabled()
        tile.click(); self.ack(); self.assertEqual(self.sent()[-1],['glow',True,None]); self.assertEqual(len(self.sent()),4)
        self.assertEqual(p.evaluate('requests.map(r=>r.op)'), ['interfaces','probe','probe','probe'])

    def test_idle_refusal_drops_live_authority_not_inventory(self):
        self.mount_modes(); p=self.page
        storage="[localStorage.tittleSavedDevices,localStorage.getItem('lumatess.studio.current-device.v1')]"
        saved=p.evaluate(storage); p.locator('#tab-clock').click()
        tile=p.get_by_role('button',name='Analog',exact=True); tile.click()
        p.evaluate("androidReply(modes[0].id,{ok:false,code:'idle_unverified',error:'Fixture failure'})")
        expect(self.status).to_contain_text('Tittle not verified')
        expect(p.locator('#device-power')).to_be_disabled(); expect(p.locator('#device-resume')).to_be_disabled()
        expect(self.menu).to_have_value(A); self.assertEqual(p.evaluate(storage),saved)
        # A new tap may preview the face, but must not renew a refused selection.
        expect(tile).to_be_enabled()
        expect(tile).to_have_attribute('aria-description', 'Preview only. No Tittle connected.')
        p.locator('#header-brightness').fill('17')
        tile.click()
        expect(tile.locator('img')).to_have_attribute('src', 'preset-previews/analog.webp')
        self.assertEqual(self.sent(), [['analog', True, None]])
        self.assertEqual(p.evaluate(storage), saved)
        tile.dispatch_event('click')
        self.assertFalse(p.evaluate("ip=>fetch('api/off',{method:'POST',body:JSON.stringify({ip})}).then(r=>r.ok)",A))
        self.assertEqual(p.evaluate('requests.map(r=>r.op)'),['interfaces','probe']); self.assertEqual(len(self.sent()),1)
        p.locator('#tab-settings').click(); p.locator('.saved-device-row').filter(has_text=A).get_by_role('button',name='Use device').click()
        expect(p.locator('#device-power')).to_be_enabled(); self.assertEqual(len(self.sent()),1)

    def test_idle_diagnostics_only_in_logs(self):
        self.mount_modes(); p=self.page
        p.locator('#tab-music').click()
        p.get_by_role('button',name='Glow',exact=True).click()
        p.evaluate("androidReply(modes[0].id,{ok:false,code:'idle_unverified',modeOutcome:'not-sent',idleReason:'STATUS_TIMEOUT',error:'private error text'})")
        expect(self.status).to_contain_text('Tittle not verified')
        expect(self.status).not_to_contain_text('timed out')
        p.locator('#tab-settings').click()
        p.get_by_role('button',name='Logs',exact=True).click()
        log=p.get_by_label('Log entries').input_value()
        self.assertIn('#0002 | Music | Glow | ID: 5684 | v6 | Adapter error | 409 | idle_unverified | Status check timed out',log)
        self.assertNotIn('private error text',log)
        self.assertEqual(len(self.sent()),1)

    def test_switch_cancels_each_kind_of_pending_mode_action(self):
        self.mount_modes(); p=self.page; p.locator('#tab-music').click()
        tile=p.get_by_role('button',name='Glow',exact=True); now=A; cancelled=[]
        for action in ('tile','sensitivity','resume'):
            with self.subTest(action=action):
                if action=='tile': tile.click()
                elif action=='sensitivity': p.locator('#control-sensitivity').fill('42')
                else: p.locator('#device-resume').click()
                expect(tile).to_be_disabled(); held=p.evaluate('modes.at(-1)'); cancelled.append(held['id'])
                self.assertEqual(held['body']['ip'],now)
                self.assertEqual(held['body'].get('reverifyOnExpiry'),True if action=='tile' else None)
                if action=='sensitivity': p.locator('#control-sensitivity').fill('46')  # queued adjustment on old target
                now=B if now==A else A; self.menu.select_option(now)
                expect(self.status).to_contain_text('connected'); self.assertEqual(p.evaluate('cancelled'),cancelled)
                expect(p.locator('#device-resume')).to_have_attribute('aria-pressed','false')
                count=len(self.sent()); tile.click(); self.ack()
                for result in [dict(ok=False,code='idle_unverified'),dict(ok=True,modeAckVerified=True,preset='glow')]:
                    p.evaluate('([id,result])=>androidReply(id,result)',[held['id'],result])
                expect(tile).to_be_enabled(); expect(self.menu).to_have_value(now)
                expect(p.locator('#device-resume')).to_have_attribute('aria-pressed','true')
                self.assertIsNone(tile.get_attribute('aria-pressed'))
                self.assertEqual(len(self.sent()),count+1); self.assertEqual(p.evaluate('modes.at(-1).body.ip'),now)

    def test_hosted_android_picker_never_requests_renewal(self):
        self.start('https://server.invalid'); p=self.page; starts=[]
        # The hosted shell uses the same HTML and android.js, not the device bridge.
        p.route('**/api/studio/modes',lambda r:r.fulfill(json={'presets':['analog','glow']}))
        def respond(r):
            body=r.request.post_data_json; starts.append(body)
            r.fulfill(json={'ok':True,'preset':body['preset'],'modeAckVerified':True})
        p.route('**/api/studio/modes/start',respond); p.reload(); self.select(B)
        for i,(kind,preset) in enumerate([('clock','analog'),('music','glow')]):
            p.locator('#tab-'+kind).click(); self.assertEqual(len(starts),i)
            p.get_by_role('button',name=preset.title(),exact=True).click()
            expect(self.status).to_contain_text('command acknowledged')
            self.assertEqual(len(starts),i+1); self.assertNotIn('reverifyOnExpiry',starts[-1])
        self.assertEqual(p.evaluate('requests'),[])

    def test_reselection_before_decoded_refusal_cannot_invalidate_new_session(self):
        self.mount_modes(); p=self.page; p.locator('#tab-clock').click()
        # Native has already replied; cancelling transport can no longer stop this continuation.
        p.evaluate("""()=>{window.decoding=new Promise(done=>window.markDecoded=done);
          const send=fetch;window.fetch=async(u,o)=>{
          const r=await send(u,o);
          if(u==='api/studio/modes/start'){
            const json=r.json.bind(r); r.json=async()=>{const data=await json();
              markDecoded();await new Promise(done=>window.releaseDecoded=done);return data;};
          } return r;
        }}""")
        tile=p.get_by_role('button',name='Analog',exact=True); tile.click()
        p.evaluate("androidReply(modes[0].id,{ok:false,code:'idle_unverified'})")
        p.evaluate('decoding')
        for ip in (B,A):
            self.menu.select_option(ip); expect(self.status).to_contain_text('connected')
        p.evaluate('releaseDecoded()'); expect(tile).to_be_enabled(); expect(self.menu).to_have_value(A)
        expect(self.status).not_to_contain_text('not verified'); self.assertEqual(len(self.sent()),1)
        self.assertEqual(p.evaluate('requests.map(r=>r.op)'),['interfaces','probe','probe','probe'])

    def sent(self):
        return self.page.evaluate('modes.map(({body:b})=>[b.preset,b.reverifyOnExpiry,b.cacheOnly])')
