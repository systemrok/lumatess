package local.lumatess.preview;

import java.io.*;
import java.net.*;
import java.nio.ByteBuffer;
import java.util.*;
import java.util.concurrent.*;

/** Real production ModeSocket and selector. Only this test connects to loopback. */
public class ModeTransferTest {
    static final String IP=CachedModesTest.IP;
    static void check(boolean ok,String why){if(!ok)throw new AssertionError(why);}
    static byte[] command(String slug){return CachedModes.clockFace(slug)?CachedModes.clock(slug,44,2028,2,29,23,58,59):CachedModes.music(slug,44,53);}
    static int u16(byte[] b,int offset){return ((b[offset]&255)<<8)|(b[offset+1]&255);}
    static byte[] read(DataInputStream in,int n)throws IOException{byte[] bytes=new byte[n];in.readFully(bytes);return bytes;}
    static void scenario(String slug,String behavior,String error)throws Exception{
        byte[] cmd=command(slug);int op=cmd[0], id=ByteBuffer.wrap(cmd).getInt(op==0x34?4:1);
        byte[] expected=CachedModesTest.asset("mode-pack/records/"+id+"/binaryByte.stored",100000);
        int total=(expected.length+511)/512;
        boolean idleLate=behavior.equals("idleLateAck");long[] now={0};
        CachedModes modes=new CachedModes(CachedModesTest::asset,behavior.equals("deadline")?500:20000,()->now[0]);
        int minor=(slug.equals("sound-terrain") || slug.equals("shockwave"))?10:5;
        String token=modes.issue(modes.beginProbe(),IP,TittleStatus.parse(CachedModesTest.status(2,minor)),CachedModesTest.MAC);
        if(idleLate)now[0]=TimeUnit.MINUTES.toNanos(30);
        try(ServerSocket server=new ServerSocket(0,1,InetAddress.getLoopbackAddress())){
            server.setSoTimeout(3000);
            int[] connects={0},received={0},identityReads={0};
            CachedModes.Link link=new CachedModes.Link(){
                public void requireLan(){}
                public String identity(CachedModes.Session session,TittleStatus.Reply status,long end,CachedModes.Guard current)throws IOException{
                    current.check();check(idleLate && ++identityReads[0]==1,"unexpected identity lookup");return CachedModesTest.MAC;
                }
                public CachedModes.Session open(long end)throws IOException{
                    check(++connects[0]==1,"reconnect");
                    Socket s=new Socket(server.getInetAddress(),server.getLocalPort());s.setTcpNoDelay(true);return new ModeSocket(s);
                }
            };
            FutureTask<Void> peer=new FutureTask<>(()->{
                try(Socket socket=server.accept()){
                    socket.setSoTimeout(4000);socket.setTcpNoDelay(true);
                    DataInputStream in=new DataInputStream(socket.getInputStream());OutputStream out=socket.getOutputStream();
                    check(Arrays.equals(read(in,5),new byte[]{0x60,1,0,13,10}),"status request");
                    byte[] status=CachedModesTest.status(2,minor);out.write(status,0,7);out.write(status,7,status.length-7);
                    check(Arrays.equals(read(in,cmd.length),cmd),"selected preset command");
                    if(idleLate){
                        Thread.sleep(3100); // Within the Clock selection window, outside Music's.
                        try{out.write(new byte[]{0,0,(byte)op,0,13,10});}
                        catch(SocketException alreadyClosed){if(error==null)throw alreadyClosed;}
                    }
                    else if(behavior.equals("hit"))out.write(new byte[]{0,0,(byte)op,0,13,10});
                    else if(behavior.equals("otherMode"))out.write(new byte[]{0,0,(byte)(op==0x34?0x41:0x34),1,1,13,10});
                    else if(behavior.equals("shortMiss"))out.write(new byte[]{0,1,1,13,10});
                    else{
                        out.write(new byte[]{0,0,(byte)(behavior.equals("shared")?0x20:op),1,1,13,10});
                        for(int index=0;index<total;index++){
                            int first;try{first=in.read();}catch(SocketException closed){if(behavior.equals("deadline"))return null;throw closed;}
                            if(first<0){check(behavior.equals("deadline") || behavior.equals("resumeMiss"),"early close");break;}
                            check(first==0x24,"not a data packet");byte[] h=read(in,6);
                            int len=u16(h,4);check(u16(h,0)==total && u16(h,2)==index && len==Math.min(512,expected.length-index*512),"data header");
                            byte[] body=read(in,len);int sum=0;
                            for(int k=0;k<len;k++){check(body[k]==expected[index*512+k],"wrong preset bytes");sum+=body[k]&255;}
                            check(in.readUnsignedByte()==(sum&255) && in.readUnsignedShort()==0x0d0a,"checksum/terminator");received[0]++;
                            byte[] ack={(byte)(index>>>8),(byte)index,0x24,0,13,10};
                            if(behavior.equals("deadline")){Thread.sleep(140);try{out.write(ack);}catch(SocketException ended){break;}continue;}
                            if(index==1){
                                if(behavior.equals("changed"))modes.beginProbe();
                                if(behavior.equals("wrongIndex"))ack[1]--;
                                if(behavior.equals("wrongOp"))ack[2]++;
                                if(behavior.equals("rejected"))ack[3]++;
                                if(behavior.equals("badEnd"))ack[5]=0;
                                if(behavior.equals("overlong"))ack=Arrays.copyOf(ack,7);
                                if(behavior.equals("partial")){out.write(ack,0,2);socket.shutdownOutput();break;}
                                if(behavior.equals("silentMiddle"))break;
                            }
                            if(index==total-1 && behavior.equals("silentFinal"))break;
                            if(index==total-1 && behavior.equals("partialFinal")){out.write(ack,0,2);break;}
                            if(index==total-1 && behavior.equals("eofFinal")){socket.shutdownOutput();break;}
                            if(behavior.equals("fragment")){out.write(ack,0,2);out.write(ack,2,ack.length-2);}else out.write(ack);
                            if(index==1 && error!=null && !(behavior.endsWith("Final")))break;
                        }
                    }
                    try{check(in.read()==-1,"extra packet after verdict");}catch(SocketException closed){if(!behavior.equals("deadline") && !(idleLate && error!=null))throw closed;}
                }return null;
            });Thread worker=new Thread(peer,"mode-loopback-peer");worker.setDaemon(true);worker.start();
            long started=System.nanoTime();
            try{
                CachedModes.Result result=modes.start(IP,token,slug,cmd,link,behavior.equals("resumeMiss"),null,idleLate,new CachedModes.Intent(1));
                check(error==null,"expected "+error);
                boolean hit=behavior.equals("hit") || idleLate;check(result.modeAckVerified==hit && result.uploadAckVerified!=hit,"wrong evidence");
                check(result.uploadPackets==(hit?0:total) && result.uploadBytes==(hit?0:expected.length),"wrong receipt");
            }catch(CachedModes.Failure e){check(e.code.equals(error),behavior+": "+e.code+" != "+error);}
            if(behavior.equals("deadline"))check(System.nanoTime()-started<TimeUnit.SECONDS.toNanos(2),"no total deadline");
            check(identityReads[0]==(idleLate?1:0),"unexpected renewal count");
            peer.get(5,TimeUnit.SECONDS);check(connects[0]==1,"session count");
            if(behavior.equals("deadline"))check(received[0]>0 && received[0]<total,"deadline did not cut off transfer");
            else if(error==null || behavior.endsWith("Final"))check(received[0]==(behavior.equals("hit") || idleLate?0:total),"payload count");
            else check(received[0]==((error.equals("mode_ack_unverified") || error.equals("data_required"))?0:2),"extra or missing packet");
        }
    }
    public static void main(String[] args)throws Exception{
        scenario("digital","idleLateAck",null);scenario("sound-terrain","idleLateAck","mode_ack_unverified");
        for(String slug:CachedModes.slugs())scenario(slug,"exact",null);
        for(String slug:new String[]{"digital","box"}){
            scenario(slug,"resumeMiss","data_required");
            for(String ok:new String[]{"shared","hit","fragment"})scenario(slug,ok,null);
            for(String bad:new String[]{"otherMode","shortMiss"})scenario(slug,bad,"mode_ack_unverified");
        }
        for(String bad:new String[]{"wrongIndex","wrongOp","rejected","badEnd","overlong","partial","silentMiddle","partialFinal","eofFinal"})scenario("box",bad,"upload_ack_unverified");
        scenario("digital","silentFinal","clock_final_ack_missing");scenario("box","silentFinal","music_final_ack_missing");
        scenario("digital","changed","selection_changed");scenario("digital","deadline","upload_ack_unverified");
        CachedModes corrupt=new CachedModes((name,max)->new byte[max]);String token=CachedModesTest.issue(corrupt);
        try{corrupt.start(IP,token,"box",command("box"),null);throw new AssertionError("accepted corrupt preset");}
        catch(CachedModes.Failure e){check(e.code.equals("asset_unverified"),"wrong pin gate");}
        try{corrupt.start(IP,token,"box",command("glow"),null);throw new AssertionError("accepted mismatched asset");}
        catch(CachedModes.Failure e){check(e.code.equals("invalid_request"),"wrong selected record gate");}
        System.out.println("PASS: 21 pinned record transfers, single-socket hits/misses, strict indexed ACKs, final silence, selection change and total deadline");
    }
}
