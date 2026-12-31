package local.lumatess.preview;

import java.nio.ByteBuffer;
import java.net.InetAddress;

/** Conservative policy for observations supplied by Android. Unknown is not a positive match. */
final class ApLinkProof {
    private ApLinkProof(){}
    static boolean radio(String observed,String expected,String bssid){
        return expected!=null && ("\""+expected+"\"").equals(observed) && validRadio(bssid);
    }
    static boolean validRadio(String bssid){
        return bssid!=null &&
            bssid.matches("(?i)[0-9a-f]{2}(?::[0-9a-f]{2}){5}") &&
            !bssid.equals("02:00:00:00:00:00") && !bssid.equals("00:00:00:00:00:00") && (Integer.parseInt(bssid.substring(0,2),16)&1)==0;
    }
    /** Consume only IPv4 routes from the selected Network's LinkProperties. */
    static final class Routes {
        private final String iface; private final InetAddress target;
        private int defaults; private boolean badGateway;
        private final TittleStatus.RouteChoice effective=new TittleStatus.RouteChoice();
        Routes(String iface,InetAddress target){this.iface=iface;this.target=target;}
        void add(int prefix,boolean matches,boolean unicast,String routeIface,InetAddress via){
            boolean scoped=iface.equals(routeIface);
            if(prefix==0){defaults++;badGateway|=!scoped||!unicast||!target.equals(via);}
            if(matches)effective.add(prefix,scoped&&unicast&&(via==null||via.isAnyLocalAddress()));
        }
        ApNetworkCheck.Reason problem(){
            if(defaults!=1||badGateway)return ApNetworkCheck.Reason.GATEWAY;
            return effective.onLink()?null:ApNetworkCheck.Reason.ROUTE;
        }
    }
    static boolean matchesIp(byte[] source,int wifiAddress){
        return source!=null&&source.length==4&&Integer.reverseBytes(ByteBuffer.wrap(source).getInt())==wifiAddress;
    }
    static boolean subnet(byte[] source,int prefix){
        if(source==null||source.length!=4||prefix<16||prefix>30)return false;
        int src=ByteBuffer.wrap(source).getInt(),gateway=0xc0a80101,hosts=-1>>>prefix;
        return src!=gateway && ((src^gateway)&~hosts)==0 && (src&hosts)!=0 && (src&hosts)!=hosts;
    }
}
