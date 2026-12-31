package local.lumatess.preview;

import java.io.*;
import java.net.Inet4Address;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.TimeUnit;

/** Positive fresh binding for a persistent Original slot. A present but contradictory
 * kernel entry is never treated as permission to try another source. */
final class OriginalIdentity {
    interface Tables {String read(boolean proc,long end)throws IOException;}
    private static IOException denied(){return new OriginalPlayer.Failure(OriginalPlayer.IdentityReason.IDENTITY_UNAVAILABLE,"Cannot verify this Tittle’s address. Open Settings → Probe and select. No retry.");}
    private static OriginalPlayer.Failure mismatch(){return new OriginalPlayer.Failure(OriginalPlayer.IdentityReason.IDENTITY_MISMATCH,"Tittle identity changed. Check the selected device. No retry.");}
    private static int remaining(long end)throws IOException{
        long ns=end-System.nanoTime();if(ns<=0)throw denied();return (int)Math.min(3500,1+(ns-1)/1000000L);
    }
    // null means no kernel proof and an allowed fallback. Contradictions always throw.
    private static String neighbor(Inet4Address target,String iface,int sdk,long end,Tables tables,boolean mode)throws IOException{
        String ip=target.getHostAddress(), observed=null;boolean readable=false;
        for(boolean proc:new boolean[]{true,false}){
            remaining(end);String text=tables.read(proc,end);if(text==null)continue; // OS denied the read.
            readable=true;
            for(String line:text.split("\\n"))if(line.trim().split("\\s+",2)[0].equals(ip)){
                String mac=NeighborProof.parse(text,ip,iface,proc);
                if(mac.isEmpty())throw denied();
                if(observed!=null && !observed.equals(mac))throw mismatch();
                observed=mac;break;
            }
        }
        remaining(end);
        if(observed!=null)return observed;
        if(sdk<29 && (!mode || readable))throw denied();
        return null;
    }
    static String resolve(Inet4Address target,String iface,String selectedName,int sdk,long end,Tables tables,OriginalPlayer.Connector direct)throws IOException{
        String mac=neighbor(target,iface,sdk,end,tables,false);
        return mac!=null?mac:passive(target,selectedName,end,direct,false);
    }
    private static boolean supported(TittleStatus.Reply status){
        return "2.5".equals(status.firmware) || "2.10".equals(status.firmware);
    }
    // A native probe observation is a comparison value only. The player must still
    // match it against fresh evidence before writing a selection or any payload.
    static String selectionMac(TittleStatus.Reply status,String inventory,String probe)throws OriginalPlayer.Failure{
        if(!supported(status) || probe.isEmpty())return inventory;
        if(!inventory.isEmpty() && !inventory.equalsIgnoreCase(probe))throw mismatch();
        return probe;
    }
    // No kernel entry is an invitation to check the connected peer, never a MAC.
    // A present contradictory/ambiguous entry must still throw on every guard.
    static OriginalPlayer.AddressProof playback(Inet4Address target,String iface,TittleStatus.Reply status,int sdk,
                                                 Tables tables,OriginalPlayer.Connector direct){
        return new OriginalPlayer.AddressProof(){
            public boolean mayQuery(){return supported(status);}
            public String lookup(long end)throws IOException{
                if(!mayQuery())return resolve(target,iface,status.name,sdk,end,tables,direct);
                return neighbor(target,iface,sdk,end,tables,true);
            }
        };
    }
    static String mode(Inet4Address target,String iface,TittleStatus.Reply status,int sdk,long end,Tables tables,
                       CachedModes.Session session,CachedModes.Guard current,OriginalPlayer.Connector direct)throws IOException{
        current.check();
        String mac=neighbor(target,iface,sdk,end,tables,true);
        current.check();remaining(end);
        if(mac!=null)return mac;
        // Only use the explicit device-info vocabulary on firmware qualified for it.
        // Other firmware keeps its original passive path. Never try both on failure.
        if(!supported(status))return passive(target,status.name,end,direct,true);
        return requested(target,status,end,session,current);
    }
    static String requested(Inet4Address target,TittleStatus.Reply status,long end,CachedModes.Session session,
                            CachedModes.Guard current)throws IOException{
        if(!supported(status))throw denied();
        long limit=Math.min(end,System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(450));
        int size=status.name.getBytes(StandardCharsets.UTF_8).length+15;
        byte[] info=session.deviceInfo(target,size,limit,current);
        current.check();remaining(limit);
        if(info.length!=size)throw denied();
        String mac=DiscoveryScan.requestedMac(info,target);
        if(mac.isEmpty()){
            // Distinguish a valid reply naming a different IP from a malformed reply. Neither is usable.
            Inet4Address reported=(Inet4Address)Inet4Address.getByAddress(java.util.Arrays.copyOfRange(info,size-6,size-2));
            if(!target.equals(reported) && !DiscoveryScan.requestedMac(info,reported).isEmpty())throw mismatch();
            throw denied();
        }
        if(!status.name.equals(new String(info,2,size-15,StandardCharsets.UTF_8)))throw mismatch();
        TittleStatus.noteIdentityReply(target);
        // Allow the peer to settle before the next read or command, within the original budget.
        TittleStatus.awaitStatus(target,end);
        current.check();remaining(end);
        return mac;
    }
    private static String passive(Inet4Address target,String selectedName,long end,OriginalPlayer.Connector direct,boolean framed)throws IOException{
        // Mirrors the read-only probeTcpDeviceInfo in tittle-protocol.js. Do not send
        // a discovery request, broadcast, or accept a callback from another endpoint.
        end=Math.min(end,System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(450));
        try(Socket s=direct.open(end)){
            if(!target.equals(s.getInetAddress()) || s.getPort()!=9999)throw denied();
            byte[] b=new byte[DiscoveryScan.MAX_FRAME+1];int n=0;InputStream in=s.getInputStream();
            int expected=selectedName.getBytes(StandardCharsets.UTF_8).length+15;
            while(n<b.length){
                s.setSoTimeout(remaining(end));int count=in.read(b,n,b.length-n);if(count<0)break;n+=count;
                // Mode identity has a pinned status name, hence an exact expected report length.
                // A complete frame does not require EOF; reject extended/coalesced reports.
                if(framed && n>=expected){if(n!=expected || in.available()!=0)throw denied();break;}
            }
            remaining(end);String mac=DiscoveryScan.mac(b,n,target);
            if(mac.isEmpty())throw denied();
            if(!selectedName.equals(new String(b,2,n-15,StandardCharsets.UTF_8)))throw mismatch();
            TittleStatus.noteIdentityReply(target);
            ModeSocket.received(b,0,n); // Validated passive TCP identity, never a kernel table.
            return mac;
        }catch(OriginalPlayer.Failure e){throw e;}
        catch(IOException e){throw denied();}
    }
    private static String read(InputStream in,int max)throws IOException{
        try(InputStream s=in;ByteArrayOutputStream out=new ByteArrayOutputStream()){
            byte[] b=new byte[2048];int n;while((n=s.read(b))!=-1){if(out.size()+n>max)throw denied();out.write(b,0,n);}
            return new String(out.toByteArray(),StandardCharsets.US_ASCII);
        }
    }
    static String kernel(String ip,boolean proc,long end)throws IOException{
        if(proc){
            InputStream in;try{in=new FileInputStream("/proc/net/arp");}catch(FileNotFoundException|SecurityException unavailable){return null;}
            return read(in,128*1024);
        }
        Process process;
        try{process=new ProcessBuilder("/system/bin/ip","-4","neigh","show","to",ip).redirectErrorStream(true).start();}
        catch(IOException|SecurityException unavailable){return null;}
        try{
            if(!process.waitFor(Math.min(350,remaining(end)),TimeUnit.MILLISECONDS))throw denied();
            if(process.exitValue()!=0)return null;
            return read(process.getInputStream(),8192);
        }catch(InterruptedException stopped){Thread.currentThread().interrupt();throw denied();}
        finally{process.destroyForcibly();try{process.getInputStream().close();process.getOutputStream().close();process.getErrorStream().close();}catch(IOException ignored){}}
    }
}
