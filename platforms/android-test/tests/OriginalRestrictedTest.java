package local.lumatess.preview;

import java.io.*;
import java.net.*;
import java.nio.file.*;
import java.util.Arrays;
import static local.lumatess.preview.OriginalPlayerTest.*;

/** One in-memory peer. No announcement, listener, network access or new command on failure. */
public final class OriginalRestrictedTest {
    static final Inet4Address TARGET;
    static {try{TARGET=TittleStatus.privateIP(IP);}catch(IOException e){throw new AssertionError(e);}}
    static final String ARP=IP+" 0x1 0x2 "+MAC+" * wlan0\n";
    static final class Session extends Socket {
        final Peer peer; final int minor; final String fault;
        byte[] reply={};int at,opens,queries,selections,chunks,statuses;long answered;
        boolean closed;String brightnessKey,resumeTicket;int reads;
        Session(Peer peer,int minor,String fault){this.peer=peer;this.minor=minor;this.fault=fault;}
        public InetAddress getInetAddress(){return TARGET;}
        public int getPort(){return fault.equals("port")?9998:9999;}
        public void setSoTimeout(int ms){assert ms>0 && ms<=15000;}
        public void close(){closed=true;}
        public boolean isClosed(){return closed;}
        public InputStream getInputStream(){return new InputStream(){
            public int available(){return reply.length-at;}
            public int read(){throw new AssertionError();}
            public int read(byte[] b,int off,int len)throws IOException{
                if(at==reply.length)throw new SocketTimeoutException();
                int n=Math.min(3,Math.min(len,reply.length-at));System.arraycopy(reply,at,b,off,n);at+=n;
                if(at==reply.length && reply[0]==0x70 && reply[1]==3)answered=System.nanoTime();return n;
            }
        };}
        public OutputStream getOutputStream(){return new ByteArrayOutputStream(){
            public void flush(){
                assert !closed && at==reply.length;at=0;byte[] packet=toByteArray();
                if(packet[0]==0x60){
                    statuses++;assert statuses==1 && queries==0 && Arrays.equals(packet,TittlePackets.status());
                    reply=STATUS.clone();reply[2]=(byte)minor;
                    if(fault.equals("firmware"))reply[2]=9;
                    return;
                }
                if(packet[0]==0x70 && packet[1]==5){
                    assert queries==1 && ++reads==1 && selections==0;
                    reply=new byte[]{0x70,5,0x20,0,1,-1,0x4c,0x4f,0,11,1,12,0,-1,-1,-1,-1,-1,13,10};
                    if(resumeTicket!=null){
                        reply=new byte[]{0x70,5,0x10,0,0,0,0,-1,-1,-1,-1,-1,13,10};
                        if(fault.equals("not-off"))reply[4]=1;
                    }
                    if(fault.equals("other-id"))reply[9]++;
                    if(fault.equals("other-version"))reply[10]++;
                    if(fault.equals("bad-mode"))reply[2]=0x40;
                    if(fault.equals("bad-tail"))reply[16]=0;
                    return;
                }
                if(packet[0]==0x70){
                    queries++;assert statuses==1 && queries==1 && Arrays.equals(packet,new byte[]{0x70,3,13,10});
                    reply=new byte[]{0x70,3,'C','u','b','e',0,2,17,34,51,68,85,(byte)192,(byte)168,4,20,13,10};
                    switch(fault){
                    case "silent":reply=new byte[0];break;
                    case "wrong-name":reply[2]='X';break;
                    case "wrong-ip":reply[16]++;break;
                    case "wrong-mac":reply[12]++;break;
                    case "announcement":reply[1]=4;break;
                    case "extended":reply=Arrays.copyOf(reply,reply.length+1);break;
                    }
                    return;
                }
                assert answered!=0 && System.nanoTime()-answered>=250000000L;
                if(packet[0]==0x20){selections++;assert selections==1;}
                else {assert packet[0]==0x24 && selections==1;chunks++;}
                reply=peer.respond(packet);
            }
        };}
        OriginalPlayer.Result play(String slug,String prior,String expected,boolean only)throws Exception{
            byte[] status=STATUS.clone();status[2]=(byte)minor;
            TittleStatus.Reply selected=TittleStatus.parse(status);
            CachedModes.Guard guard=()->{
                if(fault.equals("cancel") && answered!=0)throw new OriginalPlayer.Failure("selection_changed",409,"cancelled");
            };
            OriginalPlayer.Connector open=end->{opens++;assert opens==1 && System.nanoTime()<end;return this;};
            OriginalIdentity.Tables tables=(proc,end)->{
                if(proc && fault.equals("late-conflict") && answered!=0)return ARP.replace("44:55","44:56");
                if(proc && fault.equals("queued") && answered!=0 && at==reply.length)reply=Arrays.copyOf(reply,at+1);
                if(proc && fault.equals("duplicate"))return ARP+ARP;
                if(proc && (fault.equals("conflict") || fault.equals("changed") && selections>0))return ARP.replace("44:55","44:56");
                return null;
            };
            return OriginalPlayer.play((k,n)->Files.readAllBytes(root.resolve(k)),peer.slots,IP,prior,expected,selected,slug,193,only,brightnessKey,resumeTicket,
                guard,OriginalIdentity.playback(TARGET,"wlan0",selected,37,tables,open),open,peer.phases::add);
        }
    }
    // A normal Android startup can verify the peer via device-info with no ARP or saved MAC.
    static void probeOnly(String slug,int minor)throws Exception{
        Peer p=peer();Session probe=new Session(p,minor,"");ModeSocket session=new ModeSocket(probe);
        long end=System.nanoTime()+3500000000L;
        TittleStatus.Reply status=TittleStatus.parse(session.exchange(TittlePackets.status(),end,()->{}));
        String observed=OriginalIdentity.mode(TARGET,"wlan0",status,37,end,(proc,limit)->null,
            session,()->{},limit->{throw new AssertionError("unexpected second connection");});
        probe.close();assert observed.equals(MAC) && probe.queries==1 && probe.selections==0;
        String pin=OriginalIdentity.selectionMac(status,"",observed);
        assert OriginalIdentity.selectionMac(status,"","").isEmpty();
        assert OriginalIdentity.selectionMac(status,MAC,"").equals(MAC);
        String other="02:11:22:33:44:56";
        try{OriginalIdentity.selectionMac(status,other,observed);throw new AssertionError("conflicting inventory");}
        catch(OriginalPlayer.Failure e){assert e.originalReason==OriginalPlayer.IdentityReason.IDENTITY_MISMATCH;}
        for(String fault:new String[]{"wrong-mac","silent","saved-conflict","cache-only"}){
            Session blocked=new Session(p,minor,fault);
            try{blocked.play(slug,pin,fault.equals("saved-conflict")?other:"",fault.equals("cache-only"));throw new AssertionError(fault);}
            catch(OriginalPlayer.Failure e){
                assert blocked.selections==0 && blocked.chunks==0;
                assert blocked.queries==(fault.equals("silent") || fault.equals("wrong-mac")?1:0);
                if(fault.equals("cache-only"))assert e.code.equals("unverified_cache");
                else assert e.originalReason==(fault.equals("silent")?OriginalPlayer.IdentityReason.IDENTITY_UNAVAILABLE:OriginalPlayer.IdentityReason.IDENTITY_MISMATCH);
            }
        }
        Session play=new Session(p,minor,"");OriginalPlayer.Result result=play.play(slug,pin,"",false);
        assert play.closed && play.queries==1 && play.selections==1 && play.chunks==result.uploadPackets && play.chunks>0;
        assert Arrays.equals(p.reconstructed.toByteArray(),Files.readAllBytes(originals.resolve(slug+"/animation.bin")));
        p.scenario="hit";Session hit=new Session(p,minor,"");
        assert !hit.play(slug,pin,"",false).cacheUnverified && hit.queries==1 && hit.selections==1 && hit.chunks==0;
        System.out.println("PASS native probe comparison and fresh playback identity: "+slug+" 2."+minor);
    }
    public static void main(String[] args)throws Exception{
        root=Paths.get(args[0]);originals=Paths.get(args[1]);
        Peer drop=peer();drop.scenario="hit";
        OriginalPlayer.Result start=new Session(drop,10,"").play("droplight",MAC,MAC,false);
        assert start.cacheUnverified && start.brightnessKey!=null;
        for(String fault:new String[]{"other-id","other-version","bad-mode","bad-tail","hit","miss"}){
            Session s=new Session(drop,10,fault);s.brightnessKey=start.brightnessKey;
            if(fault.equals("miss"))drop.scenario="miss";
            try{
                OriginalPlayer.Result result=s.play("droplight",MAC,MAC,true);
                assert fault.equals("hit") && result.cacheUnverified && result.activeVerified && result.uploadPackets==0;
            }catch(OriginalPlayer.Failure e){
                assert !fault.equals("hit") && e.code.equals(fault.equals("miss")?"data_required":"animation_unverified"):e.code;
            }
            assert s.closed && s.opens==1 && s.reads==1 && s.chunks==0;
            assert s.selections==((fault.equals("hit") || fault.equals("miss"))?1:0);
        }
        try{new Session(drop,10,"").play("droplight",MAC,MAC,true);throw new AssertionError("promoted");}
        catch(OriginalPlayer.Failure e){assert e.code.equals("unverified_cache");}
        for(String fault:new String[]{"not-off","hit","miss"}){
            drop.scenario="hit";
            Session arm=new Session(drop,10,"");arm.brightnessKey=start.brightnessKey;
            String ticket=arm.play("droplight",MAC,MAC,true).resumeTicket;
            assert ticket!=null && !ticket.equals(arm.brightnessKey);
            Session on=new Session(drop,10,fault);on.resumeTicket=ticket;
            if(fault.equals("miss"))drop.scenario="miss";
            try{OriginalPlayer.Result restored=on.play("droplight",MAC,MAC,true);
                assert fault.equals("hit") && restored.darkVerified && restored.cacheUnverified && !restored.activeVerified;
                assert restored.resumeTicket!=null && !ticket.equals(restored.resumeTicket);
            }catch(OriginalPlayer.Failure e){assert !fault.equals("hit") && e.code.equals(fault.equals("miss")?"data_required":"animation_unverified"):e.code;}
            assert on.closed && on.opens==1 && on.reads==1 && on.chunks==0 && on.selections==(fault.equals("not-off")?0:1);
            Session stale=new Session(drop,10,"");stale.resumeTicket=ticket;
            try{stale.play("droplight",MAC,MAC,true);throw new AssertionError("reused");}
            catch(OriginalPlayer.Failure e){assert e.code.equals("unverified_cache") && stale.opens==0;}
        }
        probeOnly("pocket-loom",10);probeOnly("lighthouse-keeper",10);probeOnly("droplight",5);
        byte[] unsupported=STATUS.clone();unsupported[2]=9;
        assert OriginalIdentity.selectionMac(TittleStatus.parse(unsupported),"",MAC).isEmpty();
        for(String slug:new String[]{"spiral-comet","droplight","magnetic-sand"}){
            Peer p=peer();Session s=new Session(p,10,"");
            OriginalPlayer.Result result=s.play(slug,"",MAC,false);
            assert s.closed && s.queries==1 && s.selections==1 && s.chunks==result.uploadPackets && s.chunks>0;
            assert Arrays.equals(p.reconstructed.toByteArray(),Files.readAllBytes(originals.resolve(slug+"/animation.bin")));
            p.scenario="hit";Session cached=new Session(p,10,"");
            OriginalPlayer.Result hit=cached.play(slug,MAC,MAC,true);
            assert !hit.cacheUnverified && hit.uploadPackets==0 && cached.closed && cached.selections==1 && cached.chunks==0;
            System.out.println("PASS restricted "+slug+": byte-matched transfer and owned cache hit");
        }
        Session older=new Session(peer(),5,"");OriginalPlayer.Result legacy=older.play("droplight",MAC,"",false);
        assert legacy.uploadPackets>0 && older.closed;
        Peer damaged=peer();damaged.scenario="index";
        Session partial=new Session(damaged,10,"");
        try{partial.play("magnetic-sand",MAC,"",false);throw new AssertionError("wrong ACK");}
        catch(OriginalPlayer.Failure e){assert e.code.equals("invalid_reply") && partial.chunks==1 && partial.closed;}
        Session blocked=new Session(damaged,10,"");
        try{blocked.play("magnetic-sand",MAC,"",true);throw new AssertionError("cache-only accepted pending");}
        catch(OriginalPlayer.Failure e){assert e.code.equals("unverified_cache") && blocked.opens==0;}
        damaged.scenario="hit";
        Session hit=new Session(damaged,10,"");
        OriginalPlayer.Result unknown=hit.play("magnetic-sand",MAC,"",false);
        assert hit.closed && hit.queries==1 && hit.selections==1 && hit.chunks==0;
        assert unknown.cacheUnverified && unknown.outcome.equals("selected-cached") && unknown.uploadBytes==0 && unknown.uploadPackets==0;
        assert damaged.slots.confirmedSlug(IP,MAC,0x4c4f0001,1,OriginalCatalog::matchesPin)==null;
        Session changed=new Session(damaged,10,"changed");
        try{changed.play("magnetic-sand",MAC,"",false);throw new AssertionError("late MAC conflict ignored");}
        catch(OriginalPlayer.Failure e){assert e.originalReason==OriginalPlayer.IdentityReason.IDENTITY_MISMATCH && changed.chunks==0 && changed.closed;}
        damaged.scenario="miss";damaged.writes.clear();damaged.reconstructed.reset();
        Session retry=new Session(damaged,10,"");
        assert retry.play("magnetic-sand",MAC,"",false).uploadPackets==2;
        assert retry.closed && retry.queries==1 && retry.selections==1 && retry.chunks==2;
        assert damaged.writes.get(1)[4]==0 && damaged.writes.get(2)[4]==1;
        assert Arrays.equals(damaged.reconstructed.toByteArray(),Files.readAllBytes(originals.resolve("magnetic-sand/animation.bin")));
        assert "magnetic-sand".equals(damaged.slots.confirmedSlug(IP,MAC,0x4c4f0001,1,OriginalCatalog::matchesPin));
        Peer moved=peer();
        OriginalCatalog catalog=OriginalCatalog.load((k,n)->Files.readAllBytes(root.resolve(k)),"droplight");
        OriginalSlots.Plan old=moved.slots.prepare(IP,"02:11:22:33:44:56","droplight",1,catalog.sha,catalog.factory);
        old.begin();old.complete();
        Session mismatch=new Session(moved,10,"");
        try{mismatch.play("droplight",MAC,"",false);throw new AssertionError("other device receipt");}
        catch(OriginalPlayer.Failure e){assert e.originalReason==OriginalPlayer.IdentityReason.IDENTITY_MISMATCH && mismatch.opens==0;}
        for(String fault:new String[]{"missing","pin-conflict","conflict","duplicate","firmware","port","silent","wrong-name","wrong-ip","wrong-mac","announcement","extended","cancel","changed","cache-only","queued","late-conflict"}){
            Session s=new Session(peer(),10,fault);
            try{s.play("droplight",fault.equals("pin-conflict")?"02:11:22:33:44:56":"",fault.equals("missing")?"":MAC,fault.equals("cache-only"));
                throw new AssertionError(fault);
            }catch(OriginalPlayer.Failure failure){
                assert s.closed || s.opens==0;
                assert s.chunks==0 && s.selections==(fault.equals("changed")?1:0):fault;
                if(Arrays.asList("missing","pin-conflict","conflict","duplicate","cache-only").contains(fault))assert s.opens==0:fault;
                if(fault.equals("port") || fault.equals("firmware"))assert s.queries==0;
                if(fault.equals("queued")){assert failure.code.equals("device_io");continue;}
                String code=fault.equals("cancel")?"selection_changed":fault.equals("cache-only")?"unverified_cache":"cube_identity";
                assert failure.status==409 && failure.code.equals(code):fault+" "+failure.code;
                if(!code.equals("cube_identity")){assert failure.originalReason==null;continue;}
                String reason=fault.equals("missing")?"MISSING_PIN":
                    Arrays.asList("silent","announcement","extended","duplicate").contains(fault)?"IDENTITY_UNAVAILABLE":"IDENTITY_MISMATCH";
                assert failure.originalReason!=null && reason.equals(failure.originalReason.name()):fault+" "+failure.originalReason;
            }
        }
        System.out.println("PASS restricted identity, conflicting evidence, cancellation, cache-only and post-selection refusal");
    }
}
