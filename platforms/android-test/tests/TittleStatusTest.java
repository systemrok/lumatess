package local.lumatess.preview;

import java.io.*;
import java.net.*;
import java.util.Arrays;
import java.util.concurrent.*;

/** Offline JVM harness. Its only sockets are bound to numeric IPv4 loopback. */
public final class TittleStatusTest {
    // Captured reply from test/protocol.test.js and shorter accepted studio-device-play fixture.
    static final byte[] LONG = hex("60020a0001015370696e2d520000000000000000000000000000000d0a");
    static final byte[] SHORT = hex("60020a0001015370696e2d52000000000000000000000000000d0a");
    static byte[] hex(String s) {
        byte[] r = new byte[s.length()/2];
        for (int i=0; i<r.length; i++) r[i]=(byte)Integer.parseInt(s.substring(i*2,i*2+2),16);
        return r;
    }
    static void check(boolean ok, String what) { if (!ok) throw new AssertionError(what); }
    static void verify(TittleStatus.Reply r) {
        check("2.10".equals(r.firmware) && "Spin-R".equals(r.name), "status fields");
    }
    interface Action { void run() throws Exception; }
    static void refused(Action action) throws Exception {
        try { action.run(); } catch (IOException expected) { return; }
        throw new AssertionError("Expected refusal");
    }
    static void parser() throws Exception {
        verify(TittleStatus.parse(SHORT)); verify(TittleStatus.parse(LONG));
        check(TittleStatus.parse(SHORT).storageUsedTenthsMiB == null, "unknown short layout");
        for (int[] row : new int[][]{{0,0,0},{1,1,11},{4,2,42},{15,8,158},{16,0,160},{16,1,-1},{4,10,-1},{255,0,-1}}) {
            byte[] frame=LONG.clone(); frame[4]=(byte)row[0]; frame[5]=(byte)row[1];
            Integer used=TittleStatus.parse(frame).storageUsedTenthsMiB;
            check(row[2]<0 ? used==null : Integer.valueOf(row[2]).equals(used), "optional 2.10 usage");
        }
        byte[] older=LONG.clone(); older[2]=5;
        check(TittleStatus.parse(older).storageUsedTenthsMiB==null,"never infer 2.5 storage");
        for (byte[] bad : new byte[][] {hex("6001000d0a"), hex("000010000d0a"),
                hex("70045370696e2d52000200000000610a5800610d0a"), new byte[0],
                Arrays.copyOf(LONG,30), Arrays.copyOf(LONG,28)}) refused(() -> TittleStatus.parse(bad));
        for (int i : new int[]{0,6,27,28}) {
            byte[] bad=LONG.clone(); bad[i]=0; refused(() -> TittleStatus.parse(bad));
        }
        byte[] noNul=LONG.clone(); Arrays.fill(noNul,6,27,(byte)'x'); refused(() -> TittleStatus.parse(noNul));
        byte[] invalid=LONG.clone(); invalid[6]=(byte)0xff; refused(() -> TittleStatus.parse(invalid));
    }
    static void addresses() throws Exception {
        for (String good : new String[]{"10.0.1.255","172.16.0.1","172.31.255.253","192.168.1.2"})
            check(TittleStatus.privateIP(good).getHostAddress().equals(good), "numeric target");
        for (String bad : new String[]{""," 10.0.0.1","10.0.1.01","10.0.0.256","172.15.0.1","172.32.0.1",
                "192.169.0.1","100.64.0.1","8.8.8.8","localhost","127.0.0.1","169.254.0.1","224.0.0.1","255.255.255.255","::1","10.0.0.1:9999"})
            refused(() -> TittleStatus.privateIP(bad));
        InetAddress me=TittleStatus.privateIP("192.168.9.197");
        for(String bad:new String[]{"192.168.9.197","192.168.9.128","192.168.9.255","192.168.9.1","192.168.8.254"})
            check(!TittleStatus.peer(me,25,TittleStatus.privateIP(bad)),"nonpeer: "+bad);
        check(TittleStatus.peer(me,25,TittleStatus.privateIP("192.168.9.254")),"on-link /25");
        check(!TittleStatus.peer(me,0,TittleStatus.privateIP("10.0.0.1")),"default prefix");
    }
    interface Responder { void send(Socket peer) throws Exception; }
    static void exchange(Responder response, boolean success, int budget) throws Exception {
        InetAddress loop=InetAddress.getByAddress(new byte[]{127,0,0,1});
        try(ServerSocket server=new ServerSocket(0,1,loop); Socket client=new Socket()) {
            server.setSoTimeout(2000);
            FutureTask<Void> task=new FutureTask<>(() -> {
                try(Socket peer=server.accept()) {
                    peer.setSoTimeout(2000); byte[] got=new byte[5];
                    new DataInputStream(peer.getInputStream()).readFully(got);
                    check(Arrays.equals(got,hex("6001000d0a")),"only status command");
                    response.send(peer);
                    check(peer.getInputStream().read()==-1,"unexpected extra command");
                } return null;
            });
            Thread t=new Thread(task); t.setDaemon(true); t.start();
            client.connect(new InetSocketAddress(loop,server.getLocalPort()),1000);
            long deadline=System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(budget);
            try {
                if(success) verify(TittleStatus.exchange(client,deadline));
                else refused(() -> TittleStatus.exchange(client,deadline));
            } finally { client.close(); }
            task.get(3,TimeUnit.SECONDS);
        }
    }
    public static void main(String[] args) throws Exception {
        parser(); addresses();
        TittleStatus.RouteChoice route = new TittleStatus.RouteChoice();
        route.add(0,false); check(!route.onLink(),"default route is insufficient");
        route.add(24,true); check(route.onLink(),"direct Wi-Fi route");
        route.add(25,false); check(!route.onLink(),"more specific gateway wins");
        route.add(25,true); check(!route.onLink(),"mixed equal routes are ambiguous");
        route.add(32,true); check(route.onLink(),"specific direct route");
        exchange(p -> { p.getOutputStream().write(LONG,0,3); Thread.sleep(20); p.getOutputStream().write(LONG,3,LONG.length-3); },true,1000);
        exchange(p -> p.getOutputStream().write(SHORT),true,1000);
        exchange(p -> {p.getOutputStream().write(hex("000010000d0a"));p.shutdownOutput();},false,1000);
        exchange(p -> { byte[] tooLong=Arrays.copyOf(LONG,80); tooLong[27]=0; p.getOutputStream().write(tooLong); },false,1000);
        exchange(p -> {p.getOutputStream().write(LONG,0,24);p.shutdownOutput();},false,1000);
        exchange(p -> Thread.sleep(300),false,100);
        System.out.println("PASS: status frames, private/on-link IPv4 policy, loopback responders (2 success, 4 failure)");
    }
}
