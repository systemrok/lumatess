package local.lumatess.preview;

import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.RouteInfo;
import android.os.Build;

import java.io.IOException;
import java.net.Inet4Address;
import java.net.InetAddress;

/** Android network binding checks, kept out of the plain-JVM protocol helpers. */
final class WifiPeer {
    private WifiPeer() {}

    // Some Android 9 tablets always advertise a Wi-Fi Direct handle, even before
    // a group exists. Ignore it only when Android positively describes an idle,
    // unconfigured P2P link; missing state or link details are not proof of this.
    @SuppressWarnings("deprecation")
    private static boolean idleP2p(ConnectivityManager cm, Network n, NetworkCapabilities caps) {
        if (!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_WIFI_P2P) ||
                caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) return false;
        android.net.NetworkInfo state = cm.getNetworkInfo(n);
        if (state == null || state.getDetailedState() != android.net.NetworkInfo.DetailedState.IDLE) return false;
        LinkProperties link = cm.getLinkProperties(n);
        return link != null && link.getInterfaceName() == null &&
                link.getLinkAddresses().isEmpty() && link.getRoutes().isEmpty();
    }

    // This is a per-app view, not a request to join/bypass a network. getNetworkInfo(Network)
    // works down to API 28 and exposes the caller-filtered BLOCKED state for that handle.
    // Do not use its legacy type as transport proof, or use a global Wi-Fi radio/IP.
    @SuppressWarnings("deprecation")
    static Network select(ConnectivityManager cm) throws IOException {
        if (cm == null) throw new IOException("Android network state unavailable. Check app network access.");
        try {
            Network active = cm.getActiveNetwork(), wifi = null;
            boolean sawDefault = active == null;
            for (Network n : cm.getAllNetworks()) {
                sawDefault |= n.equals(active);
                NetworkCapabilities c = cm.getNetworkCapabilities(n);
                if (c == null) throw new IOException("Network details changed. Wait for Wi-Fi and retry.");
                boolean wireless = c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI);
                if (c.hasTransport(NetworkCapabilities.TRANSPORT_VPN) || wireless &&
                        (c.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) || !c.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)))
                    throw new IOException("A VPN or mixed transport is visible. Use an approved direct Wi-Fi connection.");
                if (!wireless) continue;
                if (!n.equals(active) && idleP2p(cm, n, c)) continue;
                if (wifi != null) throw new IOException("Multiple Wi-Fi networks are visible. Disconnect the other connection and retry.");
                wifi = n;
            }
            if (!sawDefault) throw new IOException("Network details changed. Wait for Wi-Fi and retry.");
            if (wifi == null) throw new IOException("No Wi-Fi connection visible to this app. Join home Wi-Fi and check app network access.");
            android.net.NetworkInfo state = cm.getNetworkInfo(wifi);
            if (state != null && state.getDetailedState() == android.net.NetworkInfo.DetailedState.BLOCKED)
                throw new IOException("Home Wi-Fi access is blocked for this app. Check Android network restrictions.");
            if (state == null || !state.isConnected()) throw new IOException("Wi-Fi is not connected for this app. Wait for the join and retry.");
            return wifi;
        } catch (SecurityException denied) { throw new IOException("Wi-Fi access denied. Check app network permissions.",denied); }
    }

    static LinkProperties link(ConnectivityManager cm, Network pinned) throws IOException {
        Network current = select(cm);
        if (!current.equals(pinned)) throw new IOException("Wi-Fi changed. Use Settings to probe and select the device again.");
        LinkProperties link = cm.getLinkProperties(current);
        if (link == null || link.getInterfaceName() == null || link.getInterfaceName().isEmpty())
            throw new IOException("Wi-Fi interface information is unavailable.");
        LinkAddress local = source(link);
        for (Network n : cm.getAllNetworks()) if (!n.equals(current)) {
            LinkProperties other = cm.getLinkProperties(n);
            if (other == null) throw new IOException("Network details changed. Wait for Wi-Fi and retry.");
            for (LinkAddress addr : other.getLinkAddresses()) if (addr.getAddress().equals(local.getAddress()))
                throw new IOException("The same Wi-Fi address is used by another network. Resolve the conflict and retry.");
        }
        return link;
    }

    static LinkAddress source(LinkProperties link) throws IOException {
        LinkAddress source = null;
        for (LinkAddress item : link.getLinkAddresses()) {
            if (!(item.getAddress() instanceof Inet4Address)) continue;
            if (source != null) throw new IOException("Wi-Fi has multiple IPv4 addresses; the link is ambiguous.");
            source = item;
        }
        if (source == null) throw new IOException("Wi-Fi has no IPv4 address. Wait for the join and retry.");
        return source;
    }

    /** Require one unambiguous Wi-Fi IPv4 source and a direct route to the target. */
    static Inet4Address require(ConnectivityManager cm, Network network, Inet4Address target) throws IOException {
        LinkProperties link = link(cm,network);
        LinkAddress source = source(link);
        if (!TittleStatus.peer(source.getAddress(), source.getPrefixLength(), target))
            throw new IOException("Enter another host’s unicast address on this Wi-Fi subnet.");
        TittleStatus.RouteChoice choice = new TittleStatus.RouteChoice();
        for (RouteInfo route : link.getRoutes()) {
            if (!route.matches(target)) continue;
            InetAddress via = route.getGateway();
            boolean direct = (via == null || via.isAnyLocalAddress()) && link.getInterfaceName().equals(route.getInterface());
            if (Build.VERSION.SDK_INT >= 33) direct &= route.getType() == RouteInfo.RTN_UNICAST;
            choice.add(route.getDestination().getPrefixLength(), direct);
        }
        if (!choice.onLink()) throw new IOException("No direct Wi-Fi route to this address.");
        return (Inet4Address) source.getAddress();
    }
}