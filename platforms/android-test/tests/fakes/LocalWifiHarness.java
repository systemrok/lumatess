package local.lumatess.preview;

import android.net.*;
import java.io.IOException;
import java.net.Inet4Address;
import static android.net.NetworkCapabilities.*;

public class LocalWifiHarness {
    static Network net(int transport){Network n=new Network();n.caps.transports.add(transport);return n;}
    static LinkAddress address(String ip)throws IOException{LinkAddress a=new LinkAddress();a.ip=TittleStatus.privateIP(ip);return a;}
    interface Guard {void run()throws IOException;}
    static void denied(String reason,Guard guard)throws Exception {
        try{guard.run();throw new AssertionError("Expected rejection: "+reason);}catch(IOException e){assert e.getMessage().contains(reason):e.getMessage();}
    }
    static void deniedTransport(Guard guard)throws Exception {
        try{guard.run();throw new AssertionError("Expected transport rejection");}
        catch(WifiPeer.Failure f){assert f.reason==ApNetworkCheck.Reason.VPN:f.reason;}
    }
    static void idleP2p() throws Exception {
        Network home=net(TRANSPORT_WIFI), p2p=net(TRANSPORT_WIFI);
        ConnectivityManager cm=new ConnectivityManager(); cm.active=home;
        LinkAddress source=address("10.88.254.14"); home.link.addrs.add(source); home.link.routes.add(new RouteInfo());
        home.caps.caps.add(NET_CAPABILITY_INTERNET);
        p2p.caps.caps.add(NET_CAPABILITY_WIFI_P2P); p2p.state.state=NetworkInfo.DetailedState.IDLE; p2p.link.iface=null;
        for(Network[] order:new Network[][]{{home,p2p},{p2p,home}}) {
            cm.all=order; assert home==WifiPeer.select(cm);
            assert source.ip.equals(WifiPeer.require(cm,home,TittleStatus.privateIP("10.88.254.16")));
        }
        cm.all=new Network[]{p2p}; cm.active=null; denied("No Wi-Fi",()->WifiPeer.select(cm));
        cm.all=new Network[]{home,p2p}; cm.active=p2p; denied("Multiple",()->WifiPeer.select(cm)); cm.active=home;
        for(NetworkInfo.DetailedState s:new NetworkInfo.DetailedState[]{NetworkInfo.DetailedState.CONNECTED,NetworkInfo.DetailedState.BLOCKED,NetworkInfo.DetailedState.DISCONNECTED}) {
            p2p.state.state=s; denied("Multiple",()->WifiPeer.select(cm));
        }
        p2p.state.state=NetworkInfo.DetailedState.IDLE;
        p2p.link.iface="p2p0"; denied("Multiple",()->WifiPeer.select(cm)); p2p.link.iface=null;
        p2p.link.addrs.add(source); denied("Multiple",()->WifiPeer.select(cm)); p2p.link.addrs.clear();
        p2p.link.routes.add(new RouteInfo()); denied("Multiple",()->WifiPeer.select(cm)); p2p.link.routes.clear();
        p2p.caps.caps.clear(); denied("Multiple",()->WifiPeer.select(cm)); p2p.caps.caps.add(NET_CAPABILITY_WIFI_P2P);
        p2p.caps.caps.add(NET_CAPABILITY_INTERNET); denied("Multiple",()->WifiPeer.select(cm)); p2p.caps.caps.remove(NET_CAPABILITY_INTERNET);
        p2p.caps.transports.add(TRANSPORT_VPN); deniedTransport(()->WifiPeer.select(cm)); p2p.caps.transports.remove(TRANSPORT_VPN);
        p2p.caps.transports.add(TRANSPORT_CELLULAR); deniedTransport(()->WifiPeer.select(cm)); p2p.caps.transports.remove(TRANSPORT_CELLULAR);
        p2p.caps.notVpn=false; deniedTransport(()->WifiPeer.select(cm)); p2p.caps.notVpn=true;
        LinkProperties saved=p2p.link; p2p.link=null; denied("Multiple",()->WifiPeer.select(cm)); p2p.link=saved;
        p2p.state=null; denied("Multiple",()->WifiPeer.select(cm));
    }
    public static void main(String[] args)throws Exception{
        idleP2p();
        Network wifi=net(TRANSPORT_WIFI),cell=net(TRANSPORT_CELLULAR);
        LinkAddress source=address("10.42.0.5");wifi.link.addrs.add(source);wifi.link.routes.add(new RouteInfo());
        ConnectivityManager cm=new ConnectivityManager();cm.active=cell;cm.all=new Network[]{cell,wifi};
        Inet4Address peer=TittleStatus.privateIP("10.42.0.30");
        assert source.ip.equals(WifiPeer.require(cm,wifi,peer)):"Cellular default is not the local Wi-Fi";
        assert wifi==WifiPeer.select(cm); // no route to the phone's cellular default
        cm.active=wifi;assert wifi==WifiPeer.select(cm);
        cm.active=null;assert wifi==WifiPeer.select(cm); // no internet default, connected app-visible Wi-Fi
        Network vpn=net(TRANSPORT_VPN);cm.active=vpn;cm.all=new Network[]{cell,wifi,vpn};
        deniedTransport(()->WifiPeer.require(cm,wifi,peer));cm.active=cell;
        deniedTransport(()->WifiPeer.select(cm)); // non-default VPN still not bypassed
        cm.all=new Network[]{cell,wifi};wifi.caps.transports.add(TRANSPORT_CELLULAR);
        deniedTransport(()->WifiPeer.select(cm));wifi.caps.transports.remove(TRANSPORT_CELLULAR);
        wifi.state.state=NetworkInfo.DetailedState.BLOCKED;denied("blocked",()->WifiPeer.require(cm,wifi,peer));
        wifi.state.state=NetworkInfo.DetailedState.DISCONNECTED;denied("not connected",()->WifiPeer.select(cm));
        wifi.state.state=NetworkInfo.DetailedState.CONNECTED;Network replacement=net(TRANSPORT_WIFI);
        cm.all=new Network[]{cell,wifi,replacement};denied("Multiple",()->WifiPeer.select(cm));
        cm.all=new Network[]{cell,replacement};denied("probe and select",()->WifiPeer.require(cm,wifi,peer));
        cm.all=new Network[]{cell};denied("No Wi-Fi",()->WifiPeer.select(cm));
        cm.all=new Network[]{wifi,cell};cell.link.addrs.add(source);denied("same Wi-Fi address",()->WifiPeer.require(cm,wifi,peer));cell.link.addrs.clear();
        wifi.link.addrs.add(address("10.42.0.6"));denied("multiple IPv4",()->WifiPeer.require(cm,wifi,peer));wifi.link.addrs.remove(1);
        denied("unicast",()->WifiPeer.require(cm,wifi,TittleStatus.privateIP("10.42.1.30")));
        RouteInfo specific=new RouteInfo();specific.destination.prefix=32;specific.via=TittleStatus.privateIP("10.42.0.1");wifi.link.routes.add(specific);
        denied("No direct",()->WifiPeer.require(cm,wifi,peer));specific.destination.prefix=24;
        denied("No direct",()->WifiPeer.require(cm,wifi,peer));
        System.out.println("PASS: Wi-Fi/cellular/no default, VPN, mixed, blocked/disconnected/missing, replaced or ambiguous handle/source, off-subnet and indirect routes");
    }
}