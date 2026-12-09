package local.lumatess.preview;
import java.net.URI;
import java.io.IOException;

/** A base directory (including reverse-proxy prefixes), never a credential or action URL. */
final class ServerBase {
    static final String OFFLINE="https://offline.lumatess.invalid/";
    static boolean homeName(String host){return host!=null && host.toLowerCase(java.util.Locale.ROOT).matches("(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+home\\.arpa");}
    static java.net.Inet4Address pin(java.net.InetAddress[] answers)throws IOException{
        if(answers==null || answers.length==0)throw new IOException("No private IPv4 answer.");
        java.net.Inet4Address pinned=null;
        for(java.net.InetAddress answer:answers){
            if(!(answer instanceof java.net.Inet4Address) || !answer.isSiteLocalAddress() || (pinned!=null && !pinned.equals(answer)))throw new IOException("Ambiguous or non-private server address. Use HTTPS.");
            pinned=(java.net.Inet4Address)answer;
        }return pinned;
    }
    // HTTP transport never navigates a real HTTP site. A distinct packaged origin per
    // confirmed base isolates Web Storage and avoids browser HTTPS-upgrade behavior.
    static String shell(String base){
        if(!base.startsWith("http:"))return base;
        try{byte[] digest=java.security.MessageDigest.getInstance("SHA-256").digest(base.getBytes(java.nio.charset.StandardCharsets.UTF_8));StringBuilder id=new StringBuilder();for(int i=0;i<20;i++)id.append(String.format(java.util.Locale.ROOT,"%02x",digest[i]&255));return "https://lan-"+id+".lumatess.invalid/";}catch(java.security.NoSuchAlgorithmException impossible){throw new AssertionError(impossible);}
    }
    static String parse(String s){
        URI u=URI.create(s);String h=u.getHost(),p=u.getRawPath();
        if(s.length()>512 || h==null || h.toLowerCase(java.util.Locale.ROOT).endsWith(".lumatess.invalid") || u.getRawUserInfo()!=null || u.getRawQuery()!=null || u.getRawFragment()!=null || u.getPort()>65535 || u.getPort()==0 || !p.matches("(?:/[a-zA-Z0-9_-]+)*/?"))throw new IllegalArgumentException("Enter the server base URL without credentials, query, or fragment.");
        if("http".equals(u.getScheme()) && !homeName(h)){try{TittleStatus.privateIP(h);}catch(IOException e){throw new IllegalArgumentException("HTTP requires a private IPv4 address or a host under .home.arpa. Otherwise use HTTPS.");}}
        else if(!"https".equals(u.getScheme()) && !"http".equals(u.getScheme()))throw new IllegalArgumentException("Use HTTPS, or HTTP on your trusted private LAN.");
        int port=u.getPort();boolean normal=port<0 || ("http".equals(u.getScheme())?port==80:port==443);
        return u.getScheme()+"://"+h.toLowerCase(java.util.Locale.ROOT)+(normal?"":":"+port)+p+(p.endsWith("/")?"":"/");
    }
}
