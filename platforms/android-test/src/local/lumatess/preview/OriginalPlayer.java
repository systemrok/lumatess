package local.lumatess.preview;

import java.io.IOException;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;

/** Stock 0x20 selection / 0x24 binary upload, per-packet or identity-pinned connection. Only a
 * verified packaged Original and a device-specific slot receipt can reach the wire. */
final class OriginalPlayer {
    interface Progress extends Consumer<String> {
        default void assigned(int id,int version) {}
    }
    interface AddressProof {
        String lookup(long end)throws IOException;
        default boolean mayQuery(){return false;}
    }
    private interface IdentityCheck {void check(long end)throws IOException;}
    interface Connector {Socket open(long end)throws IOException;}
    enum IdentityReason { MISSING_PIN, IDENTITY_UNAVAILABLE, IDENTITY_MISMATCH }
    static final class Failure extends IOException {
        final IdentityReason originalReason;
        Failure(IdentityReason reason,String message){super(message);code="cube_identity";status=409;originalReason=reason;}
        final String code;final int status;
        Failure(String c,int s,String message){super(message);code=c;status=s;originalReason=null;}
    }
    static final class Result {
        final String outcome;final int uploadPackets,uploadBytes;
        final boolean cacheUnverified,activeVerified;
        final String brightnessKey;
        boolean darkVerified;
        String resumeTicket;
        Result(int packets,int bytes,boolean cacheUnverified){this(packets,bytes,cacheUnverified,null,false);}
        Result(int packets,int bytes,boolean cacheUnverified,String key,boolean verified){
            brightnessKey=key;activeVerified=verified;
            uploadPackets=packets;uploadBytes=bytes;outcome=packets==0?"selected-cached":"uploaded";
            this.cacheUnverified=cacheUnverified;
        }
    }
    private static void time(long end)throws Failure{
        if(System.nanoTime()-end>=0)throw new Failure("timeout",504,"Original playback deadline exceeded. No retry.");
    }
    private static String address(String observed,String prior,String expected)throws Failure{
        if(!NeighborProof.mac(observed) || observed.equals("02:00:00:00:00:00"))
            throw new Failure(IdentityReason.IDENTITY_UNAVAILABLE,"Cannot verify this Tittle’s address. Open Settings → Probe and select. No retry.");
        if((prior!=null && !prior.isEmpty() && !observed.equalsIgnoreCase(prior))
            || (expected!=null && !expected.isEmpty() && !observed.equalsIgnoreCase(expected)))
            throw new Failure(IdentityReason.IDENTITY_MISMATCH,"Tittle identity changed. Check the selected device. No retry.");
        return observed;
    }
    private static long step(long cutoff,int ms)throws Failure{
        time(cutoff);return Math.min(cutoff,System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(ms));
    }
    private static byte[] exchange(Connector connect,Socket pinned,byte[] packet,long end,IdentityCheck afterConnect,
                                   CachedModes.Guard beforeWrite)throws IOException{
        time(end);
        try(Socket owned=pinned==null?connect.open(end):null){
            Socket socket=pinned==null?owned:pinned;
            if(afterConnect!=null){time(end);afterConnect.check(end);}
            byte[] reply=new ModeSocket(socket).exchange(packet,end,()->{
                beforeWrite.check();
                // Reusing a verified stream must not consume bytes queued during a slow guard as a new ACK.
                if(pinned!=null && socket.getInputStream().available()!=0)throw new IOException("Unexpected device data before request.");
                time(end);
            });
            if(socket.getInputStream().available()!=0)throw new IOException("Unexpected trailing device data.");
            time(end);return reply;
        }catch(Failure e){throw e;}
        catch(SocketTimeoutException e){throw new Failure("timeout",504,"Timed out waiting for the Tittle. No retry.");}
        catch(IOException e){throw new Failure("device_io",502,"Could not confirm the device exchange. No retry.");}
    }
    private static void status(TittleStatus.Reply selected,TittleStatus.Reply fresh)throws Failure{
        if(!fresh.name.equals(selected.name)||!fresh.firmware.equals(selected.firmware))
            throw new Failure(IdentityReason.IDENTITY_MISMATCH,"Selected Tittle status changed. Nothing selected. Probe again.");
    }
    private static void peer(Socket socket,java.net.Inet4Address target)throws Failure{
        if(socket.isClosed())throw new Failure(IdentityReason.IDENTITY_UNAVAILABLE,"Tittle connection closed. Check the device before retrying.");
        if(!target.equals(socket.getInetAddress()) || socket.getPort()!=TittleStatus.PORT)
            throw new Failure(IdentityReason.IDENTITY_MISMATCH,"Tittle connection changed. Check the selected device.");
    }
    // A persisted pending row is diagnostic, not a lock. Reject overlapping taps even
    // across bridge recreation, from the first status check through socket close.
    private static final AtomicBoolean ACTIVE=new AtomicBoolean();
    // Only accessed while ACTIVE is held. Never stored in the slot ledger.
    private static final class Permit {
        final String ip,slug,operation,ticket=java.util.UUID.randomUUID().toString();
        Permit(String ip,String slug,String operation){this.ip=ip;this.slug=slug;this.operation=operation;}
    }
    private static Permit permit;
    static Result play(CachedModes.Assets assets,OriginalSlots slots,String ip,String priorMac,String expectedMac,
                       TittleStatus.Reply selected,String slug,int brightness,boolean cacheOnly,CachedModes.Guard current,
                       AddressProof proof,Connector connect,Progress progress)throws IOException{
        return play(assets,slots,ip,priorMac,expectedMac,selected,slug,brightness,cacheOnly,null,null,current,proof,connect,progress);
    }
    static Result play(CachedModes.Assets assets,OriginalSlots slots,String ip,String priorMac,String expectedMac,
                       TittleStatus.Reply selected,String slug,int brightness,boolean cacheOnly,String key,String ticket,CachedModes.Guard current,
                       AddressProof proof,Connector connect,Progress progress)throws IOException{
        if(!ACTIVE.compareAndSet(false,true))throw new Failure("busy",409,"Another animation request is in progress. Nothing sent.");
        try{
            boolean restore=ticket!=null;
            if(restore){
                if(key!=null || !cacheOnly || brightness==0 || permit==null || !ticket.equals(permit.ticket) ||
                   !permit.ip.equals(ip) || !permit.slug.equals(slug))
                    throw new Failure("unverified_cache",409,"On unavailable. Select the animation again.");
                key=permit.operation;
            }
            permit=null; // Consume before any I/O, even if the check or ACK fails.
            Result result=playOnce(assets,slots,ip,priorMac,expectedMac,selected,slug,brightness,cacheOnly,key,restore,current,proof,connect,progress);
            if(key!=null && result.cacheUnverified){
                current.check();permit=new Permit(ip,slug,key);result.resumeTicket=permit.ticket;
            }
            return result;
        }finally{ACTIVE.set(false);}
    }
    private static Result playOnce(CachedModes.Assets assets,OriginalSlots slots,String ip,String priorMac,String expectedMac,
                       TittleStatus.Reply selected,String slug,int brightness,boolean cacheOnly,String key,boolean restore,CachedModes.Guard current,
                       AddressProof proof,Connector connect,Progress progress)throws IOException{
        long cutoff=System.nanoTime()+TimeUnit.SECONDS.toNanos(60);
        if(brightness<0||brightness>255||selected==null)throw new Failure("invalid_request",400,"Invalid Original selection. Nothing sent.");
        TittleStatus.privateIP(ip);current.check();
        OriginalCatalog catalog;
        try{catalog=OriginalCatalog.load(assets,slug);}catch(IOException integrity){throw new Failure("originals_integrity",503,integrity.getMessage());}
        // Only the pinned Spiral Comet v7 needs a sixth packet. Check before selection.
        List<byte[]> packets=TittlePackets.upload(catalog.payload,false);
        if(packets.size()>("spiral-comet".equals(slug)?6:5))throw new Failure("originals_integrity",503,"Bundled Original exceeds the packet limit.");
        if((priorMac==null||priorMac.isEmpty()) && (expectedMac==null||expectedMac.isEmpty()))
            throw new Failure(IdentityReason.MISSING_PIN,"No MAC address for the selected Tittle. Use Settings → Discover, then Probe and select. Nothing sent.");
        String pin=priorMac!=null && !priorMac.isEmpty()?address(priorMac,null,expectedMac):address(expectedMac,null,null);
        // The saved identity may veto an operation, never authorize it. Preparation is read-only;
        // require a fresh match before use, then recheck the snapshot at the selection boundary.
        current.check();OriginalSlots.Plan plan;
        try{plan=slots.prepare(ip,pin,slug,catalog.version,catalog.sha,catalog.factory);}
        catch(OriginalSlots.IdentityConflict conflict){throw new Failure(IdentityReason.IDENTITY_MISMATCH,conflict.getMessage());}

        if(key!=null && (!cacheOnly || !key.equals(plan.previousKey) || restore && plan.known))
            throw new Failure("unverified_cache",409,"The animation selection changed. Nothing sent.");
        if(key==null && cacheOnly && !plan.known)throw new Failure("unverified_cache",409,"No confirmed slot for this animation. Nothing sent.");
        current.check();String observed=proof.lookup(step(cutoff,3500));
        current.check();
        if(observed!=null || !proof.mayQuery()){
            String mac=address(observed,priorMac,expectedMac);
            return transfer(catalog,packets,plan,ip,mac,selected,brightness,cacheOnly,key,restore,current,proof,connect,progress,cutoff,null);
        }
        // Restricted Android: bind the proof to ONE transport for this one tap. A
        // separate query between upload chunks could interrupt the transfer.
        java.net.Inet4Address target=TittleStatus.privateIP(ip);
        long end=step(cutoff,TittleStatus.BUDGET_MS);
        try(Socket pinned=connect.open(end)){
            peer(pinned,target);
            TittleStatus.Reply fresh=TittleStatus.parse(exchange(connect,pinned,TittlePackets.status(),end,null,current));
            status(selected,fresh);
            String mac;
            try{
                current.check();
                mac=address(OriginalIdentity.requested(target,fresh,end,new ModeSocket(pinned),current),priorMac,expectedMac);
            }catch(Failure e){throw e;}
            catch(IOException unavailable){throw new Failure(IdentityReason.IDENTITY_UNAVAILABLE,"Cannot verify the selected Tittle. Nothing selected.");}
            current.check();peer(pinned,target);
            return transfer(catalog,packets,plan,ip,mac,selected,brightness,cacheOnly,key,restore,current,proof,connect,progress,cutoff,pinned);
        }
    }
    private static Result transfer(OriginalCatalog catalog,List<byte[]> packets,OriginalSlots.Plan plan,String ip,String mac,TittleStatus.Reply selected,
                                   int brightness,boolean cacheOnly,String key,boolean restore,CachedModes.Guard current,AddressProof proof,
                                   Connector connect,Progress progress,long cutoff,Socket pinned)throws IOException{
        java.net.Inet4Address target=TittleStatus.privateIP(ip);
        IdentityCheck refresh=end->{
            current.check();String seen=proof.lookup(step(end,3500));
            if(pinned!=null)peer(pinned,target);
            // Only an uninterrupted, explicitly verified session can substitute for
            // absent kernel evidence. A new or contradictory observation still vetoes.
            if(pinned==null || seen!=null)address(seen,mac,null);
            current.check();time(end);
        };
        if(pinned==null)status(selected,TittleStatus.parse(exchange(connect,null,TittlePackets.status(),step(cutoff,3500),refresh,current)));
        CachedModes.Guard identity=()->refresh.check(cutoff);
        byte[] selection=TittlePackets.start(plan.id,plan.version,1,255,brightness);
        if(key!=null){
            // Keep the read and cache-only selection on one verified stream. No
            // transaction, receipt promotion, retry or upload on this path.
            long end=step(cutoff,3500);
            try(Socket owned=pinned==null?connect.open(end):null){
                Socket socket=pinned==null?owned:pinned;
                CachedModes.Guard check=()->{refresh.check(end);peer(socket,target);plan.checkAdjustment(key);current.check();time(end);};
                byte[] frame=new ModeSocket(socket).exchangeExact(new byte[]{0x70,5,13,10},restore?14:20,step(end,1500),check);
                if(restore){
                    if(!Arrays.equals(frame,new byte[]{0x70,5,0x10,0,0,0,0,-1,-1,-1,-1,-1,13,10}))
                        throw new Failure("animation_unverified",409,"Cannot verify Off. Nothing selected.");
                }else if(frame.length!=20 || frame[0]!=0x70 || frame[1]!=5 || frame[2]!=0x20 ||
                   java.nio.ByteBuffer.wrap(frame).getInt(6)!=plan.id || (frame[10]&255)!=plan.version ||
                   !Arrays.equals(Arrays.copyOfRange(frame,13,20),new byte[]{-1,-1,-1,-1,-1,13,10}))
                    throw new Failure("animation_unverified",409,"Cannot verify the playing animation. Nothing selected.");
                byte[] reply=exchange(connect,socket,selection,end,null,()->{
                    progress.assigned(plan.id,plan.version);check.check();progress.accept("unknown");
                });
                progress.accept("sent-unverified");check.check();
                if(Arrays.equals(reply,TittlePackets.NEED_DATA))throw new Failure("data_required",409,"Not cached. No upload or retry.");
                if(!Arrays.equals(reply,TittlePackets.CACHED))throw new Failure("invalid_reply",502,"Brightness not confirmed. No retry.");
                Result result=new Result(0,0,!plan.known,null,!restore);
                result.darkVerified=restore;return result;
            }
        }
        byte[] ack=exchange(connect,pinned,selection,step(cutoff,3500),null,()->{
            identity.check();
            if(cacheOnly)plan.recheck();else plan.begin(); // Pending on disk BEFORE selection (including an unknown cache hit).
            progress.assigned(plan.id,plan.version);
            identity.check();
            if(cacheOnly)plan.recheck();else plan.recheckPending();
            current.check();progress.accept("unknown"); // A partial write or lost reply is possible from here.
        });
        progress.accept("sent-unverified");identity.check();
        if(Arrays.equals(ack,TittlePackets.CACHED)){
            if(!plan.known){
                // The ACK does not confirm the bytes. Ordinary replay stays disabled;
                // only the separately guarded interactive checks can use this slot.
                try{plan.reserveCache();}catch(IOException unavailable){
                    throw new Failure("receipt_failed",503,"Could not record the cache selection. Do not retry.");
                }
            }else if(cacheOnly){
                plan.recheck();
            }else complete(plan);
            return new Result(0,0,!plan.known,cacheOnly?null:plan.brightnessKey,false);
        }
        if(!Arrays.equals(ack,TittlePackets.NEED_DATA))throw new Failure("invalid_reply",502,"Unrecognized Original selection reply. No upload or retry.");
        if(cacheOnly)throw new Failure("data_required",409,"Animation is not cached. No upload or retry.");
        CachedModes.Guard beforeChunk=()->{identity.check();plan.recheckPending();current.check();};
        for(int i=0;i<packets.size();i++){
            ack=exchange(connect,pinned,packets.get(i),step(cutoff,i+1==packets.size()?15000:3500),null,beforeChunk);
            if(!TittlePackets.acknowledged(ack,i,(byte)0x24))throw new Failure("invalid_reply",502,"Missing or mismatched Original packet acknowledgement. No retry.");
        }
        identity.check();complete(plan);return new Result(packets.size(),catalog.payload.length,false,plan.brightnessKey,false);
    }
    private static void complete(OriginalSlots.Plan p)throws Failure{
        try{p.complete();}catch(IOException unavailable){throw new Failure("receipt_failed",503,"The Tittle acknowledged the operation, but its receipt could not be confirmed. Do not retry automatically.");}
    }
}
