package local.lumatess.preview;
import java.io.*;import java.net.*;import java.nio.charset.StandardCharsets;
public class PinnedWireTest {
 static class Fixture extends Socket {
   ByteArrayOutputStream sent=new ByteArrayOutputStream();byte[] reply;Fixture(String reply){this.reply=reply.getBytes(StandardCharsets.US_ASCII);}public void setSoTimeout(int t){}public OutputStream getOutputStream(){return sent;}public InputStream getInputStream(){return new ByteArrayInputStream(reply);}
 }
 static void check(boolean v){if(!v)throw new AssertionError();}
 public static void main(String[] args)throws Exception {
    URI base=URI.create("http://lan.home.arpa:81/lumatess/");Inet4Address ip=TittleStatus.privateIP("192.168.1.8");String start="HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n";
    for(String[] pair:new String[][]{{"PATCH","saved-tittles"},{"PATCH","rename"},{"GET","rename"},{"POST","rename?x"},{"POST","../rename"}})
        check(!PinnedHttp.allowed(pair[0],pair[1]));
    check(PinnedHttp.allowed("DELETE","saved-tittles") && PinnedHttp.allowed("POST","rename"));
    String rename="{\"ip\":\"10.77.0.91\",\"expectedMac\":\"02:0d:0a:00:00:91\",\"name\":\"Desk A\"}";
    Fixture f=new Fixture(start+"Transfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n\r\n");int[] count={0};PinnedHttp.Result r=PinnedHttp.send(base,ip,(addr,port)->{check(addr.equals(ip)&&port==81);count[0]++;return f;},"POST","rename",rename);String req=f.sent.toString("UTF-8");check(r.status==200 && r.body.equals("{}") && count[0]==1 && req.startsWith("POST /lumatess/api/rename HTTP/1.1\r\n") && req.contains("Host: lan.home.arpa:81\r\n") && req.contains("Origin: http://lan.home.arpa:81\r\n") && req.endsWith("\r\n\r\n"+rename));
    String opt="X-Lumatess-Probe-Reply: 1\r\n";check(!req.contains(opt));
    for(boolean capture:new boolean[]{false,true}){
        Fixture probe=new Fixture(start+"Content-Length: 2\r\n\r\n{}");String body="{\"includeCurrentMode\":true}";int[] opens={0};
        PinnedHttp.send(base,ip,(addr,port)->{check(addr.equals(ip)&&port==81);opens[0]++;return probe;},"POST","probe",body,capture);
        String request=probe.sent.toString("UTF-8");check(opens[0]==1 && request.startsWith("POST /lumatess/api/probe HTTP/1.1\r\n") && request.endsWith("\r\n\r\n"+body));
        check(request.contains(opt)==capture && request.indexOf(opt)==request.lastIndexOf(opt));
    }
    for(String route:new String[]{"scan","probe?x","rename","studio/modes/start"})try{
        PinnedHttp.send(base,ip,(addr,port)->{throw new AssertionError("unexpected connection");},"POST",route,"{}",true);throw new AssertionError();
    }catch(IOException expected){}
    for(String bad:new String[]{"HTTP/1.1 302 Found\r\nContent-Type: application/json\r\n\r\n",start+"Content-Length: 3\r\n\r\n{}",start+"Content-Length: 9999999\r\n\r\n",start+"Content-Length: 2\r\nTransfer-Encoding: chunked\r\n\r\n",start+"Content-Length: 2\r\nContent-Length: 2\r\n\r\n{}"}){int[] calls={0};try{PinnedHttp.send(base,ip,(x,y)->{calls[0]++;return new Fixture(bad);},"GET","studio/modes","");throw new AssertionError();}catch(IOException ok){check(calls[0]==1);}}
    System.out.println("PASS: single numeric connection, canonical headers and prefix, chunked response, no redirects or retries, strict framing");
 }
}