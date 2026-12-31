package local.lumatess.preview;

import java.io.IOException;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;

/** Fixed messages only: never print an observed name, radio, address or exception. */
final class ApNetworkCheck {
    enum Reason {
        NETWORK_ACCESS("Network access is denied. Check the app’s Network permission."),
        LOCATION_ACCESS("Allow precise location while using the app in App info → Permissions."),
        LOCATION_OFF("Device Location is off. Turn it on to read the connected Wi-Fi name."),
        NO_WIFI("No connected Wi-Fi is visible to the app. Stay connected even without internet. "),
        MULTIPLE_WIFI("More than one Wi-Fi network is visible. Disconnect the other Wi-Fi connection and retry."),
        VPN("Use a single direct Wi-Fi connection, then retry."),
        NOT_DEFAULT("Home discovery needs the joined home Wi-Fi to be the active network."),
        HOME_BAND("Reconnect to your home Wi-Fi with a visible network name, radio and known band, then retry."),
        SETUP_HOTSPOT("You’re connected to Tittle-AP. Reconnect to your home Wi-Fi and retry."),
        UNKNOWN_BAND("Android couldn’t confirm a supported Wi-Fi band. Connect to 2.4 GHz Wi-Fi and retry."),
        CROSS_IDENTITY("Android needs to show the current Wi-Fi name and radio address for cross-band setup. Check precise location access or switch to 2.4 GHz Wi-Fi."),
        UNSUPPORTED_IDENTITY("Android reported a Wi-Fi name or radio identifier that Smart setup cannot use. Check the network and retry."),
        PENDING("Android did not supply the Wi-Fi connection details in time. Wait for the join to finish and retry."),
        NO_INFO("Android did not supply Wi-Fi radio information for this connection. Wait for the join and check app permissions."),
        BLOCKED("Android reports this network is blocked for the app. Check app Network access and network restrictions."),
        SSID_HIDDEN("Android withheld the connected Wi-Fi name. Check precise location and device Location, then retry."),
        WRONG_SSID("The connected Wi-Fi name does not exactly match the required network. Rejoin it and retry."),
        BSSID_HIDDEN("The access point’s radio identifier is missing, redacted or invalid. Check precise location and rejoin the network."),
        SOURCE("Wi-Fi has not reported an IPv4 address. Wait for the join to finish and retry."),
        MULTIPLE_SOURCE("Wi-Fi reports multiple IPv4 source addresses. The app cannot choose one safely."),
        SOURCE_CONFLICT("Another network uses the same local IPv4 address. Disconnect the conflicting connection and retry."),
        SUBNET("The Wi-Fi address or prefix is not a usable host on the setup subnet. Recheck the join and IP configuration."),
        SOURCE_MISMATCH("The Wi-Fi radio and interface report different local addresses. Wait for the join to settle and retry."),
        GATEWAY("The Wi-Fi interface does not report exactly one IPv4 default gateway at the setup address. Rejoin Tittle-AP and retry."),
        ROUTE("The best route to the setup address is not directly on the selected Wi-Fi interface. Recheck the join and network configuration."),
        CHANGED("The verified Wi-Fi connection changed. Check Wi-Fi again before sending."),
        CANCELLED("The Wi-Fi check was cancelled."),
        UNAVAILABLE("Android could not provide network state. Check the app’s network access and retry.");
        final String message; Reason(String message){this.message=message;}
    }
    static final class Failure extends IOException {
        final Reason reason; Failure(Reason reason){super(reason.message);this.reason=reason;}
    }
    // Callback thread writes; worker reads. No identity is ever borrowed from another handle.
    static final class Observations<K,V> {
        private final Map<K,V> radios=new HashMap<>();private final Map<K,Boolean> blocked=new HashMap<>();
        synchronized void info(K key,V value){radios.put(key,value);}
        synchronized void blocked(K key,boolean value){blocked.put(key,value);}
        synchronized void lost(K key){radios.remove(key);blocked.remove(key);}
        synchronized V current(K key)throws Failure {
            if(!blocked.containsKey(key)||!radios.containsKey(key))throw new Failure(Reason.PENDING);
            if(blocked.get(key))throw new Failure(Reason.BLOCKED);
            V radio=radios.get(key);if(radio==null)throw new Failure(Reason.NO_INFO);return radio;
        }
    }
    static <K> K pick(List<K> wifi,boolean vpn,K required)throws Failure {
        if(vpn)throw new Failure(Reason.VPN);
        if(wifi.isEmpty())throw new Failure(Reason.NO_WIFI);
        if(wifi.size()!=1)throw new Failure(Reason.MULTIPLE_WIFI);
        K n=wifi.get(0);
        if(required!=null&&!required.equals(n))throw new Failure(Reason.NOT_DEFAULT);
        return n;
    }
    static String radio(String ssid,String expected,String bssid)throws Failure {
        if(ssid==null||ssid.isEmpty()||"<unknown ssid>".equals(ssid))throw new Failure(Reason.SSID_HIDDEN);
        if(expected==null||!("\""+expected+"\"").equals(ssid))throw new Failure(Reason.WRONG_SSID);
        if(!ApLinkProof.radio(ssid,expected,bssid))throw new Failure(Reason.BSSID_HIDDEN);
        return bssid.toLowerCase(java.util.Locale.ROOT);
    }
    // Ephemeral permission for one finish only. The caller also needs a fresh
    // ApWifiLink (SSID, unique interface/source, scoped gateway and direct route).
    static final class Rejoin {
        private final String original;
        final long deadline;
        private boolean claimed,revoked;
        Rejoin(String original,long deadline){this.original=original;this.deadline=deadline;}
        private boolean same(String radio,long now){
            return !revoked && now<deadline && ApLinkProof.validRadio(original)
                && original.equalsIgnoreCase(radio);
        }
        synchronized boolean matches(String radio,long now){return !claimed && same(radio,now);}
        synchronized boolean claim(String radio,long now){
            if(!matches(radio,now))return false;
            claimed=true;return true;
        }
        synchronized boolean authorized(String radio,long now){return claimed && same(radio,now);}
        // -1 rejects stale or incomplete proof. Zero skips only the wait: the
        // Tittle will still address callbacks to the IPv4 in the submission.
        synchronized long reportUntil(String radio,byte[] submitted,byte[] current,long now,long finishBy){
            if(!authorized(radio,now) || now>=finishBy || submitted==null || submitted.length!=4 ||
               current==null || current.length!=4)return -1;
            if(!java.util.Arrays.equals(submitted,current))return 0;
            return Math.min(Math.min(deadline,finishBy),now+11000);
        }
        synchronized void revoke(){revoked=true;}
    }
    interface Read<T>{T get()throws Failure;}
    static <T>T await(Read<T> read,BooleanSupplier cancelled,int ms)throws Failure {
        return await(read,cancelled,ms,true);
    }
    static <T>T await(Read<T> read,BooleanSupplier cancelled,int ms,boolean allowJoinToSettle)throws Failure {
        long end=System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(ms);
        while(true){
            if(cancelled.getAsBoolean())throw new Failure(Reason.CANCELLED);
            try{T value=read.get();if(cancelled.getAsBoolean())throw new Failure(Reason.CANCELLED);if(System.nanoTime()>=end)throw new Failure(Reason.PENDING);return value;}
            catch(Failure f){long left=end-System.nanoTime();
                boolean settling=f.reason==Reason.NO_WIFI||f.reason==Reason.NO_INFO||f.reason==Reason.SSID_HIDDEN||f.reason==Reason.BSSID_HIDDEN||
                                 f.reason==Reason.WRONG_SSID||f.reason==Reason.SOURCE||f.reason==Reason.GATEWAY||f.reason==Reason.ROUTE;
                if(left<=0||f.reason!=Reason.PENDING&&!(allowJoinToSettle&&settling))throw f;
                try{TimeUnit.NANOSECONDS.sleep(Math.min(left,TimeUnit.MILLISECONDS.toNanos(80)));}
                catch(InterruptedException e){Thread.currentThread().interrupt();throw new Failure(Reason.CANCELLED);}
            }
        }
    }
}
