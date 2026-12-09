package local.lumatess.preview;

import java.io.*;
import java.net.Socket;
import java.nio.file.*;
import java.util.*;

/** In-memory duplex peer. Uses the real write/fragmented-read path in ModeSocket;
 * no loopback, Wi-Fi, DNS or live peer. */
public class OriginalPlayerTest {
    static Path root, originals;
    static final String MAC="02:11:22:33:44:55", IP="192.168.4.20";
    static final byte[] STATUS={0x60,2,10,0,1,1,'C','u','b','e',0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,13,10};
    static class Peer {
        final OriginalSlots slots; final List<byte[]> writes=new ArrayList<>();final ByteArrayOutputStream reconstructed=new ByteArrayOutputStream();
        String scenario="miss",expected=MAC,prior=MAC; int opened; boolean cancel; final List<String> phases=new ArrayList<>();
        Peer(Path store){slots=new OriginalSlots(store.toFile());}
        byte[] respond(byte[] packet){
            writes.add(packet);if(packet[0]==0x60){byte[] b=STATUS.clone();if(scenario.equals("different-status"))b[6]='X';return b;}
            if(packet[0]==0x20){
                if(scenario.equals("cancel"))cancel=true;
                if(scenario.equals("partial"))return new byte[]{0,0,0x20,1};
                if(scenario.equals("ambiguous"))return new byte[]{0,0,0x20,2,13,10};
                if(scenario.equals("oversized"))return new byte[]{0,0,0x20,1,1,13,10,1};
                return scenario.equals("hit")?new byte[]{0,0,0x20,0,13,10}:new byte[]{0,0,0x20,1,1,13,10};
            }
            assert packet[0]==0x24;
            reconstructed.write(packet,7,packet.length-10);
            byte[] ack={packet[3],packet[4],0x24,0,13,10};
            if(scenario.equals("index"))ack[1]++;
            if(scenario.equals("wrong-op"))ack[2]=0x25;
            if(scenario.equals("bad-status"))ack[3]=1;
            if(scenario.equals("short-ack"))return Arrays.copyOf(ack,4);
            if(scenario.equals("extra-ack"))return Arrays.copyOf(ack,7);
            if(scenario.equals("missing-final") && packet[4]+1==packet[2])return new byte[0];
            return ack;
        }
        Socket open(long end){
            assert end>System.nanoTime();opened++;
            return new Socket(){
                byte[] reply={};int at;boolean written;
                public void setSoTimeout(int ms){assert ms>0 && ms<=15000;}
                public OutputStream getOutputStream(){return new ByteArrayOutputStream(){public void flush(){assert !written;written=true;reply=respond(toByteArray());}};}
                public InputStream getInputStream(){return new InputStream(){public int available(){return reply.length-at;}
                    public int read(){return at<reply.length?reply[at++]&255:-1;}
                    public int read(byte[] b,int off,int len)throws IOException{if(scenario.equals("timeout") && writes.size()==2)throw new java.net.SocketTimeoutException();if(at==reply.length)return -1;int n=Math.min(Math.min(len,2),reply.length-at);System.arraycopy(reply,at,b,off,n);at+=n;return n;}};}
            };
        }
        OriginalPlayer.Result run(String slug,boolean only)throws Exception{
            return OriginalPlayer.play((k,n)->Files.readAllBytes(root.resolve(k)),slots,IP,prior,expected,TittleStatus.parse(STATUS),slug,193,only,
                ()->{if(cancel)throw new IOException("Selection cancelled.");}, end->{
                    if(scenario.equals("unknown"))return "";
                    if(scenario.equals("changed") && writes.size()>=2)return "02:11:22:33:44:66";
                    return MAC;}, this::open, phases::add);
        }
    }
    static void denied(Peer p,String slug,boolean only,int writes)throws Exception{
        try{p.run(slug,only);throw new AssertionError("Accepted "+p.scenario);}catch(IOException expected){assert p.writes.size()==writes:p.scenario+" "+p.writes.size();}
    }
    static Peer peer()throws Exception{return new Peer(Files.createTempDirectory(root,"ledger"));}
    public static void main(String[] args)throws Exception{
        root=Paths.get(args[0]);originals=Paths.get(args[1]);
        for(String slug:new String[]{"magnetic-sand","spiral-comet","prism-tide","neon-relay","snow-globe-at-midnight","pocket-loom","lighthouse-keeper"}){
            Peer p=peer();OriginalPlayer.Result r=p.run(slug,false);
            assert r.outcome.equals("uploaded") && r.uploadPackets==p.writes.size()-2 && r.uploadBytes==p.reconstructed.size();
            assert p.opened==p.writes.size() && Arrays.equals(p.writes.get(0),new byte[]{0x60,1,0,13,10});
            for(int i=1;i<p.writes.size();i++)assert Arrays.equals(p.writes.get(i),Files.readAllBytes(root.resolve("wire/"+slug+"/"+(i-1)+".bin"))):slug+" packet "+i;
            assert Arrays.equals(p.reconstructed.toByteArray(),Files.readAllBytes(originals.resolve(slug+"/animation.bin")));
            p.writes.clear();p.scenario="hit";r=p.run(slug,true);assert r.outcome.equals("selected-cached")&&r.uploadPackets==0&&r.uploadBytes==0&&p.writes.size()==2;
            p.writes.clear();r=p.run(slug,false);assert r.outcome.equals("selected-cached")&&p.writes.size()==2;
            p.writes.clear();p.scenario="miss";denied(p,slug,true,2);
        }
        System.out.println("All seven native transfers match stock selection and packet bytes; owned replay and cache-only miss verified.");
        String slug="magnetic-sand";denied(peer(),slug,true,0);
        for(String failure:new String[]{"unknown","different-status","changed","cancel","hit","partial","ambiguous","oversized","index","short-ack","wrong-op","bad-status","missing-final"}){
            Peer p=peer();p.scenario=failure;
            int n=failure.equals("unknown")?0:failure.equals("different-status")?1:failure.equals("missing-final")?4:
                Arrays.asList("index","short-ack","wrong-op","bad-status").contains(failure)?3:2;
            denied(p,slug,false,n);
            if(n>=2){p.scenario="miss";p.writes.clear();p.cancel=false;denied(p,slug,false,0);} // pending survives
        }
        Peer p=peer();p.expected="02:11:22:33:44:66";denied(p,slug,false,0);
        p=peer();p.prior="";p.expected="";denied(p,slug,false,0);assert p.phases.isEmpty();
        p=peer();p.prior="";p.scenario="partial";denied(p,slug,false,2);assert !p.phases.isEmpty();
        p=peer();p.expected="";assert p.run(slug,false).uploadPackets==2;
        p=peer();p.scenario="timeout";denied(p,slug,false,2);
        p=peer();p.scenario="extra-ack";denied(p,slug,false,3);
        System.out.println("Negative replies, MAC/status mismatch, cancellation and pending-receipt stops verified.");
    }
}
