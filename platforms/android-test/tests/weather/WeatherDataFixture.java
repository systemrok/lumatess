package local.lumatess.preview;

import java.io.*;
import java.net.*;
import java.security.cert.Certificate;
import java.util.Arrays;
import javax.net.ssl.HttpsURLConnection;
import java.nio.charset.StandardCharsets;
import java.util.zip.GZIPOutputStream;
import org.json.*;

public final class WeatherDataFixture {
    static void check(boolean ok, String message) { if (!ok) throw new AssertionError(message); }
    static byte[] gzip(String json) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (GZIPOutputStream zip = new GZIPOutputStream(bytes)) { zip.write(json.getBytes(StandardCharsets.UTF_8)); }
        return bytes.toByteArray();
    }
    static void block(DataOutputStream out,byte[] plain) throws IOException {
        ByteArrayOutputStream bytes=new ByteArrayOutputStream();
        try(java.util.zip.DeflaterOutputStream zipped=new java.util.zip.DeflaterOutputStream(bytes)){zipped.write(plain);}
        out.writeInt(bytes.size());bytes.writeTo(out);
    }
    static byte[] fixture(String json) throws Exception {
        JSONArray rows=new JSONArray(json);check(rows.length()<=256,"one test page");
        ByteArrayOutputStream index=new ByteArrayOutputStream(),bytes=new ByteArrayOutputStream();
        for(int i=0;i<rows.length();i++){
            JSONArray row=rows.getJSONArray(i);
            byte[] key=(row.getString(1)+"\0"+row.getString(2)+" "+row.getString(3)+" "+row.getLong(0))
                .toLowerCase(java.util.Locale.ROOT).getBytes(StandardCharsets.UTF_8);
            index.write(key.length);index.write(key);
        }
        try(DataOutputStream out=new DataOutputStream(bytes)){
            out.writeInt(0x4c434931);out.writeInt(rows.length());block(out,index.toByteArray());
            block(out,json.getBytes(StandardCharsets.UTF_8));
        }
        return bytes.toByteArray();
    }
    static String pin(byte[] bytes) throws Exception {
        StringBuilder result=new StringBuilder();
        for(byte b:java.security.MessageDigest.getInstance("SHA-256").digest(bytes))result.append(String.format("%02x",b&255));
        return result.toString();
    }
    static void asset(String key) { check("studio/weather/cities.idx".equals(key), "wrong APK asset: " + key); }
    static void directory(String path) throws Exception {
        WeatherData data = new WeatherData(key -> { asset(key); return new FileInputStream(path); });
        JSONObject first = data.cities("", 0), last = data.cities("", 209560);
        check(first.length() == 2 && first.getInt("total") == 209579 && first.getJSONArray("rows").length() == 40, "first page");
        check(last.getJSONArray("rows").length() == 19 && "Hyōgo".equals(last.getJSONArray("rows").getJSONArray(18).getString(6)), "last page");
        JSONArray seattle = data.cities("5809844", 0).getJSONArray("rows").getJSONArray(0);
        check(seattle.toString().equals("[5809844,\"Seattle\",\"WA\",\"US\",47.6062,-122.3321,\"Washington\"]"), "compact regional columns");
        check(data.cities("5809844", 1).getJSONArray("rows").length() == 0, "paged exact ID");
        check(data.cities("580984", 0).getInt("total") == 0, "numeric ID must not be a substring search");
        check(data.cities("", Integer.MAX_VALUE).getJSONArray("rows").length() == 0, "offset overflow");
        JSONArray brazil = data.cities("sao paulo br", 0).getJSONArray("rows");
        boolean found = false;
        for (int i=0; i<brazil.length(); i++) found |= "São Paulo".equals(brazil.getJSONArray(i).getString(1));
        check(found, "accent and country search");
    }
    static void ranking() throws Exception {
        JSONArray original = new JSONArray();
        for (int i=0; i<93; i++) {
            String name = i<45 ? "West Straße" : i<48 ? "Straße East" : "Straße";
            original.put(new JSONArray().put(i+1).put(name).put("").put("DE").put(0).put(0).put("Fixture").put(true));
        }
        byte[] bytes = fixture(original.toString());
        WeatherData data = new WeatherData(key -> { asset(key); return new ByteArrayInputStream(bytes); },pin(bytes));
        JSONObject page = data.cities(" STRASSE ", 40);
        check(page.getInt("total") == 93, "all ranked rows counted");
        JSONArray rows = page.getJSONArray("rows");
        check(rows.length() == 40, "page bound");
        for (int i=0; i<40; i++) {
            JSONArray row = rows.getJSONArray(i);
            check(row.getInt(0) == (i<5 ? 89+i : i<8 ? 46+i-5 : 1+i-8), "stable rank at offset " + i);
            check(row.length() == 8 && row.getBoolean(7), "homonym flag");
        }
        check(data.cities("fixture", 0).getInt("total") == 0, "region is display-only");
    }
    static final String OBS = "{\"city_id\":4294967295,\"city_name\":\"Fixture town\",\"weather_description\":\"été\",\"temp\":255,\"humidity\":100,\"updated_at\":8640000000000,\"weather_icon\":65535,\"private\":{\"unused\":[true]}}";
    static final long ID = 4294967295L;
    static byte[] body; static int status, calls; static long advertised = -1; static boolean timeout, slowHeaders;
    static Fake last;
    static IOException headerFailure, bodyFailure;
    static final javax.net.ssl.SSLSocketFactory DEFAULT_TLS=HttpsURLConnection.getDefaultSSLSocketFactory();
    static final javax.net.ssl.HostnameVerifier DEFAULT_NAMES=HttpsURLConnection.getDefaultHostnameVerifier();
    static final class Fake extends HttpsURLConnection {
        boolean disconnected, read;
        Fake(URL url) { super(url); calls++; last=this; }
        public void disconnect() { disconnected=true; }
        public boolean usingProxy() { return false; }
        public void connect() {}
        public int getResponseCode() throws IOException {
            check(url.toString().equals("https://app.tittlelight.com/api/v1/current_weather_short?id=4294967295"), "vendor endpoint");
            check("GET".equals(getRequestMethod()) && !getInstanceFollowRedirects() && !getUseCaches(), "GET/no redirects/no response cache");
            check("application/json".equals(getRequestProperty("Accept")) && getRequestProperties().size()==1, "only Accept, no credentials");
            check(HttpsURLConnection.getDefaultSSLSocketFactory()==DEFAULT_TLS, "unchanged global TLS");
            check(getHostnameVerifier()==DEFAULT_NAMES && HttpsURLConnection.getDefaultHostnameVerifier()==DEFAULT_NAMES, "keep hostname verification");
            check(getConnectTimeout()>0 && getConnectTimeout()<=8000 && getReadTimeout()>0 && getReadTimeout()<=8000, "timeouts");
            if (headerFailure!=null) throw headerFailure;
            if (timeout) throw new SocketTimeoutException();
            if (slowHeaders) try { Thread.sleep(10000); } catch (InterruptedException interrupted) { throw new InterruptedIOException(); }
            return status;
        }
        public long getContentLengthLong() { return advertised; }
        public InputStream getInputStream() throws IOException {
            read=true;
            if (bodyFailure!=null) throw bodyFailure;
            return new ByteArrayInputStream(body);
        }
        public String getCipherSuite() { throw new AssertionError(); }
        public Certificate[] getLocalCertificates() { throw new AssertionError(); }
        public Certificate[] getServerCertificates() { throw new AssertionError(); }
    }
    interface Attempt { void run() throws Exception; }
    static void fails(int status, String code, Attempt attempt) throws Exception {
        try { attempt.run(); } catch (WeatherData.Failure e) {
            check(status==e.status && code.equals(e.code), "unexpected service error: " + e); return;
        }
        throw new AssertionError("expected " + code);
    }
    static void directoryFailures() throws Exception {
        final int[] opens={0};
        byte[] ok=fixture("[[1,\"Town\",\"\",\"DE\",0,0]]");
        WeatherData data=new WeatherData(k -> {
            asset(k); if (++opens[0]==1) return new ByteArrayInputStream(ok) {
                public void close() throws IOException { throw new IOException("asset failed"); }
            };
            return new ByteArrayInputStream(ok);
        },pin(ok));
        for (String bad : new String[]{null,"q\0x","q\u007f","q\uFFFD",new String(new char[121]).replace('\0','x')})
            fails(400,"invalid_request",()->data.cities(bad,0));
        fails(400,"invalid_request",()->data.cities("",-1)); check(opens[0]==0,"invalid query read directory");
        fails(503,"catalog_unavailable",()->data.cities("",0));
        check(data.cities("1",0).getInt("total")==1 && opens[0]==2,"failed directory publication must retry");
        data.cities("",0); check(opens[0]==2,"directory loaded once on success");
        for (String bad : new String[]{"[[\"1\",\"Town\",\"\",\"DE\",0,0]]","[[1,\"Town\",\"\",\"DE\",\"0\",0]]","[[]]", "[]{}"}) {
            byte[] b=gzip(bad); WeatherData malformed=new WeatherData(k -> new ByteArrayInputStream(b));
            fails(503,"catalog_unavailable",()->lookup(malformed,1)); logged(1,"",0,"catalog");
        }
        WeatherData wrongPin=new WeatherData(k->new ByteArrayInputStream(ok));
        fails(503,"catalog_unavailable",()->lookup(wrongPin,1));
        check(calls==0,"catalog failure triggered network access");
    }
    static void raw(String text) { body=text.getBytes(StandardCharsets.UTF_8); }
    static JSONObject log;
    static JSONObject lookup(WeatherData data,long id) throws Exception {
        log=new JSONObject();
        return data.current(id,log);
    }
    static void logged(long id,String city,int status,String reason) throws Exception {
        check(log.length()==5 && id==log.getLong("id") && city.equals(log.getString("city")) &&
            status==log.getInt("status") && reason.equals(log.getString("reason")) &&
            log.getLong("ms")>=0 && log.getLong("ms")<=3600000,"expected "+reason+" for "+id+", got "+log);
    }
    static void transportFailure(WeatherData data, IOException error, String reason) throws Exception {
        headerFailure=error;
        try {
            fails(502,"weather_unavailable",()->lookup(data,ID));
            logged(ID,"Local label",0,reason);
            check(last.disconnected && !last.read,"failure before body");
        } finally { headerFailure=null; }
    }
    static void current() throws Exception {
        byte[] bytes=fixture("[[4294967295,\"Local label\",\"\",\"CA\",0,0]]");
        WeatherData data=new WeatherData(k -> {asset(k); return new ByteArrayInputStream(bytes);},pin(bytes));
        fails(400,"invalid_request",()->lookup(data,0)); fails(400,"invalid_request",()->lookup(data,ID+1));
        fails(404,"unknown_city",()->lookup(data,1)); check(calls==0,"unknown city contacted vendor"); logged(1,"",0,"unknown-city");
        raw(OBS); status=200; JSONObject o=lookup(data,ID); logged(ID,"Local label",200,"ok");
        check(o.length()==7 && o.getLong("city_id")==ID && !o.has("private") && o.getLong("updated_at")==8640000000000L
              && o.getLong("weather_icon")==65535 && o.getLong("temp")==255 && o.getLong("humidity")==100
              && "Fixture town".equals(o.getString("city_name")) && "été".equals(o.getString("weather_description")), "validated observation");
        check(last.disconnected && last.read,"connection cleanup");
        check(last.getSSLSocketFactory()!=DEFAULT_TLS, "Weather needs a connection-local TLS exception");
        CookieHandler.setDefault(new CookieManager());
        try { fails(502,"weather_unavailable",()->lookup(data,ID)); check(calls==1,"ambient cookie handler must block lookup"); }
        finally { CookieHandler.setDefault(null); }
        raw(OBS.replace("255,","0,").replace("100,","0,").replace("8640000000000,","1,").replace("65535,","0,"));
        check(lookup(data,ID).getInt("temp")==0 && calls==2,"fresh zero-bound observation");
        transportFailure(data,new UnknownHostException("private"),"dns");
        transportFailure(data,new ConnectException("private"),"refused");
        transportFailure(data,new NoRouteToHostException("private"),"offline");
        transportFailure(data,new javax.net.ssl.SSLHandshakeException("private"),"tls");
        transportFailure(data,new SocketException("private"),"connection");
        transportFailure(data,new InterruptedIOException("private"),"cancelled");
        transportFailure(data,new IOException("private"),"network");
        bodyFailure=new SocketTimeoutException("private");
        fails(504,"weather_unavailable",()->lookup(data,ID)); logged(ID,"Local label",200,"timeout");
        bodyFailure=null;
        for (String[] bad : new String[][]{{"4294967295","1"},{"4294967295","\"4294967295\""},{"255,","256,"},{"255,","2.5,"},{"255,","\"1\","},
              {"255,","true,"},{"100,","101,"},{"100,","-1,"},{"8640000000000,","8640000000001,"},{"8640000000000,","0,"},
              {"65535,","65536,"},{"65535,","null,"},{"\"été\"","4"},{"été","\u00a0"},{"été","\\u0085"},{"été","\\u200e"},
              {"Fixture town",""},{"Fixture town",new String(new char[257]).replace('\0','a')},{"été","\\x61"}, {"\"temp\":255,",""}}) {
            raw(OBS.replace(bad[0],bad[1])); fails(502,"weather_unavailable",()->lookup(data,ID)); check(last.disconnected,"invalid response cleanup");
            logged(ID,"Local label",200,bad[1].equals("1") ? "wrong-city" : bad[1].equals("\\x61") ? "invalid-json" : "invalid-data");
        }
        for (String bad : new String[]{"{",OBS+"{}",OBS.replace("\"temp\"","'temp'"),OBS.replace("255,","0255,")}) {
            raw(bad); fails(502,"weather_unavailable",()->lookup(data,ID)); logged(ID,"Local label",200,"invalid-json");
        }
        raw(OBS); body[OBS.indexOf("Fixture town")]=(byte)0xff; fails(502,"weather_unavailable",()->lookup(data,ID));
        logged(ID,"Local label",200,"invalid-json");
        raw(OBS); for (int bad : new int[]{204,301,302,307,401,404,407,500}) {
            status=bad; fails(502,"weather_unavailable",()->lookup(data,ID)); check(!last.read && last.disconnected,"status before body");
            logged(ID,"Local label",status,bad>=300 && bad<400 ? "redirect" : "http");
        }
        status=200; advertised=16385; fails(502,"weather_unavailable",()->lookup(data,ID)); check(!last.read,"oversized header must not read body"); logged(ID,"Local label",200,"oversize");
        advertised=-1; byte[] original=body; body=Arrays.copyOf(body,16384); Arrays.fill(body,original.length,body.length,(byte)' ');
        check(lookup(data,ID).length()==7,"exact body size limit");
        body=Arrays.copyOf(body,16385); body[16384]=' '; fails(502,"weather_unavailable",()->lookup(data,ID));
        logged(ID,"Local label",200,"oversize");
        timeout=true; fails(504,"weather_unavailable",()->lookup(data,ID)); check(last.disconnected,"timeout cleanup");
        logged(ID,"Local label",0,"timeout");
        timeout=false; slowHeaders=true; raw(OBS); long begin=System.nanoTime();
        fails(504,"weather_unavailable",()->lookup(data,ID));
        logged(ID,"Local label",0,"timeout"); check(log.getLong("ms")>=7800,"missing elapsed lookup duration");
        check(System.nanoTime()-begin<9500000000L && last.disconnected && !last.read,"8-second total deadline, even before headers finish");
    }
    public static void main(String[] args) throws Exception {
        URL.setURLStreamHandlerFactory(protocol -> new URLStreamHandler() {
            protected URLConnection openConnection(URL u) { check("https".equals(protocol),"non-HTTPS connection"); return new Fake(u); }
        }); // Even a regressed production URL cannot cause a live request.
        ranking(); directory(args[0]); directoryFailures(); current(); System.out.println("PASS: offline Weather catalog and vendor fixtures");
    }
}
