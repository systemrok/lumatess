package local.lumatess.preview;

import static local.lumatess.preview.TittleRenameTest.*;
import java.io.IOException;
import org.json.JSONObject;

/** Call the actual bridge logic with JSON, a selected peer and in-memory sockets. */
public final class RenameBridgeFixture {
    static JSONObject request()throws Exception{
        return new JSONObject().put("ip",IP).put("expectedMac",MAC).put("name",NAME).put("selection","proof");
    }
    static JSONObject call(JSONObject body,String selectedMac,Peer peer)throws Exception{
        return LocalStudio.rename(body,TittleStatus.privateIP(IP),"proof",selectedMac,TittleStatus.parse(peer.selected),
            ()->{}, end->{peer.opens++;peer.closed=false;return new ModeSocket(peer);},
            result->check(NAME.equals(result.name),"selected status must refresh from readback"));
    }
    public static void main(String[] args)throws Exception{
        for(JSONObject bad:new JSONObject[]{request().put("raw",true), request().put("ip","10.77.0.92"),
            request().put("ip",1234),request().put("selection","expired"),request().put("selection",JSONObject.NULL),
            request().put("expectedMac",true),request().put("expectedMac","02:00:00:00:00:01"),
            request().put("name",1234),request().put("name",(Object)null),request().put("name"," leading")}){
            Peer peer=new Peer();
            try{call(bad,MAC,peer);throw new AssertionError("invalid request accepted");}catch(IOException expected){}
            check(peer.opens==0,"invalid body opened socket");
        }
        Peer silver=new Peer().firmware(5);silver.silent=true;
        JSONObject verified=call(request(),MAC,silver);
        check(verified.getBoolean("verified") && "missing".equals(verified.getString("renameAck")) &&
              "2.5".equals(verified.getJSONObject("device").getString("firmwareVersionLabel")) &&
              silver.opens==2 && silver.sent.size()==5,"2.5 silent ACK still requires fresh readback");
        Peer peer=new Peer();JSONObject reply=call(request(),"",peer), d=reply.getJSONObject("device");
        check(peer.closes==2 && reply.length()==4 && reply.getString("renameAck").equals("received") && reply.getBoolean("ok") && reply.getBoolean("verified") &&
              d.length()==4 && IP.equals(d.getString("ipAddress")) && MAC.equals(d.getString("macAddress")) &&
              NAME.equals(d.getString("name")) && "2.10".equals(d.getString("firmwareVersionLabel")),"verified response only");
        System.out.println("PASS: standalone JSON boundary, selection pin and verified device response");
    }
}
