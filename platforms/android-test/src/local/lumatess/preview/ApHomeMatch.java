package local.lumatess.preview;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashMap;

/** One complete home scan after a purple-confirmed FIN. Never a credential or a device claim. */
final class ApHomeMatch extends HashMap<String,String[]> {
    static boolean paired(String hotspot,String mac){
        if(!SmartEncoding.radio(hotspot) || !SmartEncoding.radio(mac))return false;
        int first=Integer.parseInt(mac.substring(0,2),16);
        return (first&2)==0 && (first|2)==Integer.parseInt(hotspot.substring(0,2),16) &&
            mac.regionMatches(true,2,hotspot,2,15);
    }

    private boolean conflict,invalid;
    boolean conflicted(){return conflict;}
    boolean invalid(){return invalid;}
    private String reject(){invalid=true;return null;}
    @Override public String[] put(String ip,String[] row){
        String[] old=super.put(ip,row);
        if(old!=null && !Arrays.equals(old,row))conflict=true;
        return old;
    }
    @Override public String[] remove(Object ip){conflict=true;return super.remove(ip);}

    // ESP8266 esp_read_mac / esp_derive_mac: station is universal and SoftAP
    // sets the local bit. Compare two observed radios; never synthesize a peer.
    // A match only selects an address for fresh direct status + identity reads.
    String match(String hotspot){
        if(conflict || invalid)return null;
        if(!SmartEncoding.radio(hotspot))return reject();
        String found=null;
        for(java.util.Map.Entry<String,String[]> entry:entrySet()){
            String[] row=entry.getValue();
            if(row==null || row.length!=2 || !SmartEncoding.radio(row[1]))return reject();
            String mac=row[1];
            if(!paired(hotspot,mac))continue;
            String name=row[0];
            if(found!=null){conflict=true;return null;}
            if(name==null || name.trim().isEmpty() || name.getBytes(StandardCharsets.UTF_8).length>20 ||
               name.matches("(?s).*[\\p{Cc}\\p{Cf}\\u2028\\u2029\\ufffd].*"))return reject();
            found=entry.getKey();
        }
        return found;
    }
}
