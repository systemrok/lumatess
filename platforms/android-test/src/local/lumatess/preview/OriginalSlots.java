package local.lumatess.preview;

import java.io.*;
import java.nio.channels.FileChannel;
import java.nio.file.*;
import java.nio.file.attribute.BasicFileAttributes;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;

import static java.nio.file.LinkOption.NOFOLLOW_LINKS;
import static java.nio.file.StandardOpenOption.*;

/** App-private Original upload receipts; never a readback of Tittle storage. */
final class OriginalSlots {
    static final class IdentityConflict extends IOException {
        IdentityConflict(){super("Tittle address or identity changed. Nothing sent.");}
    }

    // The original format uses 0 and 1. Older readers reject 2, never trust it.
    private enum State { CONFIRMED, PENDING, UNVERIFIED }
    private static final int BASE=0x4c4f0001;
    // Desktop studio-slots.js lanes are permanent. Nulls are retired, not spare slots.
    private static final List<String> LANES=Arrays.asList("magnetic-sand","spiral-comet","prism-tide","neon-relay",
        "snow-globe-at-midnight",null,null,null,"pocket-loom","lighthouse-keeper","droplight");
    // The app has one process. All managers (including path aliases) share this lock;
    // no manager caches disk state. No device I/O takes place inside a ledger operation.
    private static final Object LOCK=new Object();
    private static final int MAGIC=0x4c4f5301, MAX_ROWS=4096, MAX_BYTES=1024*1024;
    private final Path parent,store,file,temp;
    OriginalSlots(File directory){
        parent=directory.toPath().toAbsolutePath().normalize();
        store=parent.resolve("original-slots");file=store.resolve("receipts.v1");temp=store.resolve("receipts.new");
    }

    private static boolean privateIp(String ip){
        if(ip==null || !ip.matches("(?:0|[1-9][0-9]{0,2})(?:\\.(?:0|[1-9][0-9]{0,2})){3}"))return false;
        String[] parts=ip.split("\\.");
        for(String part:parts)if(Integer.parseInt(part)>255)return false;
        int a=Integer.parseInt(parts[0]), b=Integer.parseInt(parts[1]);
        return a==10 || (a==172 && b>=16 && b<=31) || (a==192 && b==168);
    }
    private static boolean validMac(String mac){
        return mac!=null && mac.matches("(?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}") && !mac.equals("00:00:00:00:00:00") && (Integer.parseInt(mac.substring(0,2),16)&1)==0;
    }
    private static int slot(String slug)throws IOException {
        int lane=slug==null?-1:LANES.indexOf(slug);
        if(lane<0)throw new IOException("Unknown Lumatess Original.");
        return BASE+lane;
    }
    private static void checkFactory(Set<Integer> factoryIds,int id)throws IOException {
        if(factoryIds==null || factoryIds.isEmpty())throw new IOException("Missing verified Factory inventory.");
        for(Integer item:factoryIds)if(item==null || item<=0 || item==id)throw new IOException("Invalid or conflicting Factory ID.");
    }
    // Read only on a matching live probe. No slot reservation, device lookup or ledger write.
    String confirmedSlug(String ip,String mac,long id,int version,java.util.function.BiPredicate<String,String> matches)throws IOException {
        if(!privateIp(ip) || !validMac(mac) || id<BASE || id>=BASE+LANES.size())return null;
        String slug=LANES.get((int)(id-BASE));
        if(slug==null)return null;
        synchronized(LOCK){
            Row row=load().rows.get(ip+":"+slug);
            return row!=null && row.state==State.CONFIRMED && row.version==version && row.mac.equalsIgnoreCase(mac)
                && matches.test(slug,row.sha) ? slug : null;
        }
    }
    Plan prepare(String ip,String mac,String slug,int version,String sha256,Set<Integer> factoryIds)throws IOException {
        if(!privateIp(ip) || !validMac(mac) || sha256==null || !sha256.matches("[a-f0-9]{64}"))throw new IOException("Invalid Original identity or digest.");
        int id=slot(slug);checkFactory(factoryIds,id);
        synchronized(LOCK){
            Snapshot snapshot=load();
            String canonicalMac=mac.toLowerCase(Locale.ROOT);
            Row old=null;
            for(Row row:snapshot.rows.values()){
                if(row.ip.equals(ip)!=row.mac.equals(canonicalMac))throw new IdentityConflict();
                if(row.ip.equals(ip) && row.slug.equals(slug))old=row;
            }
            if(version<1 || version>255)throw new IOException("Invalid published animation version. Nothing sent.");
            boolean sameVersion=old!=null && old.version==version;
            if(sameVersion && !old.sha.equals(sha256))
                throw new IOException("This animation version conflicts with an existing record. Nothing sent.");
            boolean known=sameVersion && old.state==State.CONFIRMED;
            Row pending=new Row(ip,canonicalMac,slug,sha256,version,UUID.randomUUID(),State.PENDING);
            return new Plan(id,known,pending,snapshot.hash,factoryIds,
                sameVersion && old.state!=State.PENDING?old.operation.toString():null);
        }
    }

    private static IOException stale(){return new IOException("Original slot plan is no longer current.");}
    private static IOException invalid(){return new IOException("Original receipt ledger is incomplete or inconsistent. Reconcile offline.");}
    private enum Phase { PREPARED, PENDING, SPENT }
    final class Plan {
        final int id,version;
        final boolean known;
        final String brightnessKey,previousKey;
        private final Row row;
        private final byte[] snapshot;
        private final Set<Integer> factory;
        private Phase phase=Phase.PREPARED;
        private Plan(int id,boolean known,Row row,byte[] snapshot,Set<Integer> factory,String previousKey){
            this.previousKey=previousKey;this.brightnessKey=row.operation.toString();
            this.id=id;this.version=row.version;this.known=known;this.row=row;this.snapshot=snapshot;this.factory=factory;
        }
        private void requirePrepared()throws IOException {if(phase!=Phase.PREPARED)throw stale();}
        private Snapshot current()throws IOException {
            checkFactory(factory,id);
            Snapshot now=load();if(!Arrays.equals(now.hash,snapshot))throw stale();
            return now;
        }
        void checkAdjustment(String key)throws IOException {
            synchronized(LOCK){requirePrepared();if(key==null || !key.equals(previousKey))throw stale();current();}
        }
        void recheck()throws IOException {
            synchronized(LOCK){requirePrepared();if(!known)throw new IOException("No confirmed receipt for cached selection.");current();}
        }
        void begin()throws IOException {
            synchronized(LOCK){
                requirePrepared();phase=Phase.SPENT;
                Snapshot now=current();
                // The sender holds exclusive access. Preserve v1's single pending row per
                // Tittle and retain any interrupted sibling's identity and digest as unverified.
                for(Map.Entry<String,Row> entry:now.rows.entrySet()){
                    Row prior=entry.getValue();
                    if(prior.state==State.PENDING && prior.ip.equals(row.ip) && !prior.slug.equals(row.slug))
                        entry.setValue(prior.withState(State.UNVERIFIED));
                }
                now.rows.put(row.key(),row);save(now);phase=Phase.PENDING;
            }
        }
        void complete()throws IOException { finish(State.CONFIRMED); }
        void reserveCache()throws IOException {
            if(known)throw stale();
            finish(State.UNVERIFIED);
        }
        private Snapshot pendingSnapshot()throws IOException {
            checkFactory(factory,id);
            Snapshot now=load();Row r=now.rows.get(row.key());
            if(r==null || r.state!=State.PENDING || !r.operation.equals(row.operation) || r.version!=version
                || !r.sha.equals(row.sha) || !r.mac.equals(row.mac))throw stale();
            return now;
        }
        void recheckPending()throws IOException {
            synchronized(LOCK){if(phase!=Phase.PENDING)throw stale();pendingSnapshot();}
        }
        private void finish(State state)throws IOException {
            synchronized(LOCK){
                if(phase!=Phase.PENDING)throw stale();phase=Phase.SPENT;
                Snapshot now=pendingSnapshot();
                now.rows.put(row.key(),row.withState(state));save(now);
            }
        }
    }

    private static final class Row {
        final String ip,mac,slug,sha;
        final int version;
        final UUID operation;
        final State state;
        Row(String ip,String mac,String slug,String sha,int version,UUID operation,State state){
            this.ip=ip;this.mac=mac;this.slug=slug;this.sha=sha;this.version=version;this.operation=operation;this.state=state;
        }
        String key(){return ip+":"+slug;}
        Row withState(State next){return new Row(ip,mac,slug,sha,version,operation,next);}
        void write(DataOutputStream out)throws IOException {
            out.writeUTF(ip);out.writeUTF(mac);out.writeUTF(slug);out.writeInt(slot(slug));out.writeUTF(sha);
            out.writeByte(version);out.writeLong(operation.getMostSignificantBits());out.writeLong(operation.getLeastSignificantBits());out.writeByte(state==State.CONFIRMED?0:state==State.PENDING?1:2);
        }
        static Row read(DataInputStream in)throws IOException {
            String ip=in.readUTF(),mac=in.readUTF(),slug=in.readUTF();int id=in.readInt();String sha=in.readUTF();
            int version=in.readUnsignedByte();UUID op=new UUID(in.readLong(),in.readLong());int state=in.readUnsignedByte();
            if(!privateIp(ip) || !validMac(mac) || !mac.equals(mac.toLowerCase(Locale.ROOT)) || id!=slot(slug) || !sha.matches("[0-9a-f]{64}") || version==0 || state>2 || op.version()!=4 || op.variant()!=2)throw invalid();
            return new Row(ip,mac,slug,sha,version,op,state==0?State.CONFIRMED:state==1?State.PENDING:State.UNVERIFIED);
        }
    }
    private static final class Snapshot {
        final byte[] hash; // null ONLY when the dedicated directory does not exist
        final Map<String,Row> rows=new LinkedHashMap<>();
        Snapshot(byte[] hash){this.hash=hash;}
    }
    private static byte[] hash(byte[] bytes,int length){
        try {MessageDigest md=MessageDigest.getInstance("SHA-256");md.update(bytes,0,length);return md.digest();}
        catch(NoSuchAlgorithmException impossible){throw new AssertionError(impossible);}
    }
    private static BasicFileAttributes attrs(Path path)throws IOException {
        return Files.readAttributes(path,BasicFileAttributes.class,NOFOLLOW_LINKS);
    }
    private Snapshot load()throws IOException {
        if(!attrs(parent).isDirectory())throw invalid();
        try {if(!attrs(store).isDirectory())throw invalid();}
        catch(NoSuchFileException virgin){return new Snapshot(null);}
        // Never restore a backup, finish an abandoned write, or silently start over.
        try(DirectoryStream<Path> contents=Files.newDirectoryStream(store)){
            for(Path entry:contents)if(!entry.equals(file))throw invalid();
        }
        BasicFileAttributes attr=attrs(file);long size=attr.size();
        if(!attr.isRegularFile() || size<=32 || size>MAX_BYTES)throw invalid();
        byte[] bytes=new byte[(int)size];
        try(DataInputStream in=new DataInputStream(Files.newInputStream(file))){in.readFully(bytes);if(in.read()!=-1)throw invalid();}
        int end=bytes.length-32;byte[] digest=hash(bytes,end);
        if(!MessageDigest.isEqual(digest,Arrays.copyOfRange(bytes,end,bytes.length)))throw invalid();
        Snapshot snap=new Snapshot(digest);
        DataInputStream in=new DataInputStream(new ByteArrayInputStream(bytes,0,end));
        if(in.readInt()!=MAGIC)throw invalid();int count=in.readInt();if(count<1 || count>MAX_ROWS)throw invalid();
        Map<String,String> byMac=new HashMap<>(),byIp=new HashMap<>();
        Set<UUID> operations=new HashSet<>();Set<String> pending=new HashSet<>();
        for(int i=0;i<count;i++){
            Row r=Row.read(in);String ip=byMac.put(r.mac,r.ip),mac=byIp.put(r.ip,r.mac);
            if((ip!=null && !ip.equals(r.ip)) || (mac!=null && !mac.equals(r.mac)) || !operations.add(r.operation) ||
                (r.state==State.PENDING && !pending.add(r.ip)) || snap.rows.put(r.key(),r)!=null)throw invalid();
        }
        if(in.read()!=-1)throw invalid();return snap;
    }
    private static void syncDir(Path path)throws IOException {
        // Android uses Linux directory fsync. The plain Windows JVM fixture cannot open a directory channel.
        if(File.separatorChar!='/')return;
        try(FileChannel channel=FileChannel.open(path,READ)){channel.force(true);}
    }
    private void save(Snapshot snap)throws IOException {
        if(snap.rows.isEmpty() || snap.rows.size()>MAX_ROWS)throw invalid();
        ByteArrayOutputStream body=new ByteArrayOutputStream();DataOutputStream out=new DataOutputStream(body);
        out.writeInt(MAGIC);out.writeInt(snap.rows.size());for(Row r:snap.rows.values())r.write(out);
        byte[] bytes=body.toByteArray();if(bytes.length+32>MAX_BYTES)throw invalid();
        if(snap.hash==null){Files.createDirectory(store);syncDir(parent);}
        try(OutputStream stream=Files.newOutputStream(temp,CREATE_NEW,WRITE,SYNC)){
            stream.write(bytes);stream.write(hash(bytes,bytes.length));
        }
        // No non-atomic fallback, and never delete a partial file on failure.
        Files.move(temp,file,StandardCopyOption.ATOMIC_MOVE,StandardCopyOption.REPLACE_EXISTING);
        syncDir(store);
    }
}
