"""Run the production Wi-Fi route guard against a deterministic ConnectivityManager.
The framework fake has no socket methods. Compile the app separately against the real SDK.
"""
from pathlib import Path
import subprocess
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
SRC = HERE.parent / 'src/local/lumatess/preview'
STUBS = {
    'ConnectivityManager': 'public Network active; public Network[] all;\n        public Network getActiveNetwork(){return active;} public Network[] getAllNetworks(){return all;}\n        public NetworkCapabilities getNetworkCapabilities(Network n){return n.caps;}\n        public NetworkInfo getNetworkInfo(Network n){return n.state;}\n        public LinkProperties getLinkProperties(Network n){return n.link;}',
    'Network': 'public NetworkCapabilities caps=new NetworkCapabilities(); public NetworkInfo state=new NetworkInfo(); public LinkProperties link=new LinkProperties();',
    'NetworkCapabilities': 'public static final int TRANSPORT_WIFI=1,TRANSPORT_VPN=4,TRANSPORT_CELLULAR=0,NET_CAPABILITY_NOT_VPN=15,NET_CAPABILITY_WIFI_P2P=6,NET_CAPABILITY_INTERNET=12;\n        public java.util.Set<Integer> transports=new java.util.HashSet<>(), caps=new java.util.HashSet<>(); public boolean notVpn=true;\n        public boolean hasTransport(int n){return transports.contains(n);} public boolean hasCapability(int n){return n==NET_CAPABILITY_NOT_VPN?notVpn:caps.contains(n);}',
    'NetworkInfo': 'public enum DetailedState{IDLE,CONNECTED,BLOCKED,DISCONNECTED} public DetailedState state=DetailedState.CONNECTED; public DetailedState getDetailedState(){return state;} public boolean isConnected(){return state==DetailedState.CONNECTED;}',
    'LinkProperties': 'public String iface="wlan0"; public String getInterfaceName(){return iface;}\n        public java.util.List<LinkAddress> addrs=new java.util.ArrayList<>(); public java.util.List<LinkAddress> getLinkAddresses(){return addrs;}\n        public java.util.List<RouteInfo> routes=new java.util.ArrayList<>(); public java.util.List<RouteInfo> getRoutes(){return routes;}',
    'LinkAddress': 'public java.net.InetAddress ip; public java.net.InetAddress getAddress(){return ip;} public int getPrefixLength(){return 24;}',
    'IpPrefix': 'public int prefix=24; public int getPrefixLength(){return prefix;}',
    'RouteInfo': 'public static final int RTN_UNICAST=1; public boolean matches(java.net.InetAddress ip){return true;}\n        public java.net.InetAddress via; public java.net.InetAddress getGateway(){return via;} public String getInterface(){return "wlan0";}\n        public int getType(){return 1;} public IpPrefix destination=new IpPrefix();public IpPrefix getDestination(){return destination;}',
}

class LocalWifiTest(unittest.TestCase):
    def test_shipped_standalone_paths_use_pinned_local_wifi(self):
        studio=(SRC/'LocalStudio.java').read_text('utf-8'); activity=(SRC/'StudioActivity.java').read_text('utf-8')
        discovery=(SRC/'WifiDiscovery.java').read_text('utf-8');link=(SRC/'TittleLink.java').read_text('utf-8')
        for source in (studio,discovery,link):
            self.assertNotIn('getActiveNetwork()',source)
            self.assertNotIn('bindProcessToNetwork',source)
        self.assertIn('WifiPeer.select(cm)',studio);self.assertIn('WifiPeer.select(cm)',discovery)
        self.assertIn('network.bindSocket(fd)',discovery);self.assertIn('Os.bind(fd,local,port)',discovery)
        self.assertIn('network.bindSocket(socket)',link);self.assertIn('socket.bind(new InetSocketAddress(local, 0))',link)
        # Close old bridge/token owners on AP entry. Ignore results from other activities;
        # re-open offline UI only once, without using any result extras as a control target.
        begin=activity.split('void openApSetup(',1)[1].split('private void open(',1)[0]
        self.assertIn('local!=sender',begin);self.assertIn('startActivityForResult',begin);self.assertIn('dispose();',begin)
        self.assertIn('requestCode==NATIVE_SETUP && web==null',begin);self.assertIn('open(ServerBase.OFFLINE)',begin)
        self.assertNotIn('getExtras(',begin)

    def test_actual_peer_guard(self):
        with tempfile.TemporaryDirectory() as tmp:
            d=Path(tmp); sources=[]
            for name, body in STUBS.items():
                p=d/(name+'.java');p.write_text('package android.net; public class '+name+'{'+body+'}');sources.append(p)
            build=d/'Build.java';build.write_text('package android.os; public class Build{public static class VERSION{public static int SDK_INT=35;}}')
            subprocess.run(['javac','--release','8','-Xlint:-options','-encoding','UTF-8','-d',d,*sources,build,SRC/'WifiPeer.java',SRC/'ApNetworkCheck.java',SRC/'ApLinkProof.java',SRC/'TittleStatus.java',HERE/'fakes/LocalWifiHarness.java'],check=True)
            subprocess.run(['java','-ea','-cp',d,'local.lumatess.preview.LocalWifiHarness'],check=True)

if __name__=='__main__': unittest.main()
