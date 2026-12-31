package local.lumatess.preview;

import static local.lumatess.preview.OriginalPlayerTest.*;
import java.nio.ByteBuffer;
import java.nio.file.Paths;
import org.json.JSONObject;

/** Read the source catalog and run the native sender against an in-memory peer only. */
public final class PlaybackLogTest {
    static final String SLUG="spiral-comet";
    static void exercise(Peer peer,String scenario,boolean only,String expected)throws Exception{
        peer.scenario=scenario;peer.writes.clear();
        boolean unverified=expected.equals("selected-cached") && peer.slots.confirmedSlug(IP,MAC,0x4c4f0002,16,OriginalCatalog::matchesPin)==null;
        LocalStudio.CommandReceipt receipt=new LocalStudio.CommandReceipt("studio/device/play",7);
        try{
            OriginalPlayer.Result result=OriginalPlayer.play(originalAssets(SLUG),peer.slots,IP,MAC,MAC,TittleStatus.parse(STATUS),
                SLUG,193,only,()->{},end->MAC,peer::open,receipt);
            assert result.outcome.equals(expected);
            JSONObject response=receipt.originalSuccess(SLUG,result);
            assert Boolean.TRUE.equals(response.get("ok")) && response.getString("originalSlug").equals(SLUG);
            assert response.getString("kind").equals("scene") && response.getString("outcome").equals(expected);
            assert response.getInt("uploadPackets")==result.uploadPackets && response.getInt("uploadBytes")==result.uploadBytes;
            if(unverified)assert Boolean.TRUE.equals(response.get("cacheUnverified")) && result.uploadPackets==0 && result.uploadBytes==0;
            else assert !response.has("cacheUnverified");
        }catch(OriginalPlayer.Failure failure){assert failure.code.equals(expected):failure.code;}
        JSONObject log=receipt.logPlayback();
        if(expected.equals("unverified_cache")){
            assert peer.writes.isEmpty() && log==null;return;
        }
        assert log!=null : "missing assigned identity for "+expected;
        assert log.length()==3 && "Animation".equals(log.getString("kind"));
        byte[] selection=peer.writes.get(1);
        assert selection[0]==0x20 && log.getInt("id")==ByteBuffer.wrap(selection).getInt(4);
        assert log.getInt("version")==16 && selection[8]==16;
        assert peer.writes.size()==(expected.equals("uploaded")?8:2);
    }
    // Feed HTTP replies to the production reader and WebView callback builder.
    // The browser fixture executes the resulting scripts against the actual adapter.
    static void hosted()throws Exception{
        java.net.URI base=java.net.URI.create("http://lan.home.arpa:81/lumatess/");
        java.net.Inet4Address pin=TittleStatus.privateIP("192.168.1.8");
        java.io.BufferedReader input=new java.io.BufferedReader(new java.io.InputStreamReader(System.in,"UTF-8"));
        int id=0;
        for(String line;(line=input.readLine())!=null;){
            org.json.JSONArray item=new org.json.JSONArray(line);
            String route=item.getString(0),body=item.getString(1),data=item.getString(3);
            String response="HTTP/1.1 "+item.getInt(2)+" Test\r\nContent-Type: application/json\r\n"+
                "X-Lumatess-Transport: PRIVATE\r\nX-Other: PRIVATE\r\n"+item.getString(4)+
                "Content-Length: "+data.length()+"\r\n\r\n"+data;
            PinnedWireTest.Fixture wire=new PinnedWireTest.Fixture(response);
            PinnedHttp.Result r=PinnedHttp.send(base,pin,(addr,port)->{assert addr.equals(pin) && port==81;return wire;},"POST",route,body);
            String req=wire.sent.toString("UTF-8");
            assert req.startsWith("POST /lumatess/api/"+route+" HTTP/1.1\r\nHost: lan.home.arpa:81\r\nOrigin: http://lan.home.arpa:81\r\n");
            assert !req.contains("X-Lumatess-") && req.endsWith("\r\n\r\n"+body);
            assert r.status==item.getInt(2) && r.body.equals(data);
            System.out.println(LanServer.replyScript(++id,route,r));
        }
    }
    public static void main(String[] args)throws Exception{
        if("hosted".equals(args[0])){hosted();return;}
        if("lanes".equals(args[0])){
            OriginalSlots slots=new OriginalSlots(new java.io.File(args[1]));
            JSONObject lanes=new JSONObject();
            String digest=new String(new char[64]).replace('\0','0');
            for(int i=2;i<args.length;i++){
                assert OriginalCatalog.hasSlug(args[i]);
                lanes.put(args[i],slots.prepare(IP,MAC,args[i],1,digest,java.util.Collections.singleton(2369)).id);
            }
            System.out.println(lanes);return;
        }
        LocalStudio.CommandReceipt probe=new LocalStudio.CommandReceipt("probe",8);
        CurrentMode.Snapshot snapshot=new CurrentMode.Snapshot("Clock",null,0xfe12ab34L,250);
        probe.observed(snapshot);
        JSONObject mode=probe.logPlayback();
        assert mode!=null && mode.length()==3 && mode.getString("kind").equals("Clock") &&
            mode.getLong("id")==0xfe12ab34L && mode.getInt("version")==250 : "probe metadata absent";
        root=Paths.get(args[0]);originals=Paths.get(args[1]);
        for(OriginalPlayer.IdentityReason reason:OriginalPlayer.IdentityReason.values()){
            LocalStudio.CommandReceipt receipt=new LocalStudio.CommandReceipt("studio/device/play",7);
            for(String phase:new String[]{"not-sent","unknown","sent-unverified"}){
                receipt.accept(phase);
                JSONObject result=receipt.originalFailure(new OriginalPlayer.Failure(reason,"Check the selected Tittle."));
                assert result.getString("code").equals("cube_identity") && result.getInt("status")==409;
                assert result.getString("originalReason").equals(reason.name()) && result.getString("factoryOutcome").equals(phase);
                assert !receipt.originalFailure(new OriginalPlayer.Failure("unverified_cache",409,"No cache.")).has("originalReason");
            }
        }
        Peer peer=peer();
        exercise(peer,"miss",true,"unverified_cache");
        // Force an actual revision rather than accepting a static lane + version 1 guess.
        OriginalCatalog catalog=OriginalCatalog.load(originalAssets(SLUG),SLUG);
        OriginalSlots.Plan old=peer.slots.prepare(IP,MAC,SLUG,1,
            "853a5c95da49feb9027047dcd365e997cfe8d7249fa74da112cc6913ed1929b8",catalog.factory);
        old.begin();old.complete();
        exercise(peer,"miss",false,"uploaded");
        int id=ByteBuffer.wrap(peer.writes.get(1)).getInt(4);
        assert SLUG.equals(peer.slots.confirmedSlug(IP,MAC,id,16,OriginalCatalog::matchesPin));
        assert peer.slots.confirmedSlug(IP,"02:11:22:33:44:56",id,16,OriginalCatalog::matchesPin)==null;
        assert peer.slots.confirmedSlug(IP,MAC,id,1,OriginalCatalog::matchesPin)==null;
        assert peer.slots.confirmedSlug(IP,MAC,id,16,(slug,sha)->false)==null;
        exercise(peer,"hit",true,"selected-cached");
        exercise(peer,"miss",true,"data_required");
        exercise(peer,"ambiguous",false,"invalid_reply");
        assert peer.slots.confirmedSlug(IP,MAC,id,16,OriginalCatalog::matchesPin)==null;
        exercise(peer,"hit",false,"selected-cached");
        assert peer.slots.confirmedSlug(IP,MAC,id,16,OriginalCatalog::matchesPin)==null;
        exercise(peer,"hit",true,"unverified_cache");
        exercise(peer,"miss",false,"uploaded");
        exercise(peer,"hit",false,"selected-cached");
        System.out.println("PASS: actual revised Original wire identity on upload, cache and failure; no guessed identity before assignment");
    }
}
