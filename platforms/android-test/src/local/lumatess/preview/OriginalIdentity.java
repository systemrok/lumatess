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
    private static IOException denied(){return new OriginalPlayer.Failure("cube_identity",409,"Cannot verify this Tittle’s address. Open Settings → Probe and select. No retry.");}
    private static int remaining(long end)throws IOException{
        long ns=end-System.nanoTime();if(ns<=0)throw denied();return (int)Math.min(3500,1+(ns-1)/1000000L);
    }
    static String resolve(Inet4Address target,String iface,String selectedName,int sdk,long end,Tables tables,OriginalPlayer.Connector direct)throws IOException{
        String ip=target.getHostAddress(), observed=null;
        for(boolean proc:new boolean[]{true,false}){
            remaining(end);String text=tables.read(proc,end);if(text==null)continue; // OS denied the read.
            for(String line:text.split("\\r?\\n"))if(line.trim().split("\\s+",2)[0].equals(ip)){
                String mac=NeighborProof.parse(text,ip,iface,proc);
                if(mac.isEmpty() || observed!=null && !observed.equals(mac))throw denied();
                observed=mac;break;
            }
        }
        if(observed!=null)return observed;
        if(sdk<29)throw denied();
        // Mirrors the read-only probeTcpDeviceInfo in tittle-protocol.js. Do not send
        // a discovery request, broadcast, or accept a callback from another endpoint.
        end=Math.min(end,System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(450));
        try(Socket s=direct.open(end)){
            if(!target.equals(s.getInetAddress()) || s.getPort()!=9999)throw denied();
            byte[] b=new byte[DiscoveryScan.MAX_FRAME+1];int n=0;InputStream in=s.getInputStream();
            while(n<b.length){s.setSoTimeout(remaining(end));int count=in.read(b,n,b.length-n);if(count<0)break;n+=count;}
            remaining(end);String mac=DiscoveryScan.mac(b,n,target);
            if(mac.isEmpty() || !selectedName.equals(new String(b,2,n-15,StandardCharsets.UTF_8)))throw denied();
            return mac;
        }catch(IOException e){throw denied();}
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
