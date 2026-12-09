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
        final int op,id,version,size; final String sha;
        Record(int op,int id,int version,int size,String sha){this.op=op;this.id=id;this.version=version;this.size=size;this.sha=sha;}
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
    }
    static List<String> slugs(){return new ArrayList<>(records.keySet());}
    private List<String> verifiedCatalog;
    synchronized List<String> verifiedSlugs(){
        if(verifiedCatalog==null){
            List<String> verified=new ArrayList<>();
            for(Map.Entry<String,Record> entry:records.entrySet()){
                try{entry.getValue().snapshot(assets);verified.add(entry.getKey());}
                catch(IOException unavailable){/* Do not advertise absent or incorrect assets. */}
            }
            verifiedCatalog=Collections.unmodifiableList(verified);
        }
        return verifiedCatalog;
    }
    static boolean clockFace(String slug){Record r=records.get(slug);if(r==null)throw new IllegalArgumentException("Unknown preset.");return r.op==0x34;}
    private static byte[] header(String slug,int opcode,int len,int offset){Record rec=records.get(slug);if(rec==null||rec.op!=opcode)throw new IllegalArgumentException("Unknown preset.");byte[] p=new byte[len];p[0]=(byte)opcode;for(int i=0;i<4;i++)p[offset+i]=(byte)(rec.id>>>(24-8*i));p[len-2]=13;p[len-1]=10;return p;}
    private static byte field(int n,int max){if(n<0||n>max)throw new IllegalArgumentException("Invalid preset field.");return (byte)n;}
    static byte[] clock(String slug,int brightness,int year,int month,int day,int h,int m,int s){
        try{LocalDateTime.of(year,month,day,h,m,s);}catch(DateTimeException e){throw new IllegalArgumentException("Invalid local clock date/time.");}
        byte[] p=header(slug,0x34,20,4);p[1]=(byte)h;p[2]=(byte)m;p[3]=(byte)s;p[8]=field(brightness,255);p[9]=(byte)records.get(slug).version;p[10]=field(year-2000,255);p[11]=(byte)month;p[12]=(byte)day;return p;
    }
    static byte[] music(String slug,int intensity,int sensitivity){byte[] p=header(slug,0x41,15,1);p[5]=field(intensity,255);p[6]=field(sensitivity,100);p[7]=(byte)records.get(slug).version;return p;}
    static final class Failure extends IOException {final String code;Failure(String c,String message){super(message);code=c;}}
    interface Link {void requireLan()throws IOException; Session open(long deadline)throws IOException;}
    interface Session extends java.io.Closeable {
        byte[] exchange(byte[] packet,long deadline,Guard beforeWrite)throws IOException;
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
    CachedModes(Assets assets,long budgetMs){this.assets=assets;this.budgetMs=Math.min(20000,budgetMs);}
    interface Guard {void check()throws IOException;}
    private static final class Proof {
        final String ip,firmware,token=UUID.randomUUID().toString();final long until=System.nanoTime()+TimeUnit.MINUTES.toNanos(30);
        Proof(String i,String fw){ip=i;firmware=fw;}
    }
    private volatile Proof proof;private long generation;private final AtomicBoolean active=new AtomicBoolean();
    synchronized long beginProbe(){proof=null;return ++generation;}
    synchronized boolean currentAttempt(long attempt){return generation==attempt;}
    // Reply can only be constructed by the full status-frame parser.
    synchronized String issue(long attempt,String ip,TittleStatus.Reply status){
        if(attempt!=generation || !compatible(status))return null;
        proof=new Proof(ip,status.firmware);return proof.token;
    }
    // Weather shares the expiring mode capability; a saved IP or Lamp token cannot authorize it.
    synchronized Guard requireSelection(String ip,String token)throws Failure{
        final Proof p=proof;
        if(p==null || !p.ip.equals(ip) || !p.token.equals(token))
            throw new Failure("selection_required","Select and verify this Tittle in Settings. No Weather command sent.");
        current(p,false);
        return ()->current(p,false);
    }
    private static boolean compatible(TittleStatus.Reply status){return status!=null && status.firmware.startsWith("2.");}
    synchronized void forget(String ip){if(proof==null || proof.ip.equals(ip))beginProbe();}
    private void current(Proof p,boolean sent)throws Failure{if(proof!=p || System.nanoTime()>=p.until)throw new Failure("selection_changed",sent?"Selection changed; outcome unknown. Transfer stopped; no retry.":"Selection expired or changed. Probe again; no mode command sent.");}
    private static void time(long end,boolean sent)throws Failure {if(System.nanoTime()>=end)throw new Failure(sent?"mode_ack_unverified":"trial_timeout",sent?"Mode reply unverified; no retry or upload.":"Mode preflight timed out; nothing sent.");}
    private void check(Proof p,Link io,long end,boolean sent)throws IOException{
        time(end,sent);current(p,sent);
        try{io.requireLan();}catch(IOException changed){throw new Failure("selection_changed",sent?"Wi-Fi changed; outcome unconfirmed. Transfer stopped; no retry.":"Wi-Fi changed. Probe again; no mode command sent.");}
        time(end,sent);current(p,sent);
    }
    private static long step(long end){return Math.min(end,System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(2500));}
    Result start(String ip,String token,String slug,byte[] command,Link io)throws IOException{
        return start(ip,token,slug,command,io,false);
    }
    Result start(String ip,String token,String slug,byte[] command,Link io,boolean cacheOnly)throws IOException{
        return start(ip,token,slug,command,io,cacheOnly,null);
    }
    Result start(String ip,String token,String slug,byte[] command,Link io,boolean cacheOnly,AnalogClockTrace trace)throws IOException{
        if(!"analog".equals(slug))trace=null;
        Record row=records.get(slug);
        int offset=row!=null && row.op==0x34?4:1;
        // Only the native command-qualified record may supply data on this session.
        if(row==null || command.length!=(row.op==0x34?20:15) || command[0]!=row.op ||
           java.nio.ByteBuffer.wrap(command).getInt(offset)!=row.id || (command[row.op==0x34?9:7]&255)!=row.version)
            throw new Failure("invalid_request","Preset selection mismatch. Nothing sent.");
        Proof p=proof;if(p==null || !p.token.equals(token) || !p.ip.equals(ip))throw new Failure("selection_required","Probe and select a verified device. No mode command sent.");
        current(p,false);if(!active.compareAndSet(false,true))throw new Failure("trial_busy","Another preset request is pending.");
        long end=System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(budgetMs);boolean sent=false;
        Guard beforeSelect=()->check(p,io,end,false), afterSelect=()->check(p,io,end,true);
        try{
            if(trace!=null)trace.phase="asset";
            byte[] data=row.snapshot(assets);
            if(trace!=null)trace.phase="lan";
            beforeSelect.check();
            if(trace!=null)trace.phase="open";
            try(Session session=io.open(step(end))){
                if(trace!=null)trace.phase="status";
                byte[] status=session.exchange(TittlePackets.status(),step(end),beforeSelect);
                try{if(!p.firmware.equals(TittleStatus.parse(status).firmware))throw new IOException();}catch(IOException e){throw new Failure("status_unverified","Missing or incompatible device status. No mode command sent.");}
                if(trace!=null){trace.firmware=p.firmware;trace.phase="before-write";}
                beforeSelect.check();sent=true;
                byte[] ack=session.exchangeSelection(command,step(end),beforeSelect,trace);afterSelect.check();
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
                        if(e instanceof Failure && ((Failure)e).code.equals("selection_changed"))throw e;
                        String kind=op==0x34?"clock":"music";
                        if(index==packets.size()-1 && e instanceof ModeSocket.NoReply){
                            current(p,true);
                            try{io.requireLan();}catch(IOException lost){throw new Failure("selection_changed","Wi-Fi changed; transfer unconfirmed. No retry.");}
                            throw new Failure(kind+"_final_ack_missing","All "+kind+" data sent; final acknowledgement not received. Check the device.");
                        }
                        throw new Failure("upload_ack_unverified","Preset data packet "+(index+1)+"/"+packets.size()+" not confirmed. Transfer stopped; no retry.");
                    }
                }
                return new Result(packets.size(),data.length);
            }
        }catch(Failure e){if(e.code.equals("selection_changed") || e.code.equals("status_unverified"))synchronized(this){if(proof==p)beginProbe();}throw e;}
        catch(IOException e){throw new Failure(sent?"mode_ack_unverified":"preflight_failed",sent?"Mode reply unverified. The display may have changed. No retry.":"Mode preflight failed. No mode command sent.");}
        finally{active.set(false);}
    }
}
