package local.lumatess.preview;

import java.nio.charset.StandardCharsets;
import java.io.*;
import java.util.concurrent.TimeUnit;

/** Read-only kernel evidence on the selected interface, never a browser/scan cache.
 * Android may deny both interfaces. An unreadable neighbor is not a verified MAC. */
final class NeighborProof {
    private static boolean mac(String m){return m!=null && m.matches("(?i)(?:[0-9a-f]{2}:){5}[0-9a-f]{2}") && !m.equals("00:00:00:00:00:00") && (Integer.parseInt(m.substring(0,2),16)&1)==0;}
    static String parse(String text,String ip,String iface,boolean arp){
        String found="";int matches=0;
        for(String line:text.split("\\r?\\n")){
            String[] f=line.trim().split("\\s+");if(f.length<1 || !f[0].equals(ip))continue;
            matches++;String mac="";
            if(arp && f.length==6 && f[1].equals("0x1") && f[2].matches("0x[0-9A-Fa-f]{1,4}") && (Integer.decode(f[2])&2)!=0 && iface.equals(f[5]))mac=f[3];
            if(!arp && f.length==6 && f[1].equals("dev") && f[2].equals(iface) && f[3].equals("lladdr") && f[5].matches("REACHABLE|STALE|DELAY|PROBE"))mac=f[4];
            if(mac(mac))found=mac.toLowerCase(java.util.Locale.ROOT);
        }return matches==1?found:"";
    }
    private static String read(InputStream in,int max)throws IOException{try(InputStream s=in;ByteArrayOutputStream out=new ByteArrayOutputStream()){byte[] b=new byte[2048];int n;while((n=s.read(b))!=-1){if(out.size()+n>max)throw new IOException("Neighbor output exceeds bounds.");out.write(b,0,n);}return new String(out.toByteArray(),StandardCharsets.US_ASCII);}}
    static String lookup(String ip,String iface){
        try{return parse(read(new FileInputStream("/proc/net/arp"),128*1024),ip,iface,true);}catch(IOException|SecurityException denied){}
        // Only when procfs is inaccessible, try Android's unprivileged read-only
        // netlink utility. No shell or privilege changes. Timeout/refusal => no proof.
        Process process=null;try{
            process=new ProcessBuilder("/system/bin/ip","-4","neigh","show","to",ip).redirectErrorStream(true).start();
            if(!process.waitFor(350,TimeUnit.MILLISECONDS)||process.exitValue()!=0)return "";
            return parse(read(process.getInputStream(),8192),ip,iface,false);
        }catch(IOException|SecurityException e){return "";}catch(InterruptedException e){Thread.currentThread().interrupt();return "";}
        finally{if(process!=null){process.destroyForcibly();try{process.getInputStream().close();process.getOutputStream().close();process.getErrorStream().close();}catch(IOException ignored){}}}
    }
}
