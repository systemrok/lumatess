package local.lumatess.preview;

import java.io.IOException;
import java.net.Inet4Address;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.concurrent.TimeUnit;

/** One explicit rename on selected Wi-Fi. The preflight and write share one stream. */
final class TittleRename {
    interface Open {ModeSocket open(long end)throws IOException;}
    private static final byte[] INFO={0x70,3,13,10}, ACK={0,0,13,10};

    private static TittleStatus.Reply verify(ModeSocket socket,Inet4Address ip,String mac,String name,String firmware,
                                              long end,CachedModes.Guard current)throws IOException {
        byte[] status=socket.exchangeExact(TittlePackets.status(),29,end,current);
        TittleStatus.Reply fresh=TittleStatus.parse(status);
        if(!firmware.equals(fresh.firmware) || !fresh.name.equals(name))throw new IOException("Status mismatch.");
        byte[] text=fresh.name.getBytes(StandardCharsets.UTF_8);
        for(int i=6+text.length;i<27;i++)if(status[i]!=0)throw new IOException("Invalid status padding.");
        // Match the complete fresh 70 03 response including all six MAC and four IP bytes.
        ByteBuffer expected=ByteBuffer.allocate(15+text.length);
        expected.put((byte)0x70).put((byte)3).put(text).put((byte)0);
        for(String octet:mac.split(":"))expected.put((byte)Integer.parseInt(octet,16));
        expected.put(ip.getAddress()).put((byte)13).put((byte)10);
        byte[] info=socket.exchangeExact(INFO,expected.capacity(),end,current);
        if(!Arrays.equals(info,expected.array()))throw new IOException("Identity mismatch.");
        TittleStatus.noteIdentityReply(ip);
        return fresh;
    }

    static final class Result {
        final TittleStatus.Reply device;
        final String ack;
        Result(TittleStatus.Reply device,String ack){this.device=device;this.ack=ack;}
    }
    private static void waitUntil(long until,CachedModes.Guard guard)throws IOException {
        try{
            for(long ns;(ns=until-System.nanoTime())>0;)TimeUnit.NANOSECONDS.sleep(ns);
        }catch(InterruptedException e){Thread.currentThread().interrupt();throw new IOException("Rename interrupted.");}
        guard.check();
    }
    static Result send(Inet4Address ip,String mac,String name,TittleStatus.Reply selected,
                                   CachedModes.Guard current,Open open)throws IOException {
        if(name==null || !name.matches("[ -~]{1,20}") || name.startsWith(" ") || name.endsWith(" "))
            throw new IOException("Use 1 to 20 printable ASCII characters, without leading or trailing spaces. Rename not sent.");
        if(ip==null || !ip.isSiteLocalAddress() || !NeighborProof.mac(mac) || !mac.equals(mac.toLowerCase(java.util.Locale.ROOT))
                || selected==null || !("2.5".equals(selected.firmware) || "2.10".equals(selected.firmware)))
            throw new IOException("Select a Tittle with a known MAC and firmware 2.5 or 2.10. Rename not sent.");
        long end=System.nanoTime()+TimeUnit.SECONDS.toNanos(10);
        String receipt="not-needed";
        long verifyAfter=0;
        byte[] text=name.getBytes(StandardCharsets.US_ASCII);
        byte[] packet=ByteBuffer.allocate(5+text.length).put((byte)0x70).put((byte)2).put(text)
            .put((byte)0).put((byte)13).put((byte)10).array();
        CachedModes.Guard guard=()->{
            current.check();
            if(end-System.nanoTime()<=0)throw new IOException("Rename deadline expired.");
        };
        boolean[] attempted={false};
        try{
            guard.check();
            try(ModeSocket socket=open.open(end)){
                TittleStatus.Reply prior=verify(socket,ip,mac,selected.name,selected.firmware,end,guard);
                if(name.equals(prior.name)){
                    // Nothing changed: don't follow device info with another immediate status query.
                    guard.check();return new Result(prior,"not-needed");
                }else{
                    // Device-info can leave the Tittle busy after the TCP response.
                    waitUntil(System.nanoTime()+TimeUnit.SECONDS.toNanos(2),guard);
                    long now=System.nanoTime();
                    if(end-now<TimeUnit.MILLISECONDS.toNanos(3700))throw new IOException("No time for verification.");
                    verifyAfter=now+TimeUnit.MILLISECONDS.toNanos(1700);
                    try{
                        byte[] ack=socket.exchangeExact(packet,4,now+TimeUnit.SECONDS.toNanos(1),()->{guard.check();attempted[0]=true;});
                        if(!Arrays.equals(ack,ACK))throw new IOException("Unexpected rename acknowledgement.");
                        receipt="received";
                    }catch(ModeSocket.NoReply silent){
                        if(!attempted[0])throw silent;
                        receipt="missing";
                    }
                }
            }
            // Every actual write needs an independent read, including a silent write.
            waitUntil(verifyAfter,guard);
            try(ModeSocket socket=open.open(end)){
                TittleStatus.Reply result=verify(socket,ip,mac,name,selected.firmware,end,guard);
                guard.check();
                return new Result(result,receipt);
            }
        }catch(IOException|RuntimeException failure){
            throw new IOException(attempted[0]
                ? "Rename unconfirmed. Check the Tittle before trying again. No retry sent."
                : "Could not verify the selected Tittle, its name and firmware (2.5 or 2.10). Rename not sent.",failure);
        }
    }
}
