package local.lumatess.preview;
import java.io.*;import java.net.*;import java.nio.charset.StandardCharsets;
public class PinnedWireTest {
 static class Fixture extends Socket {
   ByteArrayOutputStream sent=new ByteArrayOutputStream();byte[] reply;Fixture(String reply){this.reply=reply.getBytes(StandardCharsets.US_ASCII);}public void setSoTimeout(int t){}public OutputStream getOutputStream(){return sent;}public InputStream getInputStream(){return new ByteArrayInputStream(reply);}
 }
 static void check(boolean v){if(!v)throw new AssertionError();}
 public static void main(String[] args)throws Exception {
    URI base=URI.create("http://lan.home.arpa:81/lumatess/");Inet4Address ip=TittleStatus.privateIP("192.168.1.8");String start="HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n";
    Fixture f=new Fixture(start+"Transfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n\r\n");int[] count={0};PinnedHttp.Result r=PinnedHttp.send(base,ip,(addr,port)->{check(addr.equals(ip)&&port==81);count[0]++;return f;},"PATCH","saved-tittles","{}");String req=f.sent.toString("UTF-8");check(r.status==200 && r.body.equals("{}") && count[0]==1 && req.startsWith("PATCH /lumatess/api/saved-tittles HTTP/1.1\r\n") && req.contains("Host: lan.home.arpa:81\r\n") && req.contains("Origin: http://lan.home.arpa:81\r\n") && req.endsWith("\r\n\r\n{}"));
    for(String bad:new String[]{"HTTP/1.1 302 Found\r\nContent-Type: application/json\r\n\r\n",start+"Content-Length: 3\r\n\r\n{}",start+"Content-Length: 9999999\r\n\r\n",start+"Content-Length: 2\r\nTransfer-Encoding: chunked\r\n\r\n",start+"Content-Length: 2\r\nContent-Length: 2\r\n\r\n{}"}){int[] calls={0};try{PinnedHttp.send(base,ip,(x,y)->{calls[0]++;return new Fixture(bad);},"GET","studio/modes","");throw new AssertionError();}catch(IOException ok){check(calls[0]==1);}}
    System.out.println("PASS: single numeric connection, canonical headers and prefix, chunked response, no redirects or retries, strict framing");
 }
}