package local.lumatess.preview;

import java.io.IOException;
import java.util.*;
import org.json.*;

/** The only Original selection accepted from the offline WebView. */
final class OriginalRequest {
    final String slug,expectedMac,brightnessKey,resumeTicket; final int brightness; final boolean cacheOnly;
    private OriginalRequest(String s,String m,int b,boolean c,String key,String ticket){resumeTicket=ticket;brightnessKey=key;slug=s;expectedMac=m;brightness=b;cacheOnly=c;}
    private static IOException invalid(){return new OriginalPlayer.Failure("invalid_request",400,"Invalid Original playback request. Nothing sent.");}
    static OriginalRequest parse(JSONObject b)throws IOException{
        List<String> keys=Arrays.asList("ip","selection","originalSlug","brightness","expectedMac","cacheOnly","brightnessKey","resumeTicket");
        Iterator<String> fields=b.keys();while(fields.hasNext())if(!keys.contains(fields.next()))throw invalid();
        for(String key:Arrays.asList("ip","selection","originalSlug"))if(!(b.opt(key) instanceof String)||b.optString(key).isEmpty())throw invalid();
        if(b.has("expectedMac") && !(b.opt("expectedMac") instanceof String))throw invalid();
        Object level=b.has("brightness")?b.opt("brightness"):Integer.valueOf(180);
        if(!(level instanceof Integer)||(Integer)level<0||(Integer)level>255)throw invalid();
        if(b.has("cacheOnly") && !Boolean.TRUE.equals(b.opt("cacheOnly")))throw invalid();
        String key=null;
        boolean restore=b.has("resumeTicket");
        if(restore && (b.has("brightnessKey") || (Integer)level==0))throw invalid();
        if(restore || b.has("brightnessKey")){
            String field=restore?"resumeTicket":"brightnessKey";
            if(!b.has("cacheOnly") || !b.has("brightness") || !(b.opt(field) instanceof String))throw invalid();
            key=b.optString(field);
            if(!key.matches("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"))throw invalid();
        }
        return new OriginalRequest(b.optString("originalSlug"),b.optString("expectedMac",""),(Integer)level,b.has("cacheOnly"),restore?null:key,restore?key:null);
    }
}
