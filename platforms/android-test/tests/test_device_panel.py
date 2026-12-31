"""Offline wiring checks complement the executable SavedDevicesTest state transitions."""
from pathlib import Path
import unittest

PANEL = (Path(__file__).resolve().parents[1] / 'src/local/lumatess/preview/DevicePanel.java').read_text('utf-8')


class DevicePanelContract(unittest.TestCase):
    def test_native_sections_and_local_storage(self):
        for title in ('Connect to a device', 'Discover on the LAN', 'Saved devices', 'Device address', 'Probe and select', 'Use device', 'Remove'):
            self.assertIn('"' + title + '"', PANEL)
        self.assertNotIn('"Rename"', PANEL)  # The legacy panel cannot issue a physical rename.
        self.assertNotIn('devices.rename(', PANEL)
        self.assertIn('getSharedPreferences(', PANEL)
        for title in ('Connect to a device', 'Discover on the LAN', 'Saved devices'):
            self.assertIn('card(body,"' + title + '")', PANEL)
        for redundant in ('Not checked this session.', 'Not scanned.', 'Results are suggestions', 'Status reports firmware'):
            self.assertNotIn(redundant, PANEL)

    def test_discovery_is_not_a_selection(self):
        scan = PANEL.split('private void startDiscovery()', 1)[-1].split('\n    private ', 1)[0]
        self.assertIn('new Thread(', scan)
        self.assertIn('WifiDiscovery.discover(activity,', scan)
        for forbidden in ('startCheck(', 'verified(', 'persist('):
            self.assertNotIn(forbidden, scan)

    def test_no_auto_contact(self):
        constructor = PANEL.split('private DevicePanel(Activity a)', 1)[1].split('\n    private ', 1)[0]
        # Installing a listener is not executing it. Opening, restoring and editing do no networking.
        for line in constructor.splitlines():
            if '->' not in line and '::' not in line:
                self.assertNotIn('startCheck(', line)
                self.assertNotIn('startDiscovery(', line)
        for boundary in ('onVisibilityAggregated', 'onDetachedFromWindow'):
            body = PANEL.split(boundary, 1)[1].split('\n    }', 1)[0]
            self.assertIn('cancelPending()', body)
            self.assertNotIn('startCheck(', body)
            self.assertNotIn('startDiscovery(', body)


if __name__ == '__main__':
    unittest.main()
