package local.lumatess.preview;

/** Pure matching rules. An editable hint never changes the sending connection. */
final class SmartPolicy {
    private SmartPolicy(){}
    // This identity is evidence only; never persist a pending candidate or restore it as authority.
    static final class Device {
        final String name,mac,address,firmware;
        Device(String name,String mac,String address,String firmware){
            this.name=name;this.mac=mac;this.address=address;this.firmware=firmware;
        }
        boolean matches(Device other){
            return other!=null && name.equals(other.name) && mac.equals(other.mac) &&
                   address.equals(other.address) && firmware.equals(other.firmware);
        }
    }
    // A marker alone is not proof. An early, contradictory or second peer poisons
    // this attempt; duplicate reports from exactly one sender are harmless.
    static final class Reports {
        private String mac,ip;
        private boolean invalid;
        boolean record(String id,String address,boolean armed){
            if(!armed || id==null || address==null || mac!=null && (!mac.equals(id)||!ip.equals(address)))invalid=true;
            if(invalid)return false;
            mac=id;ip=address;return true;
        }
        boolean unique(){return mac!=null&&!invalid;}
    }
    // A single clock for both connect attempts and the read-only identity work.
    static final class Verification {
        private static final long MS=1_000_000L;
        final long end;
        final boolean initial;
        private boolean retried;
        Verification(boolean initial,long now,long stopAt){
            this.initial=initial;
            end=Math.min(stopAt,now+(initial?10000:5000)*MS);
        }
        int connectMs(long now){
            long left=end-now;
            if(left<=0)return 0; // the caller must refuse zero, never pass it to connect
            if(initial && !retried && left>=8500*MS)return 4000;
            return (int)((left+MS-1)/MS);
        }
        boolean retry(long now,boolean transientConnect){
            if(!initial || retried || !transientConnect || end-now<2500*MS)return false;
            retried=true;
            return true;
        }
    }
    // Diagnostics only, after the exact equality check has already failed.
    static String mismatchField(byte[] expected,byte[] actual){
        int n=expected.length;
        if(n>=16 && actual.length==n)for(int i=0;i<n;i++){
            if(expected[i]==actual[i])continue;
            if(i<2)return "SMART_REPLY_HEADER";
            if(i<n-13)return "SMART_REPLY_NAME";
            if(i==n-13)return "SMART_REPLY_SEPARATOR";
            if(i<n-6)return "SMART_REPLY_MAC";
            if(i<n-2)return "SMART_REPLY_IP";
            return "SMART_REPLY_TERMINATOR";
        }
        return "FINISH_REPLY_MISMATCH";
    }
    static final class Once {
        private boolean used;
        synchronized boolean take(Device expected,Device fresh,boolean live,long now,long deadline){
            if(used)return false;
            used=true;
            return live && now<deadline && expected!=null && expected.matches(fresh);
        }
    }
    // Stable codes contain neither identifiers nor permissions to continue an operation.
    enum Outcome {
        INTERRUPTED("Setup interrupted","The saved state does not confirm the result. Your Tittle may have received the Wi-Fi details. Check Discover."),
        NOT_SENT("Nothing sent","Check your 2.4 GHz Wi-Fi and app permissions."),
        NO_REPORT("No reply","Your Tittle may have received the Wi-Fi details. Check Discover before trying again."),
        REPORTED("Tittle not verified","We couldn’t verify the device, so we didn’t finish setup. Check Discover."),
        MULTIPLE("More than one Tittle responded","Setup stopped. Put just one Tittle in setup mode, then try again."),
        VERIFIED_NOT_SENT("Setup stopped","We found a Tittle but didn’t send the finish command. Check Discover before trying again."),
        UNCONFIRMED("No confirmation","The final step may have worked. If the waterfall has stopped, check Discover in Settings. Don’t repeat setup."),
        COMPLETE("Setup confirmed","Your Tittle confirmed setup completion. Use Discover in Settings to check it. Don’t repeat setup.");
        final String heading,message;
        Outcome(String heading,String message){this.heading=heading;this.message=message;}
    }
    static Outcome restore(String code,boolean submitted){
        if(code!=null){
            try{return Outcome.valueOf(code);}catch(IllegalArgumentException stale){return Outcome.INTERRUPTED;}
        }
        return submitted?Outcome.INTERRUPTED:null;
    }

    static final class Observed {
        final String ssid,radio;
        private Observed(String ssid,String radio){this.ssid=ssid;this.radio=radio;}
    }
    // Empty fields permit manual confirmation. A null result rejects the entire observation.
    static Observed observe(String rawSsid,String bssid){
        String name="",radio="";
        // Only the unquoted Android sentinel is redacted. Never guess at hex-encoded bytes.
        if(rawSsid!=null && !rawSsid.isEmpty() && !"<unknown ssid>".equals(rawSsid)){
            if(rawSsid.length()<3 || !rawSsid.startsWith("\"") || !rawSsid.endsWith("\""))return null;
            name=rawSsid.substring(1,rawSsid.length()-1);
            if(!SmartEncoding.ssidText(name))return null;
        }
        if(bssid!=null && !bssid.isEmpty() && !"02:00:00:00:00:00".equals(bssid)){
            if(!SmartEncoding.radio(bssid))return null;
            radio=bssid.toLowerCase(java.util.Locale.ROOT);
        }
        return new Observed(name,radio);
    }

    // The sender is Android's active association, not the radio encoded for the Tittle.
    enum Band {
        HOME("2.4 GHz"), FIVE("5 GHz"), SIX("6 GHz"), UNKNOWN("Unknown");
        final String label;
        Band(String label){this.label=label;}
    }
    static Band band(int mhz){
        if(mhz==2484 || (mhz>=2412 && mhz<=2472 && (mhz-2412)%5==0))return Band.HOME;
        if(mhz>=5160 && mhz<=5885 && mhz%5==0)return Band.FIVE;
        if(mhz==5935 || (mhz>=5955 && mhz<=7115 && (mhz-5955)%20==0))return Band.SIX;
        return Band.UNKNOWN;
    }
    // Hint only: never use the pre-switch observation to authorize a return or a send.
    static String homeHint(String raw,String bssid){
        Observed seen=observe(raw,bssid);
        if(seen==null || seen.ssid.trim().isEmpty() || "<unknown ssid>".equalsIgnoreCase(seen.ssid) ||
           seen.ssid.matches("(?s).*[\\p{Cc}\\p{Cf}\\u2028\\u2029].*"))return "";
        return matches(seen.ssid,seen.radio,seen.ssid,seen.radio,false)?seen.ssid:"";
    }
    static boolean homeReturn(String ssid,String radio,int frequency){
        return band(frequency)!=Band.UNKNOWN && matches(ssid,radio,ssid,radio,false);
    }
    static boolean crossBand(int mhz){
        Band b=band(mhz);return b==Band.FIVE || b==Band.SIX;
    }
    static boolean matches(String observedName,String observedRadio,String name,String target,boolean manual,int mhz){
        if(band(mhz)==Band.HOME)return matches(observedName,observedRadio,name,target,manual);
        // Higher bands require a complete, unmodified association, the same SSID,
        // and a distinct, explicitly supplied 2.4 GHz BSSID. Format cannot prove band.
        return crossBand(mhz) && manual && matches(observedName,observedRadio,name,observedRadio,false)
            && SmartEncoding.radio(target) && !observedRadio.equalsIgnoreCase(target);
    }

    static boolean matches(String observedName,String observedRadio,String name,String radio,boolean manualCheck){
        if(!SmartEncoding.valid(name,radio,""))return false;
        // SSIDs are case- and space-sensitive. Only BSSID hex casing is immaterial.
        if(!observedName.isEmpty() && !observedName.equals(name))return false;
        if(!observedRadio.isEmpty() && !observedRadio.equalsIgnoreCase(radio))return false;
        return manualCheck || (!observedName.isEmpty() && !observedRadio.isEmpty());
    }
}
