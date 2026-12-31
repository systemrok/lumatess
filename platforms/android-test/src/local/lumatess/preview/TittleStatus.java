package local.lumatess.preview;

import java.io.IOException;
import java.io.InputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.TimeUnit;

/** The whole wire vocabulary of this preview. No discovery, fallback probe or control commands. */
final class TittleStatus {
    private TittleStatus() {}
    static final int PORT = 9999;
    static final int BUDGET_MS = 3500;

    // Timing only. Never substitute these ephemeral addresses for a fresh identity check.
    private static final Map<InetAddress,Long> statusAfter=new HashMap<>();
    static synchronized void noteIdentityReply(InetAddress peer){
        long now=System.nanoTime();
        statusAfter.values().removeIf(until->until-now<=0);
        statusAfter.put(peer,now+TimeUnit.MILLISECONDS.toNanos(250));
    }
    static void awaitStatus(InetAddress peer,long deadline)throws IOException {
        for(;;){
            long delay;
            synchronized(TittleStatus.class){
                Long until=statusAfter.get(peer);
                if(until==null)return;
                delay=until-System.nanoTime();
                if(delay<=0){statusAfter.remove(peer);return;}
                if(until-deadline>=0)throw new SocketTimeoutException("Status check timed out.");
            }
            // Do not block another Tittle or sleep beyond the existing deadline.
            try{TimeUnit.NANOSECONDS.sleep(delay);}
            catch(InterruptedException interrupted){
                Thread.currentThread().interrupt();throw new IOException("Status check interrupted.");
            }
            remaining(deadline);
        }
    }
    static final class Reply {
        final String firmware, name;
        final Integer storageUsedTenthsMiB;
        private Reply(String firmware, String name, Integer used) {
            this.firmware = firmware; this.name = name; this.storageUsedTenthsMiB = used;
        }
    }
    private static IOException invalid() { return new IOException("Not a supported Tittle status reply."); }

    // src/studio-device-play.js accepts the documented 27-byte and observed 29-byte layouts.
    // Unlike device-info, neither status layout supplies a MAC. Do not infer one from opaque bytes.
    static Reply parse(byte[] frame) throws IOException {
        int n = frame.length;
        if ((n != 27 && n != 29) || frame[0] != 0x60 || frame[n-2] != 13 || frame[n-1] != 10) throw invalid();
        int end = 6;
        while (end < n-2 && frame[end] != 0) end++;
        if (end == 6 || end == n-2) throw invalid();
        String name = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(frame, 6, end-6)).toString();
        for (int i=0; i<name.length();) {
            int c = name.codePointAt(i);
            if (Character.isISOControl(c) || Character.getType(c) == Character.FORMAT || c == 0x2028 || c == 0x2029) throw invalid();
            i += Character.charCount(c);
        }
        if (name.trim().isEmpty()) throw invalid();
        String firmware = (frame[1] & 255) + "." + (frame[2] & 255);
        // Advisory only. A malformed reading must not invalidate the status itself.
        int digit = frame[5] & 255;
        int used = (frame[4] & 255) * 10 + digit;
        boolean hasUsage = n == 29 && "2.10".equals(firmware) && digit < 10 && used <= 160;
        return new Reply(firmware, name, hasUsage ? used : null);
    }

    static Inet4Address privateIP(String text) throws IOException {
        IOException error = new IOException("Enter a private IPv4 address in dotted-decimal form.");
        if (text == null || text.length() > 15) throw error;
        String[] parts = text.split("\\.", -1);
        if (parts.length != 4) throw error;
        byte[] raw = new byte[4];
        for (int i=0; i<4; i++) {
            if (!parts[i].matches("0|[1-9][0-9]{0,2}")) throw error;
            int value = Integer.parseInt(parts[i]);
            if (value > 255) throw error;
            raw[i] = (byte)value;
        }
        Inet4Address address = (Inet4Address)InetAddress.getByAddress(raw); // never DNS
        if (!address.isSiteLocalAddress()) throw error; // RFC 1918 for Inet4Address
        return address;
    }

    static boolean peer(InetAddress local, int prefix, InetAddress target) {
        if (!(local instanceof Inet4Address) || !(target instanceof Inet4Address) || !local.isSiteLocalAddress()
                || !target.isSiteLocalAddress() || local.equals(target) || prefix < 1 || prefix > 30) return false;
        int a = ByteBuffer.wrap(local.getAddress()).getInt(), b = ByteBuffer.wrap(target.getAddress()).getInt();
        int hostMask = -1 >>> prefix;
        return ((a ^ b) & ~hostMask) == 0 && (b & hostMask) != 0 && (b & hostMask) != hostMask;
    }

    /** Consider only routes matching the target. Every best-prefix match must be direct. */
    static final class RouteChoice {
        private int best = -1;
        private boolean direct;
        void add(int prefix, boolean onLink) {
            if (prefix > best) { best = prefix; direct = onLink; }
            else if (prefix == best) direct &= onLink;
        }
        boolean onLink() { return best > 0 && direct; }
    }

    static int remaining(long deadline) throws SocketTimeoutException {
        long ns = deadline - System.nanoTime();
        if (ns <= 0) throw new SocketTimeoutException("Status check timed out.");
        return (int)Math.min(BUDGET_MS, 1 + TimeUnit.NANOSECONDS.toMillis(ns));
    }

    /** Caller owns a connected, explicitly network-bound socket. Budget covers fragmented reads together. */
    static Reply exchange(Socket socket, long deadline) throws IOException {
        remaining(deadline);
        socket.getOutputStream().write(new byte[]{0x60,1,0,13,10});
        InputStream input = socket.getInputStream();
        byte[] buffer = new byte[30]; // one byte beyond longest supported frame
        int n = 0;
        while (true) {
            socket.setSoTimeout(remaining(deadline));
            int count = input.read(buffer,n,buffer.length-n);
            if (count < 0) throw invalid();
            n += count;
            remaining(deadline);
            if (n > 29 || (n > 0 && buffer[0] != 0x60)) throw invalid();
            if ((n == 27 || n == 29) && buffer[n-2] == 13 && buffer[n-1] == 10) return parse(Arrays.copyOf(buffer,n));
            if (n == 29) throw invalid();
        }
    }
}
