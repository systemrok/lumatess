package local.lumatess.preview;

import java.io.IOException;
import java.net.Inet4Address;
import java.util.Arrays;
import static local.lumatess.preview.TittleRenameTest.*;

/** Real selector and ModeSocket, with fragmented replies from an in-memory peer only. */
public final class GuardedMusicTest {
    static final byte[] QUERY={0x70,5,13,10};
    static final byte[] COMMAND={0x41,0,0,0x16,0x34,(byte)201,56,6,0,0,0,0,0,13,10};
    static byte[] music(){
        // Glow v6, old slider values. Interior CRLF must not terminate the frame.
        return new byte[]{0x70,5,0x40,13,10,0,0,0,0x16,0x34,6,41,7,-1,-1,-1,-1,-1,13,10};
    }
    static final class Fixture extends Peer implements CachedModes.Link {
        final CachedModes.Intent intent=new CachedModes.Intent(23);
        long now;
        final CachedModes modes=new CachedModes(CachedModesTest::asset,20000,()->now);
        final String token;
        Inet4Address peer=TittleStatus.privateIP(IP);
        Fixture()throws IOException{
            token=modes.issue(modes.beginProbe(),IP,TittleStatus.parse(selected));
            replies[1]=music();
        }
        public Inet4Address getInetAddress(){return peer;}
        Runnable atPeerCheck=()->{};
        public int getPort(){if(sent.size()==2)atPeerCheck.run();return TittleStatus.PORT;}
        boolean sameSource=true;
        int afterRead;
        Runnable beforeWrite=()->{};
        public void requireLan(){if(sent.size()==2 && ++afterRead==2)beforeWrite.run();}
        public void requireRenewalLan()throws IOException{
            requireLan();if(!sameSource)throw new IOException("source changed");
        }
        public CachedModes.Session open(long end){check(++opens==1,"reconnect");return new ModeSocket(this);}
        CachedModes.Result start(Object flag,boolean cacheOnly,boolean renew,String slug)throws IOException{
            byte[] cmd=CachedModes.clockFace(slug)?CachedModes.clock(slug,44,2028,2,29,23,58,59):CachedModes.music(slug,201,56);
            return modes.start(IP,token,slug,cmd,flag,this,cacheOnly,null,renew,intent);
        }
        CachedModes.Result adjust()throws IOException{return start(true,true,false,"glow");}
        void verify(byte[]... packets){
            check(sent.size()==packets.length && opens==closes && opens==(packets.length==0?0:1),"unexpected request, retry or leak");
            for(int i=0;i<packets.length;i++)check(Arrays.equals(sent.get(i),packets[i]),"wrong packet at "+i);
        }
    }
    public static void main(String[] args)throws Exception{
        for(Object flag:new Object[]{false,"true",1,new Object()}){
            Fixture f=new Fixture();
            IdleModeTest.denied(()->f.start(flag,true,false,"glow"),"invalid_request",false);
            f.verify();
        }
        Fixture invalid=new Fixture();
        IdleModeTest.denied(()->invalid.start(true,true,false,"digital"),"invalid_request",false);
        IdleModeTest.denied(()->invalid.start(true,false,false,"glow"),"invalid_request",false);
        IdleModeTest.denied(()->invalid.start(true,true,true,"glow"),"invalid_request",false);
        IdleModeTest.denied(()->invalid.start(true,false,true,"glow"),"invalid_request",false);
        invalid.verify();
        for(int i:new int[]{0,1,2,6,7,8,9,10,13,14,15,16,17,18,19}){
            Fixture changed=new Fixture();changed.replies[1][i]^=1;
            IdleModeTest.denied(changed::adjust,"music_unverified",false);
            changed.verify(TittlePackets.status(),QUERY);
        }
        for(int n:new int[]{0,10,14,19,21}){
            Fixture bad=new Fixture();bad.replies[1]=Arrays.copyOf(music(),n);
            IdleModeTest.denied(bad::adjust,"music_unverified",false);
            bad.verify(TittlePackets.status(),QUERY);
        }
        Fixture clock=new Fixture();clock.replies[1][2]=0x30;
        IdleModeTest.denied(clock::adjust,"music_unverified",false);
        clock.verify(TittlePackets.status(),QUERY);
        Fixture authored=new Fixture();
        authored.replies[1][8]=0x6d;authored.replies[1][9]=0x35;authored.replies[1][10]=34;
        authored.replies[2]=new byte[]{0,0,0x41,0,13,10};
        check(authored.start(true,true,false,"sound-terrain").modeAckVerified,"authored Music refused");
        authored.verify(TittlePackets.status(),QUERY,CachedModes.music("sound-terrain",201,56));
        Fixture ordinary=new Fixture();ordinary.replies[1]=new byte[]{0,0,13,10};
        check(ordinary.start(null,true,false,"glow").modeAckVerified,"unflagged adjustment changed");
        ordinary.verify(TittlePackets.status(),COMMAND);
        Fixture wrongPeer=new Fixture();wrongPeer.peer=TittleStatus.privateIP("10.77.0.92");
        IdleModeTest.denied(wrongPeer::adjust,"music_unverified",false);
        wrongPeer.verify(TittlePackets.status());
        Fixture expired=new Fixture();expired.now=IdleModeTest.TTL;
        IdleModeTest.denied(expired::adjust,"mode_expired",false);
        expired.verify();
        Fixture other=new Fixture();other.replies[0]=status("Other");
        IdleModeTest.denied(other::adjust,"status_unverified",false);
        other.verify(TittlePackets.status());
        for(String fault:new String[]{"cancel","expired","replaced","source","stale","queued"}){
            Fixture raced=new Fixture();String code;
            switch(fault){
                case "cancel": raced.beforeWrite=()->raced.intent.cancel(23);code="mode_cancelled";break;
                case "expired": raced.beforeWrite=()->raced.now=IdleModeTest.TTL;code="mode_expired";break;
                case "replaced": raced.beforeWrite=raced.modes::beginProbe;code="selection_changed";break;
                case "source": raced.beforeWrite=()->raced.sameSource=false;code="selection_changed";break;
                case "stale": raced.beforeWrite=()->raced.now=1_000_000_000L;code="music_unverified";break;
                default: raced.beforeWrite=()->raced.pending=new java.io.ByteArrayInputStream(new byte[]{1});code="music_unverified";
            }
            IdleModeTest.denied(raced::adjust,code,false);
            raced.verify(TittlePackets.status(),QUERY);
        }
        Fixture late=new Fixture();late.atPeerCheck=late.modes::beginProbe;
        IdleModeTest.denied(late::adjust,"selection_changed",false);
        late.verify(TittlePackets.status(),QUERY);
        for(byte[] ack:new byte[][]{TittlePackets.NEED_DATA,{0,0,0x41,1,1,13,10},{},{0,0,0x34,0,13,10}}){
            Fixture miss=new Fixture();miss.replies[2]=ack;
            IdleModeTest.denied(miss::adjust,ack.length==7?"data_required":"mode_ack_unverified",true);
            miss.verify(TittlePackets.status(),QUERY,COMMAND);
        }
        Fixture f=new Fixture();
        CachedModes.Result result=f.adjust();
        check(result.modeAckVerified && !result.uploadAckVerified && result.uploadPackets==0,"wrong acknowledgement");
        f.verify(TittlePackets.status(),QUERY,COMMAND);
        System.out.println("PASS: guarded cache-only Music adjustment");
    }
}
