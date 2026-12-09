package local.lumatess.preview;

import java.io.Closeable;
import java.io.IOException;
import java.io.InterruptedIOException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.function.BooleanSupplier;
import java.util.function.LongSupplier;

/** Bounded, read-only discovery protocol from src/tittle-protocol.js. */
final class DiscoveryScan {
    private DiscoveryScan() {}
    static final int MAX_FRAME = 256, MAX_CALLBACKS = 32, MAX_RESULTS = 16;
    static final int BUDGET_MS = 5000, POLL_MS = 100, CALLBACK_MS = 500;

    static InetAddress broadcastAddress(InetAddress local,int prefix) throws IOException {
        if (!(local instanceof Inet4Address) || !local.isSiteLocalAddress()) throw new IOException("Private Wi-Fi IPv4 required.");
        int ip = ByteBuffer.wrap(local.getAddress()).getInt();
        int minPrefix = (ip >>> 24) == 10 ? 8 : (ip >>> 24) == 172 ? 12 : 16;
        if (prefix < minPrefix || prefix > 30) throw new IOException("Wi-Fi subnet is not a private broadcast LAN.");
        int hosts = -1 >>> prefix;
        if ((ip & hosts) == 0 || (ip & hosts) == hosts) throw new IOException("Invalid Wi-Fi host address.");
        return InetAddress.getByAddress(ByteBuffer.allocate(4).putInt(ip | hosts).array());
    }
    abstract static class Callback implements Closeable {
        final InetAddress sender;
        Callback(InetAddress sender) { this.sender = sender; }
        // -1 end of datagram / TCP EOF; 0 poll timeout; positive bytes appended at offset.
        abstract int read(byte[] buffer,int offset,int timeout) throws IOException;
    }
    abstract static class Transport implements Closeable {
        abstract void prepare() throws IOException;
        abstract void verify() throws IOException;
        abstract boolean direct(InetAddress addr);
        abstract void broadcast(byte[] packet) throws IOException;
        abstract Callback next(int timeout) throws IOException;
    }
    static void checkCancelled(BooleanSupplier cancel) throws InterruptedIOException {
        if (cancel.getAsBoolean() || Thread.currentThread().isInterrupted()) throw new InterruptedIOException("Discovery cancelled.");
    }
    private static int waitMs(long deadline,LongSupplier clock) {
        return (int)Math.max(0,Math.min(POLL_MS,deadline-clock.getAsLong()));
    }
    static List<String> run(Transport owner,InetAddress local,int prefix,BooleanSupplier cancel,LongSupplier clock,long deadline) throws IOException {
        return run(owner,local,prefix,cancel,clock,deadline,new java.util.HashMap<>());
    }
    static List<String> run(Transport owner,InetAddress local,int prefix,BooleanSupplier cancel,LongSupplier clock,long deadline,java.util.Map<String,String[]> details) throws IOException {
        java.util.Set<String> conflicts = new java.util.HashSet<>();
        Set<InetAddress> hits = new LinkedHashSet<>();
        try (Transport io = owner) {
            checkCancelled(cancel);
            io.prepare();
            io.verify();
            checkCancelled(cancel);
            if (waitMs(deadline,clock)==0) throw new IOException("Discovery setup timed out.");
            io.broadcast(request(local));
            byte[] buffer = new byte[MAX_FRAME+1]; // detect oversized UDP datagrams and TCP streams
            int count = 0, wait;
            while (count < MAX_CALLBACKS && hits.size() < MAX_RESULTS && (wait=waitMs(deadline,clock))>0) {
                checkCancelled(cancel);
                try (Callback cb = io.next(wait)) {
                    if (cb == null) continue;
                    count++;
                    if (!TittleStatus.peer(local,prefix,cb.sender)) continue;
                    io.verify();
                    if (!io.direct(cb.sender)) continue;
                    long end = Math.min(deadline,clock.getAsLong()+CALLBACK_MS);
                    int n=0;
                    while (n<=MAX_FRAME && (wait=waitMs(end,clock))>0) {
                        checkCancelled(cancel);
                        int read;
                        try { read=cb.read(buffer,n,wait); }
                        catch (IOException badCallback) { break; } // a reset peer cannot spoil other replies
                        if (read<0) {
                            if (waitMs(end,clock)>0 && valid(buffer,n,cb.sender)) {
                                String ip=cb.sender.getHostAddress(), mac=mac(buffer,n,cb.sender);
                                if(mac.isEmpty() || conflicts.contains(ip))break;
                                String[] prior=details.get(ip);
                                if(prior!=null && !prior[1].equals(mac)){details.remove(ip);hits.remove(cb.sender);conflicts.add(ip);break;}
                                hits.add(cb.sender);details.put(ip,new String[]{new String(buffer,2,n-15,StandardCharsets.UTF_8),mac});
                            }
                            break;
                        }
                        n+=read;
                    }
                }
            }
            checkCancelled(cancel);
            io.verify();
            List<String> result = new ArrayList<>();
            for (InetAddress hit : hits) if (io.direct(hit)) result.add(hit.getHostAddress());
            checkCancelled(cancel);
            return result;
        }
    }
    interface StatusReader {byte[] status(Inet4Address ip,int budgetMs)throws IOException;}
    static List<String> inventory(Transport io,InetAddress local,int prefix,BooleanSupplier cancel,LongSupplier clock,long deadline,
                                  java.util.Map<String,String[]> details,java.util.Map<String,String> versions,StatusReader reader)throws IOException {
        List<String> peers=run(io,local,prefix,cancel,clock,deadline,details);
        // Broadcast listeners are closed. Only probe the verified, deduplicated hits
        // on the original link; a silent peer must not hide its inventory row.
        long end=clock.getAsLong()+2500;
        for(String peer:peers){
            checkCancelled(cancel);io.verify();
            Inet4Address ip=TittleStatus.privateIP(peer);
            if(!io.direct(ip))throw new IOException("Wi-Fi route changed during discovery.");
            long now=clock.getAsLong();int budget=(int)Math.min(900,end-now);
            if(budget<=0)break;
            TittleStatus.Reply status=null;
            try{status=TittleStatus.parse(reader.status(ip,budget));}catch(IOException unavailable){/* optional metadata */}
            checkCancelled(cancel);io.verify();
            if(!io.direct(ip))throw new IOException("Wi-Fi route changed during discovery.");
            if(status!=null && clock.getAsLong()<now+budget)versions.put(peer,status.firmware);
        }
        checkCancelled(cancel);return peers;
    }
    static byte[] request(InetAddress local) {
        byte[] ip = local.getAddress();
        return new byte[]{0x70,4,ip[0],ip[1],ip[2],ip[3],13,10};
    }
    static String mac(byte[] frame,int n,InetAddress sender){
        if(!valid(frame,n,sender) || (frame[n-12]&1)!=0)return "";
        StringBuilder out=new StringBuilder();int nonzero=0;
        for(int i=n-12;i<n-6;i++){int b=frame[i]&255;nonzero|=b;if(out.length()>0)out.append(':');out.append(String.format(java.util.Locale.ROOT,"%02x",b));}
        return nonzero==0?"":out.toString();
    }
    static boolean valid(byte[] frame,int n,InetAddress sender) {
        if (!(sender instanceof Inet4Address) || n < 16 || n > MAX_FRAME || n > frame.length
                || frame[0] != 0x70 || frame[1] != 4 || frame[n-2] != 13 || frame[n-1] != 10) return false;
        // Header, nonempty UTF-8 name, NUL, six MAC bytes, four IPv4 bytes, CRLF.
        int zero = n - 13;
        if (frame[zero] != 0) return false;
        try {
            String name = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(frame,2,zero-2)).toString();
            if (name.trim().isEmpty() || name.codePoints().anyMatch(Character::isISOControl)) return false;
        } catch (CharacterCodingException badName) { return false; }
        byte[] ip = sender.getAddress();
        for (int i=0; i<4; i++) if (frame[n-6+i] != ip[i]) return false;
        return true;
    }
}
