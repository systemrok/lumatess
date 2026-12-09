"""SDK adapter wiring checks, complementary to the JVM observation and wire fixtures."""
from pathlib import Path
import unittest
ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / 'src/local/lumatess/preview'

class ApWifiContract(unittest.TestCase):
    def test_passively_observes_per_network_identity(self):
        adapter = ''.join(p.read_text(encoding='utf-8') for p in SRC.glob('Ap*.java'))
        for marker in ('FLAG_INCLUDE_LOCATION_INFO', 'registerNetworkCallback(', 'getTransportInfo()', 'unregisterNetworkCallback(', 'onLost('):
            self.assertTrue(marker in adapter, marker + ' missing from native AP path')
        for forbidden in ('requestNetwork(', 'NET_CAPABILITY_VALIDATED', 'NET_CAPABILITY_INTERNET', 'bindProcessToNetwork('):
            self.assertNotIn(forbidden, adapter)

    def test_no_automatic_home_scan_on_timeout(self):
        activity=(SRC/'ApSetupActivity.java').read_text(encoding='utf-8')
        result=activity.split('private void result(',1)[1].split('private boolean stillHome',1)[0]
        self.assertNotIn('!"not-sent".equals(outcome)',result)
        self.assertIn('run.receipt(outcome)',result)
        self.assertIn('if(run.mayHandoff(outcome))',result)

    def test_per_network_route_and_legacy_boundary(self):
        ap = (SRC/'ApWifiLink.java').read_text()
        observation = (SRC/'ApWifiObservation.java').read_text()
        self.assertIn('getLinkProperties(network)', ap)
        self.assertNotIn('WifiPeer.require', ap)
        self.assertNotIn('getActiveNetwork()', ap)
        self.assertNotIn('getIpAddress()', ap)
        self.assertIn('Build.VERSION.SDK_INT>=31', observation)
        self.assertIn('defaultOnly?cm.getActiveNetwork():null', observation)
        self.assertIn('obs.current("Tittle-AP",false)', ap)

    def test_both_contact_paths_remain_bound(self):
        ap = (SRC/'ApWifiLink.java').read_text()
        listener = (SRC/'ApReportListener.java').read_text()
        self.assertIn('network.bindSocket(s)', ap)
        self.assertIn('s.bind(new InetSocketAddress(local,0))', ap)
        self.assertIn('net.bindSocket(opened)', listener)
        self.assertIn('Os.bind(opened,local,9999)', listener)

if __name__ == '__main__': unittest.main()
