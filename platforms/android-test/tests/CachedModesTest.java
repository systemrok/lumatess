package local.lumatess.preview;
import java.util.*;import java.io.*;
public final class CachedModesTest {
 static final String IP="10.87.0.2",MAC="02:00:00:00:00:02";
 static void check(boolean b,String msg){if(!b)throw new AssertionError(msg);}
 static String hex(byte[] p){StringBuilder s=new StringBuilder();for(byte b:p)s.append(String.format("%02x",b&255));return s.toString();}
 static byte[] status(int major,int minor){byte[] s=new byte[27];s[0]=0x60;s[1]=(byte)major;s[2]=(byte)minor;s[6]='T';s[25]=13;s[26]=10;return s;}
 static byte[] asset(String name,int max)throws IOException {
   String apk=System.getProperty("fixture.apk");
   if(apk!=null)try(java.util.zip.ZipFile z=new java.util.zip.ZipFile(apk);InputStream in=z.getInputStream(z.getEntry("assets/"+name))){return in.readAllBytes();}
   return java.nio.file.Files.readAllBytes(java.nio.file.Paths.get("../../app/resources").resolve(name));
 }
 static String slug(byte[] cmd){return cmd[0]==0x34?"digital":"glow";}
 static class Link implements CachedModes.Link,CachedModes.Session {
   public CachedModes.Session open(long end){return this;}
   public void close(){}
   List<String> packets=new ArrayList<>();byte[] status=status(2,5),reply={0,0,13,10};boolean lost,onLan=true;
   Runnable afterStatus=()->{},beforeCommandWrite=()->{},afterCommand=()->{};
   int statusLimitMs(){return 2500;}
   public void requireLan()throws IOException{if(!onLan)throw new IOException("fixture Wi-Fi changed");}
   public byte[] exchange(byte[] p,long deadline,CachedModes.Guard guard)throws IOException{
     long ms=java.util.concurrent.TimeUnit.NANOSECONDS.toMillis(deadline-System.nanoTime());
     int limit=p[0]==0x60?statusLimitMs():p[0]==0x34?5000:2500;
     check(ms>limit-500 && ms<=limit,"wrong step budget for opcode "+p[0]+": "+ms);
     if(p[0]!=0x60)beforeCommandWrite.run();guard.check();packets.add(hex(p));
     if(p[0]==0x60){afterStatus.run();return status;}afterCommand.run();if(lost)throw new IOException("fixture drop");return reply;
   }
 }
 static String issue(CachedModes modes)throws IOException{return modes.issue(modes.beginProbe(),IP,TittleStatus.parse(status(2,5)));}
 static void refuse(CachedModes m,String ip,String token,byte[] cmd,Link l,String code,int sent)throws Exception{
   try{m.start(ip,token,slug(cmd),cmd,l);throw new AssertionError("false success");}catch(CachedModes.Failure e){check(e.code.equals(code),e.code+" != "+code);}
   check(l.packets.size()==sent,"wrong packet count: "+l.packets);}
 static void catalogDoesNotBlockSelection()throws Exception{
   java.util.concurrent.CountDownLatch entered=new java.util.concurrent.CountDownLatch(1);
   java.util.concurrent.CountDownLatch release=new java.util.concurrent.CountDownLatch(1);
   CachedModes pending=new CachedModes((name,max)->{
     entered.countDown();
     try{if(!release.await(5,java.util.concurrent.TimeUnit.SECONDS))throw new IOException();}
     catch(InterruptedException e){throw new IOException(e);}
     if(name.contains("/5606/"))return new byte[0];
     return asset(name,max);
   });
   java.util.concurrent.FutureTask<List<String>> verifier=new java.util.concurrent.FutureTask<>(pending::verifiedSlugs);
   new Thread(verifier).start();
   try {
     check(entered.await(2,java.util.concurrent.TimeUnit.SECONDS),"catalog did not start");
     java.util.concurrent.FutureTask<Long> selection=new java.util.concurrent.FutureTask<>(pending::beginProbe);
     new Thread(selection).start();
     check(selection.get(1,java.util.concurrent.TimeUnit.SECONDS)>0,"device generation stalled");
   } finally {release.countDown();}
   List<String> good=verifier.get(3,java.util.concurrent.TimeUnit.SECONDS);
   List<String> expected=new ArrayList<>(CachedModes.slugs());
   check(expected.remove("illusion") && expected.size()==20 && good.equals(expected),"wrong catalog after corrupt record");
 }
 public static void main(String[] args)throws Exception{
   catalogDoesNotBlockSelection();
   String arp=IP+" 0x1 0x2 "+MAC+" * wlan0",nl=IP+" dev wlan0 lladdr "+MAC+" REACHABLE";
   check(MAC.equals(NeighborProof.parse(arp,IP,"wlan0",true)) && MAC.equals(NeighborProof.parse(nl,IP,"wlan0",false)),"resolved local neighbor");
   for(String row:new String[]{arp+"\n"+arp,arp.replace("wlan0","rmnet0"),arp.replace("0x2","0x0"),arp.replace(MAC,"01:00:00:00:00:02")})check(NeighborProof.parse(row,IP,"wlan0",true).isEmpty(),"invalid arp");
   for(String row:new String[]{nl+"\n"+nl,nl.replace("REACHABLE","FAILED"),nl.replace("wlan0","rmnet0")})check(NeighborProof.parse(row,IP,"wlan0",false).isEmpty(),"invalid neighbor");
   CachedModes m=new CachedModes(CachedModesTest::asset);String token=issue(m);check(token!=null,"status-only probe");
   Link miss=new Link();miss.reply=new byte[]{0,0,0x41,1,1,13,10};
   try{m.start(IP,token,"box",CachedModes.music("box",44,53),miss);throw new AssertionError("accepted invalid data ACK");}catch(CachedModes.Failure e){check(e.code.equals("upload_ack_unverified"),"unexpected miss verdict");}
   check(miss.packets.size()>2,"exact miss did not initiate bundled transfer");
   // The New collection uses an ordinary Music selection. Never trust UI-supplied firmware.
   String stock;
   for(String preset:new String[]{"sound-terrain","shockwave"}){
     String expected=preset.equals("shockwave")?"4100006d37ad400600000000000d0a":"4100006d35ad402200000000000d0a";
     check(CachedModes.slugs().contains(preset),"missing authored Music preset");
     byte[] cmdNew=CachedModes.music(preset,173,64);
     check(hex(cmdNew).equals(expected),"wrong authored Music ID/version/sliders");
     for(int minor:new int[]{5,11}){
       Link other=new Link();other.status=status(2,minor);
       String otherToken=m.issue(m.beginProbe(),IP,TittleStatus.parse(other.status));
       try{m.start(IP,otherToken,preset,cmdNew,other);throw new AssertionError("unqualified firmware");}
       catch(CachedModes.Failure e){check(e.code.equals("unsupported_firmware") && other.packets.isEmpty(),"wrong firmware reached transport");}
     }
     Link changedFirmware=new Link();
     stock=m.issue(m.beginProbe(),IP,TittleStatus.parse(status(2,10)));
     try{m.start(IP,stock,preset,cmdNew,changedFirmware);throw new AssertionError("firmware changed since probe");}
     catch(CachedModes.Failure e){check(e.code.equals("status_unverified") && changedFirmware.packets.equals(Arrays.asList("6001000d0a")),"fresh status did not stop selection");}
     Link stockPeer=new Link();stockPeer.status=status(2,10);
     stock=m.issue(m.beginProbe(),IP,TittleStatus.parse(stockPeer.status));
     check(m.verifiedSlugs().contains(preset),"verified asset missing from offline modeCatalog");
     check(m.start(IP,stock,preset,cmdNew,stockPeer).modeAckVerified && stockPeer.packets.equals(Arrays.asList("6001000d0a",hex(cmdNew))),"not exactly one ordinary Music start");
   }
   stock=m.issue(m.beginProbe(),IP,TittleStatus.parse(status(2,10)));
   for(String slug:CachedModes.slugs()){
     byte[] p=CachedModes.clockFace(slug)?CachedModes.clock(slug,44,2028,2,29,23,58,59):CachedModes.music(slug,44,53);
     Link l=new Link();l.status=status(2,10);l.reply=new byte[]{0,0,p[0],0,13,10};m.start(IP,stock,slug,p,l);check(l.packets.equals(Arrays.asList("6001000d0a",hex(p))),"unexpected wire sequence");System.out.println(slug+" "+hex(p));
   }
   for(byte[] cmd:new byte[][]{CachedModes.clock("digital",128,2028,2,29,0,0,0),CachedModes.music("glow",255,100)}){
     Link l=new Link();l.status=status(2,10);m.start(IP,m.issue(m.beginProbe(),IP,TittleStatus.parse(l.status)),slug(cmd),cmd,l);check(l.packets.size()==2,"compatible status and short ACK");
     for(byte[] bad:new byte[][]{{},{0x60,13,10},status(3,5),status(2,10)}){l=new Link();l.status=bad;token=issue(m);refuse(m,IP,token,cmd,l,"status_unverified",1);refuse(m,IP,token,cmd,new Link(),"selection_required",0);}
     token=issue(m);refuse(m,"10.87.0.3",token,cmd,new Link(),"selection_required",0);
     token=issue(m);issue(m);refuse(m,IP,token,cmd,new Link(),"selection_required",0);
     l=new Link();l.afterStatus=m::beginProbe;refuse(m,IP,issue(m),cmd,l,"selection_changed",1);
     l=new Link();l.beforeCommandWrite=m::beginProbe;refuse(m,IP,issue(m),cmd,l,"selection_changed",1);
     l=new Link();l.afterCommand=m::beginProbe;refuse(m,IP,issue(m),cmd,l,"selection_changed",2);
     Link noLan=new Link();noLan.onLan=false;refuse(m,IP,issue(m),cmd,noLan,"selection_changed",0);
     Link changed=new Link();changed.afterStatus=()->changed.onLan=false;refuse(m,IP,issue(m),cmd,changed,"selection_changed",1);
     for(byte[] ack:new byte[][]{{0,0,1,13,10},{0,1,1,13,10}}){l=new Link();l.reply=ack;refuse(m,IP,issue(m),cmd,l,"mode_ack_unverified",2);}
     for(byte[] ack:new byte[][]{{},{0,0,0x20,0,13,10},{0,0,13,10,1},{0,0,cmd[0],1,13,10}}){l=new Link();l.reply=ack;refuse(m,IP,issue(m),cmd,l,"mode_ack_unverified",2);}
     l=new Link();l.lost=true;refuse(m,IP,issue(m),cmd,l,"mode_ack_unverified",2);
     token=issue(m);m.forget(IP);refuse(m,IP,token,cmd,new Link(),"selection_required",0);
   }
   long stale=m.beginProbe();issue(m);check(m.issue(stale,IP,TittleStatus.parse(status(2,5)))==null,"late probe");
   check(m.issue(m.beginProbe(),IP,TittleStatus.parse(status(3,5)))==null,"unsupported probe");
   try{CachedModes.clock("digital",128,2027,2,29,0,0,0);throw new AssertionError();}catch(IllegalArgumentException expected){}
   System.out.println("PASS: selection, 21 native commands, status-only probe, generation/IP/LAN guards, status, strict ACK and no retries");
 }
}