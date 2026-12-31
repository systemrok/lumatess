package local.lumatess.preview;

import java.io.*;
import java.net.*;
import java.util.Arrays;
import org.json.*;

/** In-memory device peers and an isolated temporary Original ledger. No live network. */
public final class ReceivedRepliesTest {
    static final byte[] STATUS=new byte[27], ACK={0,0,0x10,0,13,10};
    static {
        STATUS[0]=0x60; STATUS[1]=2; STATUS[2]=10; STATUS[6]=65; STATUS[25]=13; STATUS[26]=10;
    }
    static class Peer extends Socket {
        final byte[][] replies;
        int writes;
        ByteArrayInputStream in=new ByteArrayInputStream(new byte[0]);
        Peer(byte[]... replies){this.replies=replies;}
        public InetAddress getInetAddress(){return InetAddress.getLoopbackAddress();}
        public void setSoTimeout(int timeout){}
        public InputStream getInputStream(){return new InputStream(){
            public int available(){return in.available();}
            public int read(){return in.read();}
            public int read(byte[] b,int off,int len){return in.read(b,off,len);}
        };}
        public OutputStream getOutputStream(){return new OutputStream(){
            public void write(int b){throw new AssertionError();}
            public void write(byte[] b){in=new ByteArrayInputStream(replies[writes++]);}
        };}
    }
    static LocalStudio.CommandReceipt start(String op,boolean enabled)throws Exception{
        LocalStudio.CommandReceipt receipt=new LocalStudio.CommandReceipt(op,1);
        receipt.beginCapture(enabled);
        return receipt;
    }
    static JSONObject finish(LocalStudio.CommandReceipt receipt)throws Exception{
        receipt.endCapture();
        JSONObject metadata=receipt.metadata();
        return metadata==null?null:metadata.optJSONObject("receivedReplies");
    }
    static void check(JSONObject capture,String... expected)throws Exception{
        assert capture!=null : "Missing standalone receivedReplies";
        assert capture.length()==2 && capture.getLong("omittedBytes")==0;
        JSONArray rows=capture.getJSONArray("records");
        assert rows.length()==expected.length : rows;
        for(int i=0;i<expected.length;i++){
            JSONObject row=rows.getJSONObject(i);
            assert row.length()==2 && row.getString("protocol").equals("TCP") && row.getString("hex").equals(expected[i]) : row;
        }
    }
    static String hex(byte[] bytes){
        StringBuilder out=new StringBuilder();
        for(byte b:bytes)out.append(String.format("%02x",b&255));
        return out.toString();
    }
    static void ordinary(boolean enabled)throws Exception{
        LocalStudio.CommandReceipt probe=start("probe",enabled);
        Peer peer=new Peer(STATUS);
        TittleStatus.parse(new ModeSocket(peer).exchange(TittlePackets.status(),System.nanoTime()+3000000000L,()->{}));
        assert peer.writes==1;
        JSONObject status=finish(probe);
        if(enabled)check(status,hex(STATUS));else assert status==null;
        LocalStudio.CommandReceipt lamp=start("light",enabled);
        peer=new Peer(STATUS,ACK);
        byte[] actual=ControlTarget.light(new ModeSocket(peer,lamp),TittlePackets.light(222,173,190,239),()->{},s->{});
        assert peer.writes==2 && Arrays.equals(ACK,actual);
        JSONObject result=finish(lamp);
        if(enabled)check(result,hex(STATUS),"000010000d0a");else assert result==null;
    }
    static void stagedReads()throws Exception{
        // Plain in-memory controls. No provisioning, claim, network or setup session.
        for(boolean verified:new boolean[]{false,true}){
            LocalStudio.CommandReceipt receipt=start("light",false);
            receipt.stageControls(true);
            Peer peer=new Peer(new byte[]{0x70,4,65,0,0,0,13,10},STATUS,ACK);
            ModeSocket session=new ModeSocket(peer,receipt).stageControlReads(receipt.pendingControls);
            // Identity reads on this socket must never enter the staged status/Lamp receipt.
            session.exchangeExact(new byte[]{0x70,3,13,10},8,System.nanoTime()+3000000000L,()->{});
            ControlTarget.light(session,TittlePackets.light(1,2,3,4),()->{},s->{});
            assert peer.writes==3 && receipt.metadata()==null;
            ModeSocket.received(new byte[]{99},0,1); // no ambient observer
            receipt.completeControls(verified);
            assert receipt.pendingControls==null;
            JSONObject captured=finish(receipt);
            if(verified)check(captured,hex(STATUS),hex(ACK));else assert captured==null;
        }
        for(String op:new String[]{"scan","probe","light","interfaces","unknown"}){
            LocalStudio.CommandReceipt receipt=start(op,false);
            receipt.stageControls(false);
            assert receipt.pendingControls==null;
            receipt.stageControls(true);
            assert (receipt.pendingControls!=null)==(op.equals("light") || op.equals("probe"));
            receipt.completeControls(false);
            assert finish(receipt)==null;
        }
    }
    static void modeProbe()throws Exception{
        LocalStudio.CommandReceipt receipt=start("probe",true);
        String music="700540000000000008cb05203fffffffffff0d0a";
        receipt.observed(new CurrentMode.Snapshot("Music",music,2251,5));
        receipt.endCapture();
        JSONObject metadata=receipt.metadata();
        assert "Music".equals(metadata.getString("kind")) && metadata.getInt("id")==2251;
        check(metadata.optJSONObject("receivedReplies"),music);
    }
    static void factory()throws Exception{
        LocalStudio.CommandReceipt receipt=start("studio/device/play",true);
        Peer peer=new Peer();
        for(byte[] response:new byte[][]{STATUS,TittlePackets.NEED_DATA,{0,0,36,0,13,10},{0,1,36,0,13,10}}){
            peer.in=new ByteArrayInputStream(response);
            byte[] actual=TittleLink.readReply(peer,response==STATUS?(byte)0x60:response[2],response==STATUS?29:7,System.nanoTime()+3000000000L);
            assert Arrays.equals(actual,response);
        }
        check(finish(receipt),hex(STATUS),"00002001010d0a","000024000d0a","000124000d0a");
    }
    static void discovery()throws Exception{
        LocalStudio.CommandReceipt receipt=start("scan",true);
        InetAddress local=TittleStatus.privateIP("10.88.0.50"), peer=TittleStatus.privateIP("10.88.0.97");
        final byte[] info={0x70,4,65,0,2,0,0,0,0,97,10,88,0,97,13,10};
        class Inventory extends DiscoveryScan.Transport {
            long now;
            int sends,index,reads;
            public void close(){}
            void prepare(){}
            void verify(){}
            boolean direct(InetAddress address){return true;}
            void broadcast(byte[] b){sends++;}
            DiscoveryScan.Callback next(int timeout){
                now+=timeout;
                if(++index>3)return null;
                byte[] frame=info.clone();
                if(index==1)frame[13]=88; // wrong peer, even though the header looks right
                return new DiscoveryScan.Callback(peer){
                    boolean datagram(){return index!=3;}
                    int read(byte[] b,int offset,int wait){
                        if(offset!=0)return -1;
                        System.arraycopy(frame,0,b,0,frame.length);return frame.length;
                    }
                    public void close(){}
                };
            }
        }
        Inventory io=new Inventory();io.observer=receipt.discovery();
        java.util.List<String> found=DiscoveryScan.inventory(io,local,24,()->false,()->io.now,5000,
            new java.util.HashMap<>(),new java.util.HashMap<>(),(ip,ms)->{io.reads++;return STATUS;});
        assert found.size()==1 && io.sends==1 && io.reads==1;
        JSONObject result=finish(receipt);
        assert result!=null : "Missing validated discovery replies";
        JSONArray rows=result.getJSONArray("records");
        assert rows.length()==3 && rows.getJSONObject(0).getString("protocol").equals("UDP");
        assert rows.getJSONObject(1).getString("protocol").equals("TCP");
        for(int i=0;i<2;i++)assert rows.getJSONObject(i).getString("hex").equals(hex(info));
        assert rows.getJSONObject(2).getString("hex").equals(hex(STATUS));
    }
    static void commands()throws Exception{
        for(String op:new String[]{"studio/modes/start","studio/weather/start","off","rename"}){
            LocalStudio.CommandReceipt receipt=start(op,true);
            Peer peer=new Peer(ACK);
            ModeSocket session=new ModeSocket(peer);
            long end=System.nanoTime()+3000000000L;
            if(op.equals("studio/modes/start"))session.exchangeSelection(CachedModes.music("glow",123,45),end,()->{},null);
            else if(op.equals("rename"))session.exchangeExact(new byte[]{0x70,2,13,10},6,end,()->{});
            else if(op.equals("off"))session.exchange(TittlePackets.light(0,0,0,0),end,()->{});
            else session.exchangeWeather25(new byte[]{(byte)0xb0,1,13,10},end,()->{});
            assert peer.writes==1;
            check(finish(receipt),hex(ACK)); // Even an unexpected frame is evidence, not an ACK claim.
        }
        LocalStudio.CommandReceipt failed=start("light",true);
        Peer peer=new Peer(STATUS,new byte[]{0,1});
        try{
            ControlTarget.light(new ModeSocket(peer,failed),TittlePackets.light(1,2,3,4),()->{},s->{});
            throw new AssertionError("truncated reply accepted");
        }catch(IOException expected){assert peer.writes==2;}
        check(finish(failed),hex(STATUS),"0001");
    }
    static void original(String[] args)throws Exception{
        OriginalPlayerTest.root=java.nio.file.Paths.get(args[0]);
        OriginalPlayerTest.originals=java.nio.file.Paths.get(args[1]);
        OriginalPlayerTest.Peer peer=OriginalPlayerTest.peer();
        String slug="spiral-comet", mac=OriginalPlayerTest.MAC;
        LocalStudio.CommandReceipt receipt=start("studio/device/play",true);
        OriginalPlayer.Result result=OriginalPlayer.play(OriginalPlayerTest.originalAssets(slug),peer.slots,
            OriginalPlayerTest.IP,mac,mac,TittleStatus.parse(OriginalPlayerTest.STATUS),slug,193,false,
            ()->{},end->mac,peer::open,receipt);
        assert result.uploadPackets==6 && peer.writes.size()==8;
        JSONObject capture=finish(receipt);
        StringBuilder expected=new StringBuilder(hex(OriginalPlayerTest.STATUS)+"00002001010d0a");
        for(int i=0;i<result.uploadPackets;i++)expected.append(String.format("%04x24000d0a",i));
        StringBuilder received=new StringBuilder();
        JSONArray rows=capture.getJSONArray("records");
        for(int i=0;i<rows.length();i++)received.append(rows.getJSONObject(i).getString("hex"));
        assert received.toString().equals(expected.toString()) : received;
        assert receipt.metadata().getString("kind").equals("Animation");
        assert !receipt.originalSuccess(slug,result).has("receivedReplies");
    }
    static void bounds()throws Exception{
        LocalStudio.CommandReceipt receipt=start("probe",true);
        ModeSocket.received(new byte[65539],0,65539);
        ModeSocket.received(ACK,0,ACK.length);
        JSONObject capture=finish(receipt);
        assert capture.getJSONArray("records").getJSONObject(0).getString("hex").length()==131072;
        assert capture.getInt("omittedBytes")==9;
        receipt=start("studio/modes/start",true);
        for(int i=0;i<515;i++)ModeSocket.received(ACK,0,ACK.length);
        capture=finish(receipt);
        assert capture.getJSONArray("records").length()==512 && capture.getInt("omittedBytes")==18;
        for(String op:new String[]{"interfaces","studio/weather/current","studio/weather/cities","unknown","scan"}){
            receipt=start(op,true);
            ModeSocket.received(ACK,0,ACK.length);
            assert finish(receipt)==null : op;
        }
        receipt=start("probe",true);
        Thread unrelated=new Thread(()->ModeSocket.received(ACK,0,ACK.length));
        unrelated.start();unrelated.join();
        assert finish(receipt)==null;
        ModeSocket.received(ACK,0,ACK.length);
        assert receipt.metadata()==null;
    }
    static void passiveIdentity()throws Exception{
        LocalStudio.CommandReceipt receipt=start("probe",true);
        Inet4Address peer=TittleStatus.privateIP("10.88.0.97");
        byte[] info={0x70,4,65,0,2,0,0,0,0,97,10,88,0,97,13,10};
        String mac=OriginalIdentity.resolve(peer,"wlan0","A",35,System.nanoTime()+1000000000L,
            (proc,end)->null,end->new Socket(){
                public InetAddress getInetAddress(){return peer;}
                public int getPort(){return 9999;}
                public void setSoTimeout(int ms){}
                public InputStream getInputStream(){return new ByteArrayInputStream(info);}
            });
        assert mac.equals("02:00:00:00:00:61");
        check(finish(receipt),hex(info));
    }
    public static void main(String[] args)throws Exception{
        ordinary(true);ordinary(false);
        passiveIdentity();
        commands();original(args);bounds();
        discovery();
        factory();
        stagedReads();
        modeProbe();
    }
}