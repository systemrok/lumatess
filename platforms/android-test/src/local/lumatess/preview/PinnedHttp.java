package local.lumatess.preview;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;

/** Fixed JSON API on the confirmed server. The destination passed to the socket layer
 * contains only the pinned numeric address. Host and Origin stay canonical.
 * No redirects, provider/setup endpoints, cookies, auth headers or proxy. */
final class PinnedHttp {
    interface Open {Socket open(Inet4Address numeric,int port) throws IOException;}
    static final class Result {
        final int status;final String body,playbackHeader;
        Result(int s,String b,String playback){status=s;body=b;playbackHeader=playback;}
    }
    static boolean allowed(String method,String route){
        if(method.equals("GET"))return Arrays.asList("interfaces","saved-tittles","studio/modes").contains(route);
        if(method.equals("POST"))return Arrays.asList("scan","probe","saved-tittles","rename","light","off","studio/device/play","studio/modes/start").contains(route);
        return route.equals("saved-tittles") && method.equals("DELETE");
    }
    private static final int MAX=512*1024;
    // One connection, one write. Avoid URLConnection's optional retries, proxies,
    // credential handlers and restricted Host header.
    static Result send(URI base,Inet4Address pin,Open opener,String method,String route,String body)throws IOException{
        return send(base,pin,opener,method,route,body,false);
    }
    static Result send(URI base,Inet4Address pin,Open opener,String method,String route,String body,boolean probeReply)throws IOException{
        if(probeReply && !("POST".equals(method) && "probe".equals(route)))throw new IOException("Invalid probe reply option.");
        if(!allowed(method,route) || !pin.isSiteLocalAddress() || !"http".equals(base.getScheme()))throw new IOException("Operation not permitted over HTTP.");
        byte[] payload=body.getBytes(StandardCharsets.UTF_8);
        if(payload.length>16384 || (method.equals("GET") && payload.length!=0))throw new IOException("Invalid request body.");
        int port=base.getPort()<0?80:base.getPort();String authority=base.getHost()+(port==80?"":":"+port);
        String header=method+" "+base.getRawPath()+"api/"+route+" HTTP/1.1\r\nHost: "+authority+"\r\nOrigin: http://"+authority+"\r\nConnection: close\r\nAccept: application/json\r\nAccept-Encoding: identity\r\n";
        if(probeReply)header+="X-Lumatess-Probe-Reply: 1\r\n";
        if(!method.equals("GET"))header+="Content-Type: application/json\r\nContent-Length: "+payload.length+"\r\n";
        try(Socket s=opener.open(pin,port)){
            s.setSoTimeout(20000);OutputStream out=s.getOutputStream();out.write((header+"\r\n").getBytes(StandardCharsets.US_ASCII));out.write(payload);out.flush();
            long end=System.nanoTime()+20_000_000_000L;
            BufferedInputStream in=new BufferedInputStream(s.getInputStream());String first=line(in,end);
            if(!first.matches("HTTP/1\\.[01] [0-9]{3}( .*)?"))throw new IOException("Invalid server response.");int status=Integer.parseInt(first.substring(9,12));
            if(status<200 || status>=600 || (status>=300 && status<400))throw new IOException("Redirect or invalid HTTP status. Reconnect using the correct base URL.");
            Map<String,String> h=new HashMap<>();int bytes=0;
            boolean playback="POST".equals(method) && Arrays.asList("probe","studio/device/play","studio/modes/start").contains(route);
            String identity=null;
            for(String l;!(l=line(in,end)).isEmpty();){int split=l.indexOf(':');bytes+=l.length()+2;if(bytes>32768 || split<1)throw new IOException("Invalid server headers.");
                String key=l.substring(0,split).toLowerCase(Locale.ROOT);if(!key.matches("[a-z0-9-]+"))throw new IOException("Invalid header name.");
                // Ignore ambiguous/oversized optional metadata, never change framing or retry.
                if(playback && key.equals("x-lumatess-playback")){
                    String value=l.substring(split+1).trim();
                    if(identity!=null || value.length()>256){identity=null;playback=false;}
                    else identity=value;
                }
                if(Arrays.asList("content-type","content-length","transfer-encoding","content-encoding").contains(key) && h.put(key,l.substring(split+1).trim())!=null)throw new IOException("Duplicate framing header.");}
            String mime=h.get("content-type"),len=h.get("content-length"),te=h.get("transfer-encoding");
            if(mime==null || !mime.split(";",2)[0].trim().equalsIgnoreCase("application/json") || !h.getOrDefault("content-encoding","identity").equalsIgnoreCase("identity"))throw new IOException("Expected an uncompressed JSON response.");
            ByteArrayOutputStream data=new ByteArrayOutputStream();
            if(te!=null){if(len!=null || !te.equalsIgnoreCase("chunked"))throw new IOException("Ambiguous response framing.");int chunks=0;
                for(;;){String size=line(in,end);if(!size.matches("[0-9a-fA-F]{1,8}") || ++chunks>8192)throw new IOException("Invalid response chunk.");long n=Long.parseLong(size,16);
                    if(n==0){if(!line(in,end).isEmpty())throw new IOException("Unsupported response trailers.");break;}
                    transfer(in,data,n,end);if(!line(in,end).isEmpty())throw new IOException("Invalid chunk boundary.");}}
            else if(len!=null){if(!len.matches("[0-9]{1,9}"))throw new IOException("Invalid response length.");transfer(in,data,Integer.parseInt(len),end);}
            else transfer(in,data,-1,end);
            return new Result(status,new String(data.toByteArray(),StandardCharsets.UTF_8),identity);
        }
    }
    private static void check(long end)throws IOException{if(System.nanoTime()>=end)throw new IOException("Server reply timed out.");}
    private static String line(InputStream in,long end)throws IOException{
        StringBuilder b=new StringBuilder();while(b.length()<8192){check(end);int c=in.read();if(c==13 && in.read()==10)return b.toString();if(c<32 && c!=9 || c>126)throw new IOException("Invalid HTTP line.");b.append((char)c);}throw new IOException("Oversized header.");
    }
    private static void transfer(InputStream in,ByteArrayOutputStream out,long n,long end)throws IOException{
        if(n>MAX-out.size())throw new IOException("Oversized response.");byte[] buf=new byte[8192];while(n!=0){check(end);int count=in.read(buf,0,n<0?buf.length:(int)Math.min(n,buf.length));if(count<0){if(n<0)return;throw new EOFException("Truncated server response.");}if(count>MAX-out.size())throw new IOException("Oversized response.");out.write(buf,0,count);if(n>0)n-=count;}
    }
}
