package local.lumatess.preview;

import java.io.IOException;
import java.util.*;
import org.json.*;

/** The only Original selection accepted from the offline WebView. */
final class OriginalRequest {
    final String slug,expectedMac; final int brightness; final boolean cacheOnly;
    private OriginalRequest(String s,String m,int b,boolean c){slug=s;expectedMac=m;brightness=b;cacheOnly=c;}
    private static IOException invalid(){return new OriginalPlayer.Failure("invalid_request",400,"Invalid Original playback request. Nothing sent.");}
    static OriginalRequest parse(JSONObject b)throws IOException{
        List<String> keys=Arrays.asList("ip","selection","originalSlug","brightness","expectedMac","cacheOnly");
        Iterator<String> fields=b.keys();while(fields.hasNext())if(!keys.contains(fields.next()))throw invalid();
        for(String key:Arrays.asList("ip","selection","originalSlug"))if(!(b.opt(key) instanceof String)||b.optString(key).isEmpty())throw invalid();
        if(b.has("expectedMac") && !(b.opt("expectedMac") instanceof String))throw invalid();
        Object level=b.has("brightness")?b.opt("brightness"):Integer.valueOf(180);
        if(!(level instanceof Integer)||(Integer)level<0||(Integer)level>255)throw invalid();
        if(b.has("cacheOnly") && !Boolean.TRUE.equals(b.opt("cacheOnly")))throw invalid();
        return new OriginalRequest(b.optString("originalSlug"),b.optString("expectedMac",""),(Integer)level,b.has("cacheOnly"));
    }
}
