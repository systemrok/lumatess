package local.lumatess.preview;

import java.io.File;
import java.nio.file.Files;
import java.io.IOException;
import java.util.Arrays;
import java.util.Collections;
import java.util.Set;

public final class OriginalSlotsTest {
    static final String IP="192.168.1.41", MAC="02:10:20:30:ab:01";
    static final String A=String.join("", Collections.nCopies(64,"a")), B=A.replace('a','b');
    static final String[] NAMES={"magnetic-sand","spiral-comet","prism-tide","neon-relay","snow-globe-at-midnight","pocket-loom","lighthouse-keeper","droplight"};
    static final int[] IDS={0x4c4f0001,0x4c4f0002,0x4c4f0003,0x4c4f0004,0x4c4f0005,0x4c4f0009,0x4c4f000a,0x4c4f000b};
    static final Set<Integer> FACTORY=Collections.singleton(1);
    interface Action {void run() throws Exception;}
    static void denied(Action a) throws Exception {
        try {a.run();} catch(IOException expected){return;} throw new AssertionError("Operation should have been refused");
    }
    static OriginalSlots.Plan prepare(OriginalSlots m,int slug,String sha)throws IOException {
        return m.prepare(IP,MAC,NAMES[slug],B.equals(sha)?2:1,sha,FACTORY);
    }
    static void lanes(File root)throws Exception {
        OriginalSlots m=new OriginalSlots(root);
        for(int i=0;i<NAMES.length;i++){
            OriginalSlots.Plan p=prepare(m,i,A);
            assert p.id==IDS[i] && p.version==1 && !p.known : NAMES[i];
        }
        for(String slug:Arrays.asList(null,"", "Magnetic-sand","../pocket-loom","retired"))denied(()->m.prepare(IP,MAC,slug,1,A,FACTORY));
        denied(()->m.prepare(IP,MAC,NAMES[0],1,A,Collections.singleton(IDS[0])));
        for(String ip:Arrays.asList("127.0.0.1","192.168.1.041","172.32.0.1","10.255.256.1","cube.local"))denied(()->m.prepare(ip,MAC,NAMES[0],1,A,FACTORY));
        for(String mac:Arrays.asList(null,"00:00:00:00:00:00","01:23:45:67:89:ab",MAC+" "))denied(()->m.prepare(IP,mac,NAMES[0],1,A,FACTORY));
        for(String sha:Arrays.asList(null,A.toUpperCase(),A+"\n",A.substring(1)))denied(()->prepare(m,0,sha));
        denied(()->m.prepare(IP,MAC,NAMES[0],1,A,null));
        denied(()->m.prepare(IP,MAC,NAMES[0],1,A,Collections.emptySet()));
        assert root.list().length==0 : "Planning mutated storage";
    }
    static final String OTHER_IP="172.16.2.2", OTHER_MAC="02:10:20:30:AB:02";
    static void receipts(File root)throws Exception {
        OriginalSlots m=new OriginalSlots(root), m2=new OriginalSlots(new File(root,"."));
        OriginalSlots.Plan winner=prepare(m,0,A), stale=prepare(m2,0,A);
        denied(winner::complete);denied(winner::recheck);
        winner.begin();denied(winner::begin);denied(stale::begin);denied(stale::complete);
        // A pending receipt cannot authorize cache-only, even when the digest matches.
        OriginalSlots.Plan pending=prepare(m2,0,A);
        assert !pending.known && pending.id==winner.id;denied(pending::recheck);
        denied(()->m2.prepare(IP,MAC,NAMES[0],1,B,FACTORY));
        denied(()->m2.prepare(IP,OTHER_MAC,NAMES[1],1,A,FACTORY));
        denied(()->m2.prepare(OTHER_IP,MAC,NAMES[1],1,A,FACTORY));
        OriginalSlots.Plan other=m2.prepare(OTHER_IP,OTHER_MAC,NAMES[0],1,A,FACTORY);
        other.begin();other.complete();winner.complete();denied(winner::complete);denied(pending::begin);
        OriginalSlots.Plan cached=m2.prepare(IP,MAC.toUpperCase(java.util.Locale.ROOT),NAMES[0],1,A,FACTORY);
        assert cached.known && cached.version==1; cached.recheck();
        denied(()->m.prepare(IP,MAC,NAMES[0],1,B,FACTORY)); // No reuse for different bytes.
        denied(()->m.prepare(IP,MAC,NAMES[0],0,A,FACTORY));
        OriginalSlots.Plan retag=m.prepare(IP,MAC,NAMES[0],16,A,FACTORY);
        assert !retag.known && retag.version==16;
        denied(retag::recheck);
        OriginalSlots.Plan changed=prepare(m,0,B);
        assert !changed.known && changed.version==2 && changed.id==winner.id;
        changed.begin();denied(cached::recheck);changed.complete();denied(cached::begin);
        denied(()->m2.prepare(IP,OTHER_MAC,NAMES[1],1,A,FACTORY));
        denied(()->m2.prepare(OTHER_IP,MAC,NAMES[1],1,A,FACTORY));
        OriginalSlots.Plan same=prepare(m2,0,B);assert same.known && same.version==2;
        same.begin();same.complete();
        assert m.prepare(OTHER_IP,OTHER_MAC,NAMES[0],1,A,FACTORY).known;
    }
    static void damage(File root)throws Exception {
        assert root.mkdir(); OriginalSlots m=new OriginalSlots(root);OriginalSlots.Plan p=prepare(m,0,A);p.begin();p.complete();
        OriginalSlots.Plan cached=prepare(m,0,A);
        java.nio.file.Path store=root.toPath().resolve("original-slots"), file=store.resolve("receipts.v1"), partial=store.resolve("receipts.new");
        byte[] good=Files.readAllBytes(file), drift=good.clone();
        byte[] sha=A.getBytes(java.nio.charset.StandardCharsets.US_ASCII);
        int pos=Collections.indexOfSubList(box(drift),box(sha));assert pos>=0;
        drift[pos]='b'; // valid-looking payload digest, old ledger hash
        for(byte[] bad:Arrays.asList(drift,Arrays.copyOf(good,good.length-1),new byte[0],Arrays.copyOf(good,good.length+1))){
            Files.write(file,bad);denied(()->prepare(new OriginalSlots(root),0,A));denied(cached::recheck);
            assert Arrays.equals(bad,Files.readAllBytes(file));
        }
        // Checksum alone isn't enough. Substitute a retired lane while retaining a valid checksum.
        byte[] wrong=good.clone();int at=Collections.indexOfSubList(box(wrong),box(new byte[]{0x4c,0x4f,0,1}));assert at>0;
        wrong[at+3]=6;int end=wrong.length-32;
        byte[] hash=java.security.MessageDigest.getInstance("SHA-256").digest(Arrays.copyOf(wrong,end));
        System.arraycopy(hash,0,wrong,end,hash.length);Files.write(file,wrong);denied(()->prepare(m,0,A));
        Files.write(file,good);Files.write(partial,new byte[]{1,2});denied(()->prepare(m,0,A));denied(cached::begin);
        assert Arrays.equals(Files.readAllBytes(file),good) && Files.size(partial)==2;
        Files.delete(file);denied(()->prepare(new OriginalSlots(root),0,A));assert Files.exists(partial);
        Files.delete(partial);denied(()->prepare(new OriginalSlots(root),0,A));assert !Files.exists(file);
    }
    static java.util.List<Byte> box(byte[] bytes){java.util.List<Byte> result=new java.util.ArrayList<>();for(byte b:bytes)result.add(b);return result;}
    static void exhaust(File root)throws Exception {
        assert root.mkdir();OriginalSlots m=new OriginalSlots(root);
        for(int v=1;v<=255;v++){
            OriginalSlots.Plan p=m.prepare(IP,MAC,NAMES[0],v,(v%2==1)?A:B,FACTORY);
            assert !p.known && p.version==v && p.id==IDS[0];p.begin();p.complete();
        }
        OriginalSlots.Plan same=new OriginalSlots(root).prepare(IP,MAC,NAMES[0],255,A,FACTORY);assert same.known && same.version==255;same.recheck();
        denied(()->m.prepare(IP,MAC,NAMES[0],256,B,FACTORY));same.recheck();
    }
    static void compete(File root)throws Exception {
        assert root.mkdir();OriginalSlots m=new OriginalSlots(root), m2=new OriginalSlots(new File(root,"."));
        OriginalSlots.Plan[] plans={prepare(m,0,A),prepare(m2,1,B)};
        java.util.concurrent.CyclicBarrier barrier=new java.util.concurrent.CyclicBarrier(2);
        java.util.concurrent.ExecutorService pool=java.util.concurrent.Executors.newFixedThreadPool(2);
        try {
            java.util.List<java.util.concurrent.Future<Boolean>> results=new java.util.ArrayList<>();
            for(OriginalSlots.Plan p:plans)results.add(pool.submit(()->{barrier.await();try{p.begin();return true;}catch(IOException refused){return false;}}));
            boolean first=results.get(0).get(), second=results.get(1).get();assert first!=second;
            denied(plans[first?1:0]::complete);plans[first?0:1].complete();
            assert prepare(m,first?0:1,first?A:B).known;
        } finally {pool.shutdownNow();}
    }
    static void inventory(File root)throws Exception {
        assert root.mkdir();OriginalSlots m=new OriginalSlots(root);
        for(Integer bad:Arrays.asList(null,0,-1))denied(()->m.prepare(IP,MAC,NAMES[0],1,A,Collections.singleton(bad)));
        java.util.Set<Integer> ids=new java.util.HashSet<>(FACTORY);
        OriginalSlots.Plan p=m.prepare(IP,MAC,NAMES[0],1,A,ids);ids.add(p.id);denied(p::begin);assert root.list().length==0;
        ids.remove(p.id);denied(p::begin); // A refused begin is not retry authority.
        p=m.prepare(IP,MAC,NAMES[0],1,A,ids);p.begin();p.complete();
        OriginalSlots.Plan cached=m.prepare(IP,MAC,NAMES[0],1,A,ids);ids.add(cached.id);denied(cached::recheck);
    }
    public static void main(String[] args)throws Exception {
        File root=new File(args[0]);
        switch(args[1]){
            case "write": lanes(root); receipts(root); break;
            case "restart": {
                OriginalSlots m=new OriginalSlots(root);
                OriginalSlots.Plan same=prepare(m,0,B);assert same.known && same.version==2;same.recheck();
                OriginalSlots.Plan changedBack=m.prepare(IP,MAC,NAMES[0],3,A,FACTORY);assert !changedBack.known && changedBack.version==3;
                same.begin();break; // Simulate death after begin, before an acknowledgement.
            }
            case "pending": {
                OriginalSlots m=new OriginalSlots(root);
                OriginalSlots.Plan retry=prepare(m,0,B);
                assert !retry.known && retry.version==2 && retry.id==IDS[0];denied(retry::recheck);
                denied(()->m.prepare(IP,MAC,NAMES[0],2,A,FACTORY));
                denied(()->m.prepare(IP,OTHER_MAC,NAMES[1],1,A,FACTORY));
                denied(()->m.prepare(OTHER_IP,MAC,NAMES[1],1,A,FACTORY));
                OriginalSlots.Plan other=prepare(m,1,A);other.begin();other.complete();
                denied(retry::begin); // intervening write invalidates preflight
                denied(()->m.prepare(IP,MAC,NAMES[0],2,A,FACTORY)); // earlier digest retained
                assert !prepare(m,0,B).known && prepare(m,1,A).known;
                OriginalSlots.Plan late=prepare(m,0,B);late.begin();
                OriginalSlots.Plan newer=prepare(m,0,B);newer.begin();denied(late::complete);
                newer.reserveCache();denied(newer::complete);
                assert m.prepare(OTHER_IP,OTHER_MAC,NAMES[0],1,A,FACTORY).known; break;
            }
            case "unverified": {
                OriginalSlots m=new OriginalSlots(root);
                OriginalSlots.Plan retry=prepare(m,0,B);
                assert !retry.known && retry.version==2 && retry.id==IDS[0];denied(retry::recheck);
                denied(()->m.prepare(IP,MAC,NAMES[0],2,A,FACTORY));
                assert prepare(m,1,A).known;
                retry.begin();retry.complete();assert prepare(m,0,B).known;break;
            }
            case "damage": damage(new File(root,"damage"));break;
            case "exhaust": exhaust(new File(root,"exhaust"));break;
            case "compete": compete(new File(root,"compete"));break;
            case "inventory": inventory(new File(root,"inventory"));break;
            default: throw new AssertionError(args[1]);
        }
    }
}
