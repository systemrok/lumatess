package local.lumatess.preview;

import java.io.IOException;
import java.time.DateTimeException;
import java.time.LocalDateTime;
import java.util.*;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/** Native preset selector. Only a compiled-in preset can authorize a cache fill. */
final class CachedModes {
    interface Assets {byte[] read(String name,int max)throws IOException;}
    private static final class Record {
        final int op,id,version,size; final String sha,requiredFirmware;
        Record(int op,int id,int version,int size,String sha){this(op,id,version,size,sha,null);}
        Record(int op,int id,int version,int size,String sha,String firmware){this.op=op;this.id=id;this.version=version;this.size=size;this.sha=sha;this.requiredFirmware=firmware;}
        byte[] snapshot(Assets assets)throws IOException{
            try {
                byte[] data=assets.read("mode-pack/records/"+id+"/binaryByte.stored",size);
                if(data.length==size){
                    byte[] digest=java.security.MessageDigest.getInstance("SHA-256").digest(data);
                    StringBuilder actual=new StringBuilder();for(byte b:digest)actual.append(String.format(Locale.ROOT,"%02x",b&255));
                    if(sha.contentEquals(actual))return data;
                }
            }catch(java.security.NoSuchAlgorithmException impossible){throw new AssertionError(impossible);}
            catch(IOException unavailable){/* Refuse before opening the socket. */}
            throw new Failure("asset_unverified","Bundled preset failed verification. Nothing sent.");
        }
    }
    private static final Map<String,Record> records=new LinkedHashMap<>();
    static {
        records.put("lifting",new Record(0x34,5390,6,10164,"37c8caf8ae544ca20cbac3ae21848fb542d690916ea5fb55b0c5555ea2b2493d"));
        records.put("motion",new Record(0x34,4864,4,2668,"4703da357782a63af33b9c9ef1fe446e877cb3a801c3c4829f71073b0bd1a4f5"));
        records.put("sand-min",new Record(0x34,3791,4,16080,"8d98f57188ef83e6f50ea8e5f018cb2bfecac9a12b8045bd8f4710bb0b762f90"));
        records.put("sand",new Record(0x34,3790,4,16084,"30c881b521faa192e514cfabea06ddbe8ea93fc1ffb41daa084af3b12ce6e6cd"));
        records.put("analog",new Record(0x34,3788,5,66300,"7ba566470006ad50312197e6610be12992734cb84e8813ef3a6f54adfefa63b1"));
        records.put("digital",new Record(0x34,3789,4,66540,"4f1b49282f9cc5bf5fdcd240c73a83de6e01107891bc5cd64bef1901d7f20f19"));
        records.put("rotation",new Record(0x34,1555,8,17156,"5d5183fb748001f5cb5419ec7da3e2b02dae53e277ce0806daa776e5c82700aa"));
        records.put("glow",new Record(0x41,5684,6,2308,"8f201ce9bd812392427738b29fee56190c119196b7dc3ce8842be43c75534953"));
        records.put("illusion",new Record(0x41,5606,6,4364,"79ddcab594dec76a37a14791afd9fbb4effe8aff8dea1057e91eb8ab7cb7700f"));
        records.put("block",new Record(0x41,5551,7,7612,"96b75e50518952fb259175ba552953944193a83f05f62d48345fd3e00b0f7f3b"));
        records.put("ripple",new Record(0x41,5455,6,2300,"22180bc9541b837f86ea085f9c3238af618aa01c5a6fb50ac43f922331758080"));
        records.put("soundtrack",new Record(0x41,3554,4,1848,"55a5a76a910d04c21d51c71e230e3bea43af2157472b190cb7c3e26eee473660"));
        records.put("sparks",new Record(0x41,2251,5,3752,"3a898cc7b005c3d7b9d79ba8b4843d76def1b16bca96ccd2623d850cd8643ed7"));
        records.put("color-spectrum",new Record(0x41,1619,6,2384,"881155347968a3aac3b2dbebe2f443f4e6bb7eeded6f09c44a019f4b34630997"));
        records.put("spectrum",new Record(0x41,1622,9,1932,"6196ca9397f29ba58652b67b733596275d0a278b225a0faca49f8a9f8315f050"));
        records.put("column",new Record(0x41,1620,7,1752,"4988356d96397479330d4eb0c416f134ee69d40bb6732836009f1b0c5063a854"));
        records.put("heartbeat",new Record(0x41,2244,4,9616,"104e2b0e8b6989317a1294bac8e96d07ac6044d6669808784031b7b25d6c3589"));
        records.put("seesaw",new Record(0x41,1621,5,3400,"a05d59fbed6bbf370a3db7dcc6f65fda2c46d981d94f77294cf95899c0d2b780"));
        records.put("box",new Record(0x41,1623,5,1288,"f1a4ccca7a1ae2c683c566b85e94496ffb507fedbeb4e50a644e8d138d01423f"));
        records.put("sound-terrain",new Record(0x41,0x6d35,34,3984,"ab8fff712038321fb06cfecac074664f9ff4598e32fd534e4ebd570653382fe7","2.10"));
        records.put("shockwave",new Record(0x41,0x6d37,6,3984,"ef3372162a839ab8613bab0de5db8fc2db5aec6d9456f3864017fe9a83f72bce","2.10"));
    }
    static List<String> slugs(){return new ArrayList<>(records.keySet());}
    // A catalog read must not hold the monitor used by selection or cancellation.
    private final Object catalogLock=new Object();
    private List<String> verifiedCatalog;
    List<String> verifiedSlugs(){
        synchronized(catalogLock){
            if(verifiedCatalog==null){
                List<String> verified=new ArrayList<>();
                for(Map.Entry<String,Record> entry:records.entrySet()){
                    if(Thread.currentThread().isInterrupted())return Collections.emptyList();
                    try{entry.getValue().snapshot(assets);verified.add(entry.getKey());}
                    catch(IOException unavailable){/* Do not advertise absent or incorrect assets. */}
                }
                verifiedCatalog=Collections.unmodifiableList(verified);
            }
            return verifiedCatalog;
        }
    }
    static boolean clockFace(String slug){Record r=records.get(slug);if(r==null)throw new IllegalArgumentException("Unknown preset.");return r.op==0x34;}
    private static byte[] header(String slug,int opcode,int len,int offset){Record rec=records.get(slug);if(rec==null||rec.op!=opcode)throw new IllegalArgumentException("Unknown preset.");byte[] p=new byte[len];p[0]=(byte)opcode;for(int i=0;i<4;i++)p[offset+i]=(byte)(rec.id>>>(24-8*i));p[len-2]=13;p[len-1]=10;return p;}
    private static byte field(int n,int max){if(n<0||n>max)throw new IllegalArgumentException("Invalid preset field.");return (byte)n;}
    static byte[] clock(String slug,int brightness,int year,int month,int day,int h,int m,int s){
        try{LocalDateTime.of(year,month,day,h,m,s);}catch(DateTimeException e){throw new IllegalArgumentException("Invalid local clock date/time.");}
        byte[] p=header(slug,0x34,20,4);p[1]=(byte)h;p[2]=(byte)m;p[3]=(byte)s;p[8]=field(brightness,255);p[9]=(byte)records.get(slug).version;p[10]=field(year-2000,255);p[11]=(byte)month;p[12]=(byte)day;return p;
    }
    static byte[] music(String slug,int intensity,int sensitivity){byte[] p=header(slug,0x41,15,1);p[5]=field(intensity,255);p[6]=field(sensitivity,100);p[7]=(byte)records.get(slug).version;return p;}
    // Only these fixed refusal categories may reach standalone Logs. No exception or peer data.
    enum IdleReason { STATUS_TIMEOUT, STATUS_UNVERIFIED, MISSING_PIN, IDENTITY_UNAVAILABLE, IDENTITY_MISMATCH }
    static final class Failure extends IOException {
        final String code;boolean writeAttempted;
        IdleReason idleReason;
        Failure(String c,String message){super(message);code=c;}
    }
    interface Link {
        void requireLan()throws IOException;
        default void requireRenewalLan()throws IOException{requireLan();}
        Session open(long deadline)throws IOException;
        default String identity(Session session,TittleStatus.Reply status,long deadline,Guard current)throws IOException{return "";}
    }
    interface Session extends java.io.Closeable {
        byte[] exchange(byte[] packet,long deadline,Guard beforeWrite)throws IOException;
        default byte[] deviceInfo(java.net.Inet4Address target,int length,long deadline,Guard current)throws IOException{
            throw new IOException("Device identity unavailable.");
        }
        default void requireMusicPeer(String ip)throws IOException{
            throw new IOException("Music peer unavailable.");
        }
        default byte[] currentMusic(String ip,long deadline,Guard current)throws IOException{
            throw new IOException("Music readback unavailable.");
        }
        default byte[] exchangeWeather25(byte[] packet,long deadline,Guard beforeWrite)throws IOException{
            return exchange(packet,deadline,beforeWrite);
        }
        default byte[] exchangeSelection(byte[] packet,long deadline,Guard beforeWrite,AnalogClockTrace trace)throws IOException{
            return exchange(packet,deadline,beforeWrite);
        }
    }
    static final class Result {
        final boolean modeAckVerified,uploadAckVerified; final int uploadPackets,uploadBytes;
        Result(int count,int bytes){modeAckVerified=count==0;uploadAckVerified=count>0;uploadPackets=count;uploadBytes=bytes;}
    }
    private final Assets assets; private final long budgetMs;
    CachedModes(Assets assets){this(assets,20000);}
    private final java.util.function.LongSupplier leaseClock;
    private static final long TTL=TimeUnit.MINUTES.toNanos(30);
    CachedModes(Assets assets,long budgetMs){this(assets,budgetMs,System::nanoTime);}
    CachedModes(Assets assets,long budgetMs,java.util.function.LongSupplier leaseClock){
        this.assets=assets;this.budgetMs=Math.min(20000,budgetMs);this.leaseClock=leaseClock;
    }
    interface Guard {void check()throws IOException;}
    static boolean renewOption(Object option,boolean cacheOnly)throws Failure{
        if(option==null)return false; // absent (JSONObject.NULL is a distinct, rejected object)
        if(!Boolean.TRUE.equals(option) || cacheOnly)throw new Failure("invalid_request","Invalid mode renewal option.");
        return true;
    }
    static final class Intent implements Guard {
        private final int id;private volatile boolean cancelled;private boolean attempted;
        Intent(int id){this.id=id;}
        String outcome(){return attempted?"unknown":"not-sent";}
        private Session socket;
        synchronized void attach(Session connected)throws Failure{check();socket=connected;}
        synchronized void detach(){socket=null;}
        void cancel(int requested){
            Session toClose;
            synchronized(this){if(requested!=id || cancelled)return;cancelled=true;toClose=socket;}
            // Interrupt an outstanding read/write. A racing partial write stays unknown.
            if(toClose!=null)try{toClose.close();}catch(IOException ignored){}
        }
        public void check()throws Failure{if(cancelled)throw new Failure("mode_cancelled","Mode request cancelled. No retry.");}
    }
    private static final class Proof {
        final String ip,firmware,mac,token=UUID.randomUUID().toString();
        volatile String name;
        final long probeUntil;volatile long modeUntil;
        Proof(String ip,TittleStatus.Reply s,String mac,long until){
            this.ip=ip;name=s.name;firmware=s.firmware;this.mac=mac;probeUntil=modeUntil=until;
        }
    }
    private volatile Proof proof;private long generation;private final AtomicBoolean active=new AtomicBoolean();
    synchronized long beginProbe(){proof=null;return ++generation;}
    synchronized boolean currentAttempt(long attempt){return generation==attempt;}
    // A probe may have observed a MAC even when Android denied the inventory's ARP read.
    // Reject a conflict; a missing observation never substitutes for the fresh 70 03 reads.
    synchronized boolean matchesRename(long attempt,String ip,String mac){
        return generation==attempt && proof!=null && proof.ip.equals(ip) &&
            (proof.mac.isEmpty() || proof.mac.equalsIgnoreCase(mac));
    }
    // A verified rename updates just the pinned name, never the lease or renewal authority.
    synchronized void renamed(long attempt,String ip,String name){
        if(generation==attempt && proof!=null && proof.ip.equals(ip))proof.name=name;
    }
    // Reply can only be constructed by the full status-frame parser.
    synchronized String issue(long attempt,String ip,TittleStatus.Reply status){
        return issue(attempt,ip,status,"");
    }
    synchronized String issue(long attempt,String ip,TittleStatus.Reply status,String observedMac){
        if(attempt!=generation || !compatible(status))return null;
        proof=new Proof(ip,status,observedMac,leaseClock.getAsLong()+TTL);return proof.token;
    }
    // A tile can renew mode authority only; Weather retains the original probe expiry.
    synchronized Guard requireSelection(String ip,String token)throws Failure{
        final Proof p=proof;
        if(p==null || !p.ip.equals(ip) || !p.token.equals(token))
            throw new Failure("selection_required","Select and verify this Tittle in Settings. No Weather command sent.");
        currentProbe(p);return ()->currentProbe(p);
    }
    private void currentProbe(Proof p)throws Failure{
        if(proof!=p || leaseClock.getAsLong()>=p.probeUntil)throw changed(false);
    }
    private static boolean compatible(TittleStatus.Reply status){return status!=null && status.firmware.startsWith("2.");}
    synchronized void forget(String ip){if(proof==null || proof.ip.equals(ip))beginProbe();}
    private Failure changed(boolean sent){return new Failure("selection_changed",sent?"Selection changed; outcome unknown. Transfer stopped; no retry.":"Selection expired or changed. Probe again; no mode command sent.");}
    private void current(Proof p,boolean sent,boolean allowExpired)throws Failure{
        if(proof!=p)throw changed(sent);
        if(!allowExpired && leaseClock.getAsLong()>=p.modeUntil){
            if(sent)throw changed(true);
            throw new Failure("mode_expired","Tap a Clock or Music preset to verify this Tittle. No mode command sent.");
        }
    }
    private static void time(long end,boolean sent)throws Failure {if(System.nanoTime()>=end)throw new Failure(sent?"mode_ack_unverified":"trial_timeout",sent?"Mode reply unverified; no retry or upload.":"Mode preflight timed out; nothing sent.");}
    private void check(Proof p,Guard lan,long end,boolean sent,boolean allowExpired,Guard request)throws IOException{
        time(end,sent);request.check();current(p,sent,allowExpired);
        try{lan.check();}catch(IOException changed){throw new Failure("selection_changed",sent?"Wi-Fi changed; outcome unconfirmed. Transfer stopped; no retry.":"Wi-Fi changed. Probe again; no mode command sent.");}
        time(end,sent);request.check();current(p,sent,allowExpired);
    }
    private static final int MUSIC_CHECK_MS=900;
    private static Failure unverifiedMusic(){
        return new Failure("music_unverified","Active Music preset not verified. No mode command sent.");
    }
    // This one-use readback only narrows an existing selection. Never reuse probe metadata.
    private Guard verifyMusic(Session session,Proof p,Record row,long end,Guard beforeSelect,Intent request)throws IOException{
        beforeSelect.check();
        // Bound readback through dispatch, including time asleep during a Wi-Fi recheck.
        long verifyUntil=leaseClock.getAsLong()+TimeUnit.MILLISECONDS.toNanos(MUSIC_CHECK_MS);
        byte[] frame;
        try{frame=session.currentMusic(p.ip,step(end,MUSIC_CHECK_MS),beforeSelect);}
        catch(Failure changed){throw changed;}
        catch(IOException unavailable){throw unverifiedMusic();}
        if(frame==null || frame.length!=20 || frame[0]!=0x70 || frame[1]!=5 || frame[2]!=0x40 ||
           java.nio.ByteBuffer.wrap(frame).getInt(6)!=row.id || (frame[10]&255)!=row.version ||
           !Arrays.equals(Arrays.copyOfRange(frame,13,20),new byte[]{-1,-1,-1,-1,-1,13,10}))throw unverifiedMusic();
        return ()->{
            beforeSelect.check();
            // The final link check can take time. Reject late bytes before marking a write attempted.
            try{session.requireMusicPeer(p.ip);}catch(IOException unavailable){throw unverifiedMusic();}
            time(end,false);request.check();current(p,false,false);
            if(leaseClock.getAsLong()>=verifyUntil)throw unverifiedMusic();
        };
    }
    private static long step(long end,int ms){return Math.min(end,System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(ms));}
    private static long step(long end){return step(end,2500);}
    Result start(String ip,String token,String slug,byte[] command,Link io)throws IOException{
        return start(ip,token,slug,command,io,false);
    }
    Result start(String ip,String token,String slug,byte[] command,Link io,boolean cacheOnly)throws IOException{
        return start(ip,token,slug,command,io,cacheOnly,null);
    }
    Result start(String ip,String token,String slug,byte[] command,Link io,boolean cacheOnly,AnalogClockTrace trace)throws IOException{
        return start(ip,token,slug,command,io,cacheOnly,trace,false,new Intent(0));
    }
    Result start(String ip,String token,String slug,byte[] command,Link io,boolean cacheOnly,AnalogClockTrace trace,
                 boolean reverifyOnExpiry,Intent request)throws IOException{
        return start(ip,token,slug,command,null,io,cacheOnly,trace,reverifyOnExpiry,request);
    }
    Result start(String ip,String token,String slug,byte[] command,Object verifyActiveMusic,Link io,boolean cacheOnly,
                 AnalogClockTrace trace,boolean reverifyOnExpiry,Intent request)throws IOException{
        // Only absent (Java null) or the JSON boolean true; JSONObject.NULL is not omission.
        boolean guarded=verifyActiveMusic!=null;
        if(guarded && (!Boolean.TRUE.equals(verifyActiveMusic) || !cacheOnly || reverifyOnExpiry))
            throw new Failure("invalid_request","Invalid Music adjustment.");
        if(cacheOnly && reverifyOnExpiry)throw new Failure("invalid_request","Cache-only actions cannot renew a selection.");
        if(!"analog".equals(slug))trace=null;
        Record row=records.get(slug);
        int offset=row!=null && row.op==0x34?4:1;
        // Only the native command-qualified record may supply data on this session.
        if(row==null || (guarded && row.op!=0x41) || command.length!=(row.op==0x34?20:15) || command[0]!=row.op ||
           java.nio.ByteBuffer.wrap(command).getInt(offset)!=row.id || (command[row.op==0x34?9:7]&255)!=row.version)
            throw new Failure("invalid_request","Preset selection mismatch. Nothing sent.");
        Proof p=proof;if(p==null || !p.token.equals(token) || !p.ip.equals(ip))throw new Failure("selection_required","Probe and select a verified device. No mode command sent.");
        boolean renewing=reverifyOnExpiry && leaseClock.getAsLong()>=p.modeUntil;
        current(p,false,renewing);
        // The fresh status on this same session must also match the firmware in this proof.
        if(row.requiredFirmware!=null && !row.requiredFirmware.equals(p.firmware))
            throw new Failure("unsupported_firmware","This preset requires firmware "+row.requiredFirmware+". No mode command sent.");
        if(!active.compareAndSet(false,true))throw new Failure("trial_busy","Another preset request is pending.");
        long end=System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(budgetMs);
        // Reuse the selected source/interface check, not the renewal authority, for guarded Music.
        Guard lan=()->{if(renewing || guarded)io.requireRenewalLan();else io.requireLan();};
        Guard preflight=()->check(p,lan,end,false,renewing,request);
        Guard beforeSelect=()->check(p,lan,end,false,false,request), afterSelect=()->check(p,lan,end,true,false,request);
        IdleReason reason=null;
        try{
            if(trace!=null)trace.phase="asset";
            byte[] data=row.snapshot(assets);
            if(trace!=null)trace.phase="lan";
            preflight.check();
            if(trace!=null)trace.phase="open";
            try(Session session=io.open(step(end))){
                request.attach(session);
                if(trace!=null)trace.phase="status";
                // Only an expired preset tap gets the probe status budget. All steps share end.
                byte[] status;
                try{status=session.exchange(TittlePackets.status(),renewing?step(end,TittleStatus.BUDGET_MS):step(end),preflight);}
                catch(Failure guardFailure){throw guardFailure;}
                catch(java.net.SocketTimeoutException timeout){reason=IdleReason.STATUS_TIMEOUT;throw timeout;}
                catch(IOException unavailable){reason=IdleReason.STATUS_UNVERIFIED;throw unavailable;}
                TittleStatus.Reply fresh;
                try{
                    fresh=TittleStatus.parse(status);
                    if(!p.firmware.equals(fresh.firmware) || (guarded && !p.name.equals(fresh.name)))throw new IOException();
                }catch(IOException e){
                    reason=IdleReason.STATUS_UNVERIFIED;
                    throw new Failure("status_unverified","Missing or incompatible device status. No mode command sent.");
                }
                if(renewing){
                    preflight.check();
                    if(!p.name.equals(fresh.name))reason=IdleReason.IDENTITY_MISMATCH;
                    else if(!NeighborProof.mac(p.mac))reason=IdleReason.MISSING_PIN;
                    else{
                        String observed;
                        try{observed=io.identity(session,fresh,step(end),preflight);}
                        catch(Failure guardFailure){throw guardFailure;}
                        catch(IOException unavailable){reason=IdleReason.IDENTITY_UNAVAILABLE;throw unavailable;}
                        if(!NeighborProof.mac(observed))reason=IdleReason.IDENTITY_UNAVAILABLE;
                        else if(!p.mac.equalsIgnoreCase(observed))reason=IdleReason.IDENTITY_MISMATCH;
                    }
                    if(reason!=null)throw new IOException("Unverified identity");
                    preflight.check();
                    synchronized(this){current(p,false,true);p.modeUntil=leaseClock.getAsLong()+TTL;}
                }
                Guard dispatch=guarded?verifyMusic(session,p,row,end,beforeSelect,request):beforeSelect;
                if(trace!=null){trace.firmware=p.firmware;trace.phase="before-write";}
                beforeSelect.check();
                Guard atWrite=()->{dispatch.check();request.attempted=true;};
                byte[] ack=session.exchangeSelection(command,step(end,row.op==0x34?5000:2500),atWrite,trace);afterSelect.check();
                byte op=command[0];
                if(Arrays.equals(ack,new byte[]{0,0,13,10}) || Arrays.equals(ack,new byte[]{0,0,op,0,13,10})){
                    if(trace!=null)trace.outcome="ack";
                    return new Result(0,0);
                }
                if(!Arrays.equals(ack,new byte[]{0,0,op,1,1,13,10}) && !Arrays.equals(ack,TittlePackets.NEED_DATA)){
                    if(trace!=null)trace.outcome="mismatch";
                    throw new IOException();
                }
                if(trace!=null)trace.outcome="data-request";
                if(cacheOnly)throw new Failure("data_required","Preset is not cached. No upload or retry.");
                List<byte[]> packets=TittlePackets.upload(data,false);
                for(int index=0;index<packets.size();index++){
                    try{
                        ack=session.exchange(packets.get(index),step(end),afterSelect);
                        afterSelect.check();
                        if(!TittlePackets.acknowledged(ack,index,(byte)0x24))throw new IOException();
                    }catch(IOException e){
                        if(e instanceof Failure && !((Failure)e).code.equals("mode_ack_unverified"))throw e;
                        String kind=op==0x34?"clock":"music";
                        if(index==packets.size()-1 && e instanceof ModeSocket.NoReply){
                            request.check();current(p,true,false);
                            try{lan.check();}catch(IOException lost){throw new Failure("selection_changed","Wi-Fi changed; transfer unconfirmed. No retry.");}
                            throw new Failure(kind+"_final_ack_missing","All "+kind+" data sent; final acknowledgement not received. Check the device.");
                        }
                        throw new Failure("upload_ack_unverified","Preset data packet "+(index+1)+"/"+packets.size()+" not confirmed. Transfer stopped; no retry.");
                    }
                }
                return new Result(packets.size(),data.length);
            }
        }catch(IOException|RuntimeException e){
            boolean sent=request.attempted;
            Failure failure=e instanceof Failure?(Failure)e:new Failure(sent?"mode_ack_unverified":"preflight_failed",sent?"Mode reply unverified. The display may have changed. No retry.":"Mode preflight failed. No mode command sent.");
            if(sent && failure.code.equals("mode_cancelled"))failure=new Failure("mode_cancelled","Mode request cancelled; outcome unknown. No retry.");
            if(renewing && !sent && !failure.code.equals("asset_unverified")){
                failure=new Failure("idle_unverified","Tittle not verified. Probe and select again. No mode command sent.");
                if(!request.cancelled)failure.idleReason=reason;
            }
            if(failure.code.equals("idle_unverified") || failure.code.equals("selection_changed") || failure.code.equals("status_unverified"))
                synchronized(this){if(proof==p)beginProbe();}
            failure.writeAttempted=sent;
            throw failure;
        }
        finally{request.detach();active.set(false);}
    }
}
