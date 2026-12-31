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
    // Read only the catalog fields needed by the real sender, without staging a gallery.
    static org.json.JSONArray rows(Path dir)throws Exception{
        return new org.json.JSONObject(new String(Files.readAllBytes(dir.resolve("manifest.json")),"UTF-8")).getJSONArray("animations");
    }
    static CachedModes.Assets magneticSandAssets()throws Exception{return originalAssets("magnetic-sand");}
    static CachedModes.Assets originalAssets(String slug)throws Exception{
        org.json.JSONArray factory=rows(originals.resolveSibling("factory-pack")),titles=rows(originals);
        for(int i=0;i<factory.length();i++)factory.put(i,new org.json.JSONObject().put("animationId",factory.getJSONObject(i).getInt("id")));
        for(int i=0;i<titles.length();i++){
            org.json.JSONObject row=titles.getJSONObject(i);String key=row.getString("slug");
            titles.put(i,new org.json.JSONObject().put("key",key).put("sha256",row.getString("sha256")).put("scene",true).put("binary","originals/"+key+".bin"));
        }
        byte[] catalog=("window.LUMATESS_CATALOG="+new org.json.JSONObject().put("factory",factory).put("originals",titles)+";\n").getBytes("US-ASCII");
        return (k,n)->k.equals("gallery/catalog.js")?catalog:Files.readAllBytes(originals.resolve(slug+"/animation.bin"));
    }
    static void passiveStatus()throws Exception{
        CachedModes.Assets assets=magneticSandAssets();
        java.net.Inet4Address target=TittleStatus.privateIP(IP);
        for(String fault:new String[]{"none","cancel","queued"}){
            class Status extends Socket {
                long received,write,deadline;int lookups,opens;
                public java.net.InetAddress getInetAddress(){return target;}
                public void setSoTimeout(int ms){assert ms>0;}
                // A mismatching status stops the transaction before selection.
                final byte[] status=STATUS.clone();
                final ByteArrayInputStream reply=new ByteArrayInputStream(status){
                    public int available(){return write!=0?super.available():fault.equals("queued") && paced()?1:0;}
                };
                public InputStream getInputStream(){return reply;}
                public OutputStream getOutputStream(){return new OutputStream(){
                    public void write(int b){throw new AssertionError();}
                    public void write(byte[] b){write=System.nanoTime();assert Arrays.equals(b,TittlePackets.status());status[6]='X';}
                };}
                boolean paced(){return received!=0 && System.nanoTime()-received>=250_000_000L;}
                String proof(long end)throws IOException{
                    lookups++;
                    assert lookups<=2 && opens==lookups-1:"identity must refresh once after connect";
                    if(lookups==2)assert end<=deadline:"status lookup extended socket deadline";
                    return OriginalIdentity.resolve(target,"wlan0","Cube",35,end,(proc,limit)->null,limit->new Socket(){
                        public java.net.InetAddress getInetAddress(){return target;}
                        public int getPort(){return 9999;}
                        public void setSoTimeout(int ms){assert ms>0;}
                        public InputStream getInputStream(){return new ByteArrayInputStream(new byte[]{0x70,4,'C','u','b','e',0,2,0x11,0x22,0x33,0x44,0x55,(byte)192,(byte)168,4,20,13,10}){
                            public int read(byte[] b,int off,int len){int n=super.read(b,off,len);if(n<0)received=System.nanoTime();return n;}
                        };}
                    });
                }
            }
            Status s=new Status();
            try{
                OriginalPlayer.play(assets,peer().slots,IP,MAC,MAC,TittleStatus.parse(STATUS),"magnetic-sand",193,false,
                    ()->{if(fault.equals("cancel") && s.lookups==2 && s.paced())throw new OriginalPlayer.Failure("selection_changed",409,"cancelled");},
                    s::proof,end->{s.opens++;assert s.opens==1;s.deadline=end;return s;},phase->{throw new AssertionError(phase);});
                throw new AssertionError("Unexpected selection");
            }catch(OriginalPlayer.Failure e){
                assert s.lookups==2 && s.opens==1:fault;
                if(fault.equals("none")){
                    assert e.code.equals("cube_identity") && s.write!=0:e.code;
                    assert s.write-s.received>=250_000_000L:"early status after final passive reply: "+(s.write-s.received)+" ns";
                }else assert s.write==0 && e.code.equals(fault.equals("cancel")?"selection_changed":"device_io"):fault+" "+e.code;
            }
        }
        System.out.println("PASS: Original status after final passive identity, cancellation and queued data.");
    }
    static void interruptedWrite()throws Exception{
        Path store=Files.createTempDirectory(root,"interrupted");
        String slug="spiral-comet";
        Peer interrupted=new Peer(store){
            Socket open(long end){
                if(writes.size()!=3)return super.open(end);
                opened++;
                return new Socket(){
                    public InputStream getInputStream(){return new ByteArrayInputStream(new byte[0]);}
                    public OutputStream getOutputStream(){return new OutputStream(){
                        public void write(int b){throw new AssertionError();}
                        public void write(byte[] packet)throws IOException{
                            assert packet[0]==0x24 && packet[4]==1;
                            writes.add(Arrays.copyOf(packet,20));throw new IOException("Interrupted packet");
                        }
                    };}
                };
            }
        };
        denied(interrupted,slug,false,4);
        assert interrupted.opened==4 && interrupted.writes.get(3).length==20;
        Peer next=new Peer(store);denied(next,slug,true,0);
        assert next.run(slug,false).uploadPackets==6 && next.writes.size()==8;
        assert Arrays.equals(interrupted.writes.get(1),next.writes.get(1));
        assert next.writes.get(2)[4]==0 && Arrays.equals(interrupted.writes.get(2),next.writes.get(2));
        assert Arrays.equals(next.reconstructed.toByteArray(),Files.readAllBytes(originals.resolve(slug+"/animation.bin")));
        assert slug.equals(next.slots.confirmedSlug(IP,MAC,0x4c4f0002,16,OriginalCatalog::matchesPin));
    }
    static void staleTransfer()throws Exception{
        String slug="magnetic-sand";
        OriginalCatalog catalog=OriginalCatalog.load(magneticSandAssets(),slug);
        for(int after:new int[]{1,2,3}){
            Path store=Files.createTempDirectory(root,"stale");
            Peer peer=new Peer(store){
                byte[] respond(byte[] packet){
                    byte[] reply=super.respond(packet);
                    if(writes.size()==after){
                        // Replace the on-disk operation while status, selection or chunk 0 is in flight.
                        try{new OriginalSlots(store.toFile()).prepare(IP,MAC,slug,catalog.version,catalog.sha,catalog.factory).begin();}
                        catch(IOException e){throw new AssertionError(e);}
                    }
                    return reply;
                }
            };
            denied(peer,slug,false,after);
            assert peer.slots.confirmedSlug(IP,MAC,0x4c4f0001,1,OriginalCatalog::matchesPin)==null;
        }
    }
    static void overlappingPlays()throws Exception{
        Path store=Files.createTempDirectory(root,"overlap");
        String slug="magnetic-sand",other="neon-relay";
        assert new Peer(store).run(other,false).uploadPackets>0;
        java.util.concurrent.ExecutorService pool=java.util.concurrent.Executors.newSingleThreadExecutor();
        try{
            // Hold the first request both before the pending row exists and during chunk zero.
            for(int opcode:new int[]{0x60,0x24}){
                java.util.concurrent.CountDownLatch held=new java.util.concurrent.CountDownLatch(1);
                java.util.concurrent.CountDownLatch resume=new java.util.concurrent.CountDownLatch(1);
                Peer owner=new Peer(store){
                    byte[] respond(byte[] packet){
                        if(packet[0]==opcode){
                            held.countDown();
                            try{assert resume.await(5,java.util.concurrent.TimeUnit.SECONDS);}
                            catch(InterruptedException e){throw new AssertionError(e);}
                        }
                        return super.respond(packet);
                    }
                };
                java.util.concurrent.Future<OriginalPlayer.Result> playing=pool.submit(()->owner.run(slug,false));
                try{
                    assert held.await(5,java.util.concurrent.TimeUnit.SECONDS);
                    for(boolean only:new boolean[]{false,true}){
                        Peer second=new Peer(store.resolve("."));second.scenario="hit";
                        try{second.run(other,only);throw new AssertionError("Concurrent selection admitted");}
                        catch(OriginalPlayer.Failure busy){assert busy.code.equals("busy") && second.opened==0;}
                    }
                }finally{resume.countDown();}
                assert playing.get(5,java.util.concurrent.TimeUnit.SECONDS).uploadPackets==2;
            }
        }finally{pool.shutdownNow();}
        Peer next=new Peer(store);next.scenario="hit";assert next.run(other,true).uploadPackets==0;
    }
    public static void main(String[] args)throws Exception{
        root=Paths.get(args[0]);originals=Paths.get(args[1]);
        passiveStatus();
        if(args.length==3 && args[2].equals("--status-only"))return;
        // An expired guard must not rely on the asynchronous socket closer.
        for(byte command:new byte[]{0x20,0x24,0x25}){
            Peer delayed=peer();long end=System.nanoTime()+50000000L;
            try{new ModeSocket(delayed.open(end)).exchange(new byte[]{command,0},end,()->{
                while(System.nanoTime()<end)Thread.yield();
            });throw new AssertionError("late write");}catch(IOException expected){assert delayed.writes.isEmpty();}
        }
        overlappingPlays();
        staleTransfer();
        interruptedWrite();
        for(String slug:new String[]{"magnetic-sand","spiral-comet","prism-tide","neon-relay","snow-globe-at-midnight","pocket-loom","lighthouse-keeper","droplight"}){
            Peer p=peer();OriginalPlayer.Result r=p.run(slug,false);
            assert !r.cacheUnverified && r.outcome.equals("uploaded") && r.uploadPackets==p.writes.size()-2 && r.uploadBytes==p.reconstructed.size();
            if(slug.equals("spiral-comet"))assert r.uploadPackets==6 && r.uploadBytes==3040;
            assert p.opened==p.writes.size() && Arrays.equals(p.writes.get(0),new byte[]{0x60,1,0,13,10});
            for(int i=1;i<p.writes.size();i++)assert Arrays.equals(p.writes.get(i),Files.readAllBytes(root.resolve("wire/"+slug+"/"+(i-1)+".bin"))):slug+" packet "+i;
            assert Arrays.equals(p.reconstructed.toByteArray(),Files.readAllBytes(originals.resolve(slug+"/animation.bin")));
            p.writes.clear();p.scenario="hit";r=p.run(slug,true);assert r.outcome.equals("selected-cached")&&r.uploadPackets==0&&r.uploadBytes==0&&p.writes.size()==2;
            p.writes.clear();r=p.run(slug,false);assert r.outcome.equals("selected-cached")&&p.writes.size()==2;
            p.writes.clear();p.scenario="miss";denied(p,slug,true,2);
        }
        System.out.println("All eight native transfers match stock selection and packet bytes; owned replay and cache-only miss verified.");
        Path isolated=Files.createTempDirectory(root,"isolated");
        Peer first=new Peer(isolated);first.scenario="hit";
        OriginalPlayer.Result hit=first.run("spiral-comet",false);
        assert hit.cacheUnverified && hit.outcome.equals("selected-cached") && hit.uploadPackets==0 && hit.uploadBytes==0;
        assert first.writes.size()==2 && first.reconstructed.size()==0 && first.writes.get(1)[8]==16;
        Peer reopened=new Peer(isolated);reopened.scenario="hit";
        assert reopened.slots.confirmedSlug(IP,MAC,0x4c4f0002,16,OriginalCatalog::matchesPin)==null;
        denied(reopened,"spiral-comet",true,0);
        assert reopened.run("spiral-comet",false).outcome.equals("selected-cached") && reopened.writes.size()==2;
        assert new Peer(isolated).run("neon-relay",false).uploadPackets>0 : "unrelated title blocked";
        denied(new Peer(isolated),"spiral-comet",true,0);
        Peer fresh=new Peer(isolated);assert fresh.run("spiral-comet",false).uploadPackets==6;
        assert "spiral-comet".equals(fresh.slots.confirmedSlug(IP,MAC,0x4c4f0002,16,OriginalCatalog::matchesPin));
        System.out.println("Unknown cache selected without confirmation; subsequent explicit miss uploaded published bytes.");
        String slug="magnetic-sand";denied(peer(),slug,true,0);
        for(String failure:new String[]{"unknown","different-status","changed","cancel","partial","ambiguous","oversized","index","short-ack","wrong-op","bad-status","missing-final"}){
            Peer p=peer();p.scenario=failure;
            int n=failure.equals("unknown")?0:failure.equals("different-status")?1:failure.equals("missing-final")?4:
                Arrays.asList("index","short-ack","wrong-op","bad-status").contains(failure)?3:2;
            denied(p,slug,false,n);
            if(n>=2){
                byte[] selection=p.writes.get(1);
                p.scenario="miss";p.writes.clear();p.cancel=false;denied(p,slug,true,0);
                assert p.slots.confirmedSlug(IP,MAC,0x4c4f0001,1,OriginalCatalog::matchesPin)==null;
                if(failure.equals("missing-final")){
                    assert p.run("neon-relay",false).uploadPackets==2;
                    p.writes.clear();denied(p,slug,true,0);
                }
                assert p.run(slug,false).uploadPackets==2 && p.writes.size()==4;
                assert Arrays.equals(selection,p.writes.get(1));
                for(int i=0;i<2;i++)assert Arrays.equals(p.writes.get(i+2),Files.readAllBytes(root.resolve("wire/"+slug+"/"+(i+1)+".bin")));
                assert slug.equals(p.slots.confirmedSlug(IP,MAC,0x4c4f0001,1,OriginalCatalog::matchesPin));
            }
        }
        Peer p=peer();p.expected="02:11:22:33:44:66";denied(p,slug,false,0);
        p=peer();p.prior="";p.expected="";denied(p,slug,false,0);assert p.phases.isEmpty();
        p=peer();p.prior="";p.scenario="partial";denied(p,slug,false,2);assert !p.phases.isEmpty();
        p=peer();p.expected="";assert p.run(slug,false).uploadPackets==2;
        p=peer();p.scenario="timeout";denied(p,slug,false,2);
        p=peer();p.scenario="extra-ack";denied(p,slug,false,3);
        System.out.println("Negative replies, MAC/status mismatch, cancellation and explicit retry from chunk zero verified.");
    }
}
