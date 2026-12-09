package local.lumatess.preview;
import java.net.*;import java.io.*;import java.nio.charset.StandardCharsets;
public final class PinnedHttpTest {
 static void check(boolean b){if(!b)throw new AssertionError();}
 public static void main(String[] args)throws Exception{
    for(String[] bad:new String[][]{{},{"127.0.0.1"},{"8.8.8.8"},{"::1"},{"10.1.1.2","8.8.8.8"},{"10.1.1.2","10.1.1.3"}}){InetAddress[] ips=new InetAddress[bad.length];for(int i=0;i<ips.length;i++)ips[i]=InetAddress.getByName(bad[i]);try{ServerBase.pin(ips);throw new AssertionError();}catch(IOException expected){}}
    for(String route:new String[]{"studio/settings","studio/model/list","studio/model/test","setup/start","/probe","../probe","http://invalid/"})for(String method:new String[]{"GET","POST"})check(!PinnedHttp.allowed(method,route));
    if(args.length==0){System.out.println("PASS: public, mixed, ambiguous and secret endpoints rejected");return;}
    // The only live operation available from this test is a read of capability metadata.
    URI base=URI.create(ServerBase.parse(args[0]));Inet4Address pin=ServerBase.pin(InetAddress.getAllByName(base.getHost()));
    PinnedHttp.Result r=PinnedHttp.send(base,pin,(addr,port)->{check(addr.equals(pin));Socket s=new Socket(Proxy.NO_PROXY);s.connect(new InetSocketAddress(addr,port),3500);return s;},"GET","studio/modes","");
    check(r.status==200 && r.body.contains("\"presets\""));System.out.println("PASS: GET "+base+"api/studio/modes: HTTP "+r.status+", JSON presets; canonical Host/Origin, numeric private socket, no redirect or write");
 }
}