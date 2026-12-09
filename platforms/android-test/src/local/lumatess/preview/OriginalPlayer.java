package local.lumatess.preview;

import java.io.IOException;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

/** Stock 0x20 selection / 0x24 binary upload, one connection per packet. Only a
 * verified packaged Original and a device-specific slot receipt can reach the wire. */
final class OriginalPlayer {
    interface AddressProof {String lookup(long end)throws IOException;}
    interface Connector {Socket open(long end)throws IOException;}
    static final class Failure extends IOException {
        final String code;final int status;
        Failure(String c,int s,String message){super(message);code=c;status=s;}
    }
    static final class Result {
        final String outcome;final int uploadPackets,uploadBytes;
        Result(int packets,int bytes){uploadPackets=packets;uploadBytes=bytes;outcome=packets==0?"selected-cached":"uploaded";}
    }
    private static void time(long end)throws Failure{
        if(System.nanoTime()-end>=0)throw new Failure("timeout",504,"Original playback deadline exceeded. No retry.");
    }
    private static String address(String observed,String prior,String expected)throws Failure{
        if(observed==null || !observed.matches("(?i)(?:[0-9a-f]{2}:){5}[0-9a-f]{2}") || (Integer.parseInt(observed.substring(0,2),16)&1)!=0
            || observed.equals("00:00:00:00:00:00") || observed.equals("02:00:00:00:00:00")
            || (prior!=null && !prior.isEmpty() && !observed.equalsIgnoreCase(prior))
            || (expected!=null && !expected.isEmpty() && !observed.equalsIgnoreCase(expected)))
            throw new Failure("cube_identity",409,"Cannot verify this Tittle’s address. Open Settings → Probe and select. No retry.");
        return observed;
    }
    private static long step(long cutoff,int ms)throws Failure{
        time(cutoff);return Math.min(cutoff,System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(ms));
    }
    private static byte[] exchange(Connector connect,byte[] packet,long end,CachedModes.Guard beforeWrite)throws IOException{
        time(end);
        try(Socket socket=connect.open(end)){
            byte[] reply=new ModeSocket(socket).exchange(packet,end,beforeWrite);
            if(socket.getInputStream().available()!=0)throw new IOException("Unexpected trailing device data.");
            time(end);return reply;
        }catch(Failure e){throw e;}
        catch(SocketTimeoutException e){throw new Failure("timeout",504,"Timed out waiting for the Tittle. No retry.");}
        catch(IOException e){throw new Failure("device_io",502,"Could not confirm the device exchange. No retry.");}
    }
    static Result play(CachedModes.Assets assets,OriginalSlots slots,String ip,String priorMac,String expectedMac,
                       TittleStatus.Reply selected,String slug,int brightness,boolean cacheOnly,CachedModes.Guard current,
                       AddressProof proof,Connector connect,Consumer<String> progress)throws IOException{
        long cutoff=System.nanoTime()+TimeUnit.SECONDS.toNanos(60);
        if(brightness<0||brightness>255||selected==null)throw new Failure("invalid_request",400,"Invalid Original selection. Nothing sent.");
        TittleStatus.privateIP(ip);current.check();
        OriginalCatalog catalog;
        try{catalog=OriginalCatalog.load(assets,slug);}catch(IOException integrity){throw new Failure("originals_integrity",503,integrity.getMessage());}
        if((priorMac==null||priorMac.isEmpty()) && (expectedMac==null||expectedMac.isEmpty()))
            throw new Failure("cube_identity",409,"No MAC address for the selected Tittle. Use Settings → Discover, then Probe and select. Nothing sent.");
        String mac=address(proof.lookup(step(cutoff,3500)),priorMac,expectedMac);
        current.check();OriginalSlots.Plan plan=slots.prepare(ip,mac,slug,catalog.sha,catalog.factory);
        if(cacheOnly && !plan.known)throw new Failure("unverified_cache",409,"No confirmed slot for this animation. Nothing sent.");
        // The resolver and current generation are checked after connect, immediately before EVERY write.
        CachedModes.Guard identity=()->{current.check();address(proof.lookup(step(cutoff,3500)),mac,expectedMac);current.check();time(cutoff);};
        TittleStatus.Reply fresh=TittleStatus.parse(exchange(connect,TittlePackets.status(),step(cutoff,3500),identity));
        if(!fresh.name.equals(selected.name)||!fresh.firmware.equals(selected.firmware))throw new Failure("cube_identity",409,"Selected Tittle status changed. Nothing selected. Probe again.");
        byte[] selection=TittlePackets.start(plan.id,plan.version,1,255,brightness);
        byte[] ack=exchange(connect,selection,step(cutoff,3500),()->{
            identity.check();
            if(cacheOnly)plan.recheck();else plan.begin(); // Pending on disk BEFORE selection (including an unknown cache hit).
            identity.check();progress.accept("unknown"); // A partial write or lost reply is possible from here.
        });
        progress.accept("sent-unverified");identity.check();
        if(Arrays.equals(ack,TittlePackets.CACHED)){
            if(!plan.known)throw new Failure("unverified_cache",409,"Cached slot selected; contents unverified. No upload or retry.");
            if(cacheOnly)plan.recheck();else complete(plan);
            return new Result(0,0);
        }
        if(!Arrays.equals(ack,TittlePackets.NEED_DATA))throw new Failure("invalid_reply",502,"Unrecognized Original selection reply. No upload or retry.");
        if(cacheOnly)throw new Failure("data_required",409,"Animation is not cached. No upload or retry.");
        List<byte[]> packets=TittlePackets.upload(catalog.payload,false);
        // Largest allowed Original is 2328 bytes (five stock chunks). No unbounded stream or retry.
        if(packets.size()>5)throw new Failure("originals_integrity",503,"Bundled Original exceeds the packet limit.");
        for(int i=0;i<packets.size();i++){
            ack=exchange(connect,packets.get(i),step(cutoff,i+1==packets.size()?15000:3500),identity);
            if(!TittlePackets.acknowledged(ack,i,(byte)0x24))throw new Failure("invalid_reply",502,"Missing or mismatched Original packet acknowledgement. No retry.");
        }
        identity.check();complete(plan);return new Result(packets.size(),catalog.payload.length);
    }
    private static void complete(OriginalSlots.Plan p)throws Failure{
        try{p.complete();}catch(IOException unavailable){throw new Failure("receipt_failed",503,"The Tittle acknowledged the operation, but its receipt could not be confirmed. Do not retry automatically.");}
    }
}
