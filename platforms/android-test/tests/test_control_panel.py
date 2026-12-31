"""Offline wiring checks for the Android Control tab and library playback bridge."""
from pathlib import Path
import re
import unittest

BASE = Path(__file__).resolve().parents[1] / 'src/local/lumatess/preview'
CONTROL = (BASE / 'ControlPanel.java').read_text('utf-8')
MAIN = (BASE / 'MainActivity.java').read_text('utf-8')
LINK = (BASE / 'TittleLink.java').read_text('utf-8')
GALLERY = (Path(__file__).resolve().parents[1] / 'gallery/gallery.js').read_text('utf-8')


class AndroidParityContract(unittest.TestCase):
    def test_native_tab_order_and_startup(self):
        # Trace the visible labels in bar order, not declaration order.
        labels = dict(re.findall(r'(\w+)\s*=\s*tabButton\("([^"]+)"\)', MAIN))
        buttons = re.findall(r'bar\.addView\((\w+)\);', MAIN)
        self.assertEqual([labels[b] for b in buttons], ['Control', 'Library', 'Device'])
        for button in buttons:
            self.assertRegex(MAIN, rf'{button}\.setOnClickListener\(v\s*->\s*select\({labels[button].upper()}\)\)')
        ids = {k: int(v) for k, v in re.findall(r'\b(CONTROL|LIBRARY|DEVICE)\s*=\s*(\d+)', MAIN)}
        highlight = re.search(r'Button\[\] tabs\s*=\s*\{([^}]+)\}', MAIN).group(1).split(',')
        for button in buttons:
            self.assertEqual(highlight[ids[labels[button].upper()]].strip(), button)
        startup = MAIN.split('void onCreate(', 1)[1].split('private void select(', 1)[0]
        self.assertEqual(re.findall(r'(?:^|;)\s*select\((\w+)\);', startup, re.M), ['CONTROL'])
        self.assertIn('setBlockNetworkLoads(true)', startup)
        for path in ('startPlay(', 'TittleLink.', 'TittleStatus.', 'WifiDiscovery.'):
            self.assertNotIn(path, startup)

    def test_back_uses_control_as_home_but_dismisses_library_detail_first(self):
        back = MAIN.split('void onBackPressed()', 1)[1].split('@Override', 1)[0]
        self.assertRegex(back, r'if\s*\(tab\s*==\s*CONTROL\)\s*\{\s*finish\(\);')
        self.assertRegex(back, r'if\s*\(tab\s*==\s*DEVICE\)\s*\{\s*select\(CONTROL\);')
        self.assertIn('window.closeGalleryDetail()', back)
        self.assertRegex(back, r'if\s*\([^\n]*!"true"\.equals\(result\)\)\s*select\(CONTROL\)')

    def test_hardware_copy_uses_device(self):
        # Check authored hardware messages, not catalog titles, geometry, or saved names.
        for filename in ('ControlPanel.java', 'DevicePanel.java', 'TittleLink.java'):
            source = (BASE / filename).read_text('utf-8')
            strings = re.findall(r'"([^"\n]*)"', source)
            with self.subTest(filename=filename):
                self.assertEqual([s for s in strings if re.search(r'\bcubes?\b', s, re.I)], [])
        readme = (Path(__file__).resolve().parents[1] / 'README.md').read_text('utf-8')
        with self.subTest(filename='README.md'):
            instructions = readme.split('## Build', 1)[0]
            self.assertEqual(re.findall(r'\bcubes?\b', instructions, re.I), [])

    def test_control_tab_is_explicit(self):
        for label in ('"Control"', '"Set color"', '"On"', '"Random"', '"Turn off"', '"Target"', '"Brightness"'):
            self.assertIn(label, CONTROL)
        self.assertIn('TittleStatus.privateIP(host)', CONTROL)
        constructor = CONTROL.split('private ControlPanel(Activity activity)', 1)[1].split('\n    @Override', 1)[0]
        self.assertIn('send.setOnClickListener', constructor)
        self.assertNotIn('new Thread(', constructor)  # listeners only; no command during layout
        visibility = CONTROL.split('onVisibilityAggregated', 1)[1].split('\n    }', 1)[0]
        self.assertNotIn('new Thread(', visibility)
        self.assertNotIn('sendColor(', visibility)

    def test_shipped_probe_and_modes_never_consult_command_identity(self):
        studio = (BASE / 'LocalStudio.java').read_text('utf-8')
        probe = studio.split('if(op.equals("probe")){', 1)[1].split('if(op.equals("studio/modes/start"))', 1)[0]
        mode, other = studio.split('if(op.equals("studio/modes/start"))', 1)[1].split('if(!Arrays.asList("light","off","studio/device/play")', 1)
        sequence = ['try(Socket socket=new Socket(java.net.Proxy.NO_PROXY))',
                    'if(setup!=null)setup.track(socket);', 'connectBound(socket,cm,active,ip,statusEnd);',
                    'ModeSocket session=new ModeSocket(socket);', 'session.exchange(TittlePackets.status()']
        offsets = [probe.index(step) for step in sequence]
        self.assertEqual(offsets, sorted(offsets))
        self.assertIn('WifiPeer.require', probe)
        self.assertIn('modes.issue(attempt,ip.getHostAddress(),status,modeMac)', probe)
        # Optional metadata belongs only to a verified probe, never scan, startup or command preflight.
        self.assertEqual(studio.count('CurrentMode.query('), 1)
        self.assertIn('keys(b,"ip","timeoutMs","includeCurrentMode","includeProbeReply")', probe)
        query = 'CurrentMode.query(b.opt("includeCurrentMode"),capture,(socket,end)->connectBound(socket,cm,active,ip,end))'
        self.assertIn(query, probe)
        before, after = probe.split(query)
        self.assertIn('TittleStatus.parse(session.exchange(TittlePackets.status(),statusEnd,readGuard))',before)
        self.assertIn('epoch!=discoveryEpoch', before)
        self.assertIn('epoch!=discoveryEpoch', after.split('selected=ip')[0])
        self.assertIn('modes.issue(attempt,ip.getHostAddress(),status,modeMac)', after)
        self.assertIn('.put("currentMode",currentMode==null?JSONObject.NULL:currentMode)', after)
        self.assertNotIn('out.put("probeReplyHex"', probe)
        self.assertIn('replies.frame(snapshot.replyHex)',studio)
        published = 'receipt.observed(snapshot);'
        self.assertIn(published, after.split('if(!modes.currentAttempt(attempt))')[1].split('return out.put("controlSelection"')[0])
        bound = studio.split('static void connectBound(', 1)[1].split('private JSONObject handle(', 1)[0]
        for binding in ('WifiPeer.require(cm,bound,ip)', 'bound.bindSocket(socket)',
                        'socket.bind(new InetSocketAddress(source,0))',
                        'socket.connect(new InetSocketAddress(ip,TittleLink.PORT),TittleLink.remaining(deadline))'):
            self.assertIn(binding, bound)
        self.assertIn('static final int PORT = 9999;', LINK)
        # Optional OS metadata for inventory; it is never mode authority, and a
        # missing neighbor must not reject an otherwise valid status reply.
        self.assertIn('inventoryMac=neighbor(cm,active,ip);',before)
        self.assertIn('inventoryMac.isEmpty() || inventoryMac.equalsIgnoreCase(observed)',before)
        self.assertIn('.put("macAddress",inventoryMac)',after)
        self.assertIn('.put("storageMacAddress",modeMac)',after)
        self.assertIn('selectedMac=inventoryMac', after)  # Positive conflict evidence for normal controls only.
        self.assertNotIn('inventoryMac',after.split('String token=')[1].split('return out')[0])
        self.assertIn('String modeMac="";',probe)  # Missing MAC must not block the initial mode token.
        self.assertIn('modeIdentity(cm,active,ip,status,session,deadline(1200),probeGuard)',before)
        self.assertIn('modeIdentity(cm,bound,ip,status,session,end,current)',mode)
        for fingerprint in ('observedMac(', 'peerMac(', 'expectedMac'):
            self.assertNotIn(fingerprint, probe + mode)
        self.assertNotIn('neighbor(',mode)
        self.assertNotIn('ip.equals(selected)', mode)  # An unrelated light identity failure cannot clear mode authority.
        self.assertIn('WifiPeer.require(cm,bound,ip)', mode)
        self.assertIn('modes.start(ip.getHostAddress()', mode)
        for guard in ('!ip.equals(selected)', 'modes.currentAttempt(generation)', 'equals(controlToken)', 'WifiPeer.require(cm,bound,ip)'):
            self.assertIn(guard, other)
        self.assertIn('ControlTarget.light(new ModeSocket(socket,receipt),packet,current,check)', other)
        self.assertIn('receipt.failure(e.getMessage())',studio)
        self.assertIn('.put("lightOutcome","acknowledged")',other.split('current.check();return out')[1])
        self.assertIn('TittleLink.play(cm,bound,ip,row,data,brightness,current,check,cacheOnly,receipt)', other)
        scan = studio.split('if(op.equals("scan")){', 1)[1].split('Inet4Address ip=', 1)[0]
        self.assertIn('TittleStatus.Reply status=versions.get(ip);', scan)
        self.assertIn('if(status!=null)row.put("firmwareVersionLabel",status.firmware)', scan)
        self.assertIn('.put("storageUsedTenthsMiB",status.storageUsedTenthsMiB)', scan)
        self.assertIn('.put("storageUsedTenthsMiB",status.storageUsedTenthsMiB)', after)
        self.assertIn('.put("firmwareSource","device-status")', scan)
        for forbidden in ('selected=', 'modes.issue', 'CurrentMode.query', 'TittleLink.play', 'controlToken='):
            self.assertNotIn(forbidden, scan)

    def test_mode_selector_only_changes_visible_panel(self):
        self.assertIn('"Lamp", "Clock", "Music", "Animation"', CONTROL)
        listener=CONTROL.split('mode.setOnItemSelectedListener(',1)[1].split('});',1)[0]
        self.assertIn('setVisibility', listener)
        for forbidden in ('sendColor(', 'TittleLink.', 'new Thread('): self.assertNotIn(forbidden, listener)
        self.assertIn('android.widget.TextClock', CONTROL)

    def test_bridge_exposes_only_library_play(self):
        bridge = MAIN.split('private final class Bridge', 1)[1].split('\n    }', 1)[0]
        self.assertEqual(bridge.count('@JavascriptInterface'), 1)
        self.assertIn('void play(String kind, String key)', bridge)
        self.assertIn('"factory".equals(kind) && !"originals".equals(kind)', MAIN)
        self.assertIn('getString("preferred", null)', MAIN)
        self.assertIn('TittleStatus.privateIP(host)', MAIN)
        self.assertNotIn('addJavascriptInterface(new Bridge(),"LumatessAndroid")', LINK)

    def test_gallery_play_is_user_initiated(self):
        html = (Path(__file__).resolve().parents[1] / 'gallery/index.html').read_text('utf-8')
        self.assertEqual(re.search(r'<button\b[^>]*\bid="play"[^>]*>([^<]*)</button>', html).group(1), 'Play on device')
        self.assertIn("playButton.addEventListener('click'", GALLERY)
        self.assertIn('window.LumatessAndroid.play(selection.kind, selection.key)', GALLERY)
        self.assertIn("playButton.hidden = !selection.key || !window.LumatessAndroid", GALLERY)
        # Nothing is sent merely by opening a detail view.
        opener = GALLERY.split('function openDetail', 1)[1].split('function closeDetail', 1)[0]
        self.assertNotIn('LumatessAndroid.play(', opener)

    def test_play_checks_status_and_acknowledgements_not_version(self):
        self.assertNotIn('equals(status.firmware)', LINK)
        self.assertIn('TittleStatus.parse(', LINK)
        self.assertIn('TittlePackets.lightAcknowledged(', LINK)
        self.assertIn('TittlePackets.acknowledged(ack, index, packet[0])', LINK)
        self.assertIn('TittlePackets.CACHED', LINK)
        self.assertIn('TittlePackets.NEED_DATA', LINK)


if __name__ == '__main__':
    unittest.main()
