package local.lumatess.preview;
import org.json.*;
import java.io.*;

public class OriginalRequestTest {
    static JSONObject body()throws Exception{return new JSONObject().put("ip","192.168.1.44").put("selection","native-token").put("originalSlug","magnetic-sand").put("brightness",234);}
    static void denied(JSONObject b)throws Exception{try{OriginalRequest.parse(b);}catch(IOException e){return;}throw new AssertionError(b.toString());}
    public static void main(String[] args)throws Exception{
        OriginalRequest b=OriginalRequest.parse(body().put("cacheOnly",true).put("expectedMac","02:11:22:33:44:55"));assert b.cacheOnly && b.brightness==234 && b.slug.equals("magnetic-sand");
        String key=java.util.UUID.randomUUID().toString();
        assert key.equals(OriginalRequest.parse(body().put("cacheOnly",true).put("brightnessKey",key)).brightnessKey);
        assert key.equals(OriginalRequest.parse(body().put("cacheOnly",true).put("resumeTicket",key)).resumeTicket);
        denied(body().put("resumeTicket",key));
        denied(body().put("cacheOnly",true).put("resumeTicket",key).put("brightnessKey",key));
        denied(body().put("cacheOnly",true).put("resumeTicket",key).put("brightness",0));
        denied(body().put("cacheOnly",true).put("resumeTicket",42));
        denied(body().put("brightnessKey",key));
        denied(body().put("cacheOnly",true).put("brightnessKey","bad"));
        JSONObject missing=body().put("cacheOnly",true).put("brightnessKey",key);missing.remove("brightness");denied(missing);
        for(String k:new String[]{"id","version","source","sceneId","replacement","cacheUnverified","sha256","bytes","path","packet","revision"})denied(body().put(k,"override"));
        for(Object v:new Object[]{false,1,"true",JSONObject.NULL})denied(body().put("cacheOnly",v));
        for(Object v:new Object[]{-1,256,"55",12.5,JSONObject.NULL})denied(body().put("brightness",v));
        for(String k:new String[]{"ip","selection","originalSlug","expectedMac"})denied(body().put(k,23));
        for(String k:new String[]{"ip","selection","originalSlug"}){JSONObject v=body();v.remove(k);denied(v);}
        System.out.println("Typed Original bridge allowlist and mixed-selector refusals verified.");
    }
}
