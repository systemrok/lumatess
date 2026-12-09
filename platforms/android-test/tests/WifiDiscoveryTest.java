package local.lumatess.preview;

import java.net.InetAddress;
import java.util.Arrays;

/** JVM-only protocol fixtures. No DNS, sockets, Android runtime or device. */
public final class WifiDiscoveryTest {
    // Synthetic device-info frame using the protocol fixture layout, NOT a status reply.
    static final byte[] INFO = hex("70045370696e2d52000200000000610a5800610d0a");
    static byte[] hex(String s) {
        byte[] b = new byte[s.length()/2];
        for (int i=0; i<b.length; i++) b[i]=(byte)Integer.parseInt(s.substring(i*2,i*2+2),16);
        return b;
    }
    static void check(boolean ok,String why) { if (!ok) throw new AssertionError(why); }
    public static void main(String[] args) throws Exception {
        InetAddress me = TittleStatus.privateIP("10.88.0.50"), peer = TittleStatus.privateIP("10.88.0.97");
        check(Arrays.equals(DiscoveryScan.request(me),hex("70040a5800320d0a")),"scan request");
        check(DiscoveryScan.valid(INFO,INFO.length,peer),"fixture info");
        check("02:00:00:00:00:61".equals(DiscoveryScan.mac(INFO,INFO.length,peer)),"MAC comes from validated identity frame");
        check(DiscoveryScan.mac(INFO,INFO.length,me).isEmpty(),"never use another sender's MAC");
        check(!DiscoveryScan.valid(INFO,INFO.length,me),"payload cannot nominate a different host");
        for (int i : new int[]{0,1,8,19,20}) {
            byte[] bad=INFO.clone(); bad[i]=(byte)255;
            check(!DiscoveryScan.valid(bad,bad.length,peer),"malformed info at "+i);
        }
        check(!DiscoveryScan.valid(INFO,INFO.length-1,peer),"truncated");
        check(!DiscoveryScan.valid(Arrays.copyOf(INFO,INFO.length+1),INFO.length+1,peer),"surplus bytes");
        exerciseScan();
        inventory();
        System.out.println("PASS: discovery wire fixtures, callbacks, cancellation, route loss, caps and cleanup (no sockets)");
    }
    static final class Fake extends DiscoveryScan.Transport {
        long now;
        int sent, arrived, closed, callbackClosed;
        boolean broken, routed=true, stall, flood, distinct, silent, failOpen, failSend, failPoll, failRead;
        final InetAddress local = TittleStatus.privateIP("10.88.0.50");
        Fake() throws Exception {}
        int opens; Runnable opening=()->{};
        void prepare() throws java.io.IOException { opens++; opening.run(); if (failOpen) throw new java.io.IOException("port busy"); }
        boolean direct(InetAddress ip) { return routed; }
        void verify() throws java.io.IOException { if (broken) throw new java.io.IOException("lost Wi-Fi"); }
        void broadcast(byte[] packet) throws java.io.IOException { check(Arrays.equals(packet,hex("70040a5800320d0a")),"sole outbound packet"); sent++; if (failSend) throw new java.io.IOException("send failed"); }
        DiscoveryScan.Callback next(int wait) throws java.io.IOException {
            check(wait>0 && wait<=100,"bounded polling"); now+=wait;
            if (failPoll) throw new java.io.IOException("listener failure");
            if (silent || (!flood && arrived==5)) return null;
            final int i=arrived++;
            byte[] bytes = INFO.clone();
            InetAddress sender=TittleStatus.privateIP("10.88.0.97");
            if(distinct) { bytes[bytes.length-3]=(byte)(100+i); sender=InetAddress.getByAddress(Arrays.copyOfRange(bytes,bytes.length-6,bytes.length-2)); }
            else if (i==0) bytes[0]=0x60;
            else if (i==1) sender=local;
            else if (i==2) sender=TittleStatus.privateIP("10.88.1.97");
            System.arraycopy(sender.getAddress(),0,bytes,bytes.length-6,4);
            final InetAddress from=sender;
            return new DiscoveryScan.Callback(from) {
                int offset;
                int read(byte[] dst,int n,int wait) throws java.io.IOException {
                    if (failRead && i==3) throw new java.io.IOException("peer reset");
                    if (stall) { now+=wait; return 0; }
                    if(offset==bytes.length) return -1;
                    int count=Math.min(3,bytes.length-offset);
                    System.arraycopy(bytes,offset,dst,n,count); offset+=count; return count;
                }
                public void close() { callbackClosed++; }
            };
        }
        public void close() { closed++; }
        java.util.List<String> scan(java.util.function.BooleanSupplier cancel) throws java.io.IOException {
            return DiscoveryScan.run(this,local,24,cancel,()->now,now+5000);
        }
    }
    interface Attempt { void go() throws Exception; }
    static void refused(Attempt go) throws Exception {
        try { go.go(); } catch(java.io.IOException expected) { return; }
        throw new AssertionError("expected refusal");
    }
    static void inventory() throws Exception {
        for(int n=0;n<6;n++){
            final int scenario=n;Fake io=new Fake();if(n==4){io.flood=true;io.distinct=true;}
            java.util.Map<String,String[]> details=new java.util.HashMap<>();java.util.Map<String,String> versions=new java.util.HashMap<>();
            final int[] reads={0};final boolean[] cancelled={false};
            DiscoveryScan.StatusReader read=(ip,budget)->{
                check(io.closed==1 && details.containsKey(ip.getHostAddress()),"only deduplicated validated peers after broadcast");
                check(budget>0 && budget<=1000,"per-peer timeout");reads[0]++;
                if(scenario==1)return INFO; // invalid as status
                if(scenario==2)throw new java.io.IOException("no status");
                if(scenario==3)cancelled[0]=true;
                if(scenario==5)io.broken=true;
                if(scenario==4){io.now+=budget;throw new java.io.IOException("timed out");}
                return hex("6008090001015370696e2d520000000000000000000000000000000d0a");
            };
            try{
                java.util.List<String> ips=DiscoveryScan.inventory(io,io.local,24,()->cancelled[0],()->io.now,5000,details,versions,read);
                check(!ips.isEmpty() && n!=3 && n!=5,"no cancelled or changed-network results");
            }catch(java.io.IOException e){if(n!=3 && n!=5)throw e;}
            if(n==0)check("8.9".equals(versions.get("10.88.0.97")),"scan must return actual firmware without selecting");
            else check(versions.isEmpty(),"never invent firmware or use a late read");
            check(n==4?(reads[0]>0 && reads[0]<DiscoveryScan.MAX_RESULTS && io.now<=7600):reads[0]==1,"bounded deduplicated status attempts");
        }
    }
    static void exerciseScan() throws Exception {
        Fake mixed=new Fake(); check(mixed.scan(()->false).equals(Arrays.asList("10.88.0.97")),"only valid deduplicated sender");
        check(mixed.sent==1 && mixed.closed==1 && mixed.callbackClosed==5,"single request and cleanup");
        Fake before=new Fake(); refused(()->before.scan(()->true)); check(before.sent==0 && before.closed==1,"pre-cancel");
        Fake setup=new Fake(); refused(()->setup.scan(()->setup.opens>0)); check(setup.sent==0 && setup.closed==1,"cancelled after open, before send");
        Fake late=new Fake(); late.opening=()->late.now+=5000; refused(()->late.scan(()->false)); check(late.sent==0 && late.closed==1,"no broadcast after deadline");
        Fake change=new Fake(); change.opening=()->change.broken=true; refused(()->change.scan(()->false)); check(change.sent==0 && change.closed==1,"network changed before send");
        Fake during=new Fake(); during.stall=true; refused(()->during.scan(()->during.now>=450));
        check(during.now<=550 && during.closed==1 && during.callbackClosed==during.arrived,"cancel during callback");
        Fake lost=new Fake(); refused(()->lost.scan(()->{ lost.broken=lost.arrived>0; return false; }));
        check(lost.closed==1 && lost.callbackClosed==lost.arrived,"route loss cleanup, no fallback");
        Fake gateway=new Fake(); gateway.routed=false; check(gateway.scan(()->false).isEmpty(),"gateway peers rejected");
        Fake empty=new Fake(); empty.silent=true; check(empty.scan(()->false).isEmpty() && empty.now==5000,"idle deadline");
        Fake slow=new Fake(); slow.stall=true; check(slow.scan(()->false).isEmpty() && slow.callbackClosed==5 && slow.now==5000,"per-callback timeout, no partial results");
        Fake reset=new Fake(); reset.failRead=true; check(reset.scan(()->false).size()==1 && reset.callbackClosed==5,"reset peer isolated from next reply");
        for (int error=0;error<3;error++) {
            Fake fail=new Fake(); fail.failOpen=error==0; fail.failSend=error==1; fail.failPoll=error==2;
            refused(()->fail.scan(()->false)); check(fail.closed==1 && fail.opens==1 && fail.sent==(error==0?0:1),"no fallback and cleanup on failure "+error);
        }
        Fake flood=new Fake(); flood.flood=true; check(flood.scan(()->false).size()==1 && flood.arrived==DiscoveryScan.MAX_CALLBACKS,"callback cap");
        Fake many=new Fake(); many.flood=true; many.distinct=true;
        check(many.scan(()->false).size()==DiscoveryScan.MAX_RESULTS && many.arrived==many.callbackClosed,"result cap");
        for (String bad:new String[]{"10.88.0.0","10.88.0.255"}) refused(()->DiscoveryScan.broadcastAddress(TittleStatus.privateIP(bad),24));
        refused(()->DiscoveryScan.broadcastAddress(TittleStatus.privateIP("192.168.5.3"),8));
        check(DiscoveryScan.broadcastAddress(TittleStatus.privateIP("192.168.1.30"),26).getHostAddress().equals("192.168.1.63"),"directed broadcast");
    }
}
