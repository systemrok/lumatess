package local.lumatess.preview;

import android.util.JsonReader;
import android.util.JsonToken;
import java.io.*;
import java.net.URL;
import java.net.SocketTimeoutException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import javax.net.ssl.HttpsURLConnection;
import java.util.regex.Matcher;
import java.text.Normalizer;
import java.util.Arrays;
import java.util.Locale;
import java.util.concurrent.*;
import java.util.regex.Pattern;
import java.util.zip.GZIPInputStream;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Read-only Weather data; no device transport or selection state. Call off the UI thread. */
final class WeatherData {
    interface AssetSource { InputStream open(String key) throws IOException; }
    static final class Failure extends IOException {
        final int status;
        final String code;
        Failure(int status, String code, String message) { super(message); this.status = status; this.code = code; }
    }
    private static Failure invalid() { return new Failure(400, "invalid_request", "Invalid Weather request."); }
    private static final int PAGE = 40, MAX_CATALOG_BYTES = 32*1024*1024, MAX_ROWS = 300000;
    private static final Pattern MARK = Pattern.compile("\\p{M}+"), QUERY_CONTROL = Pattern.compile("[\\p{Cc}\\uFFFD]"),
        SPACE = Pattern.compile("[\\p{Zs}\\t-\\r\\u2028\\u2029\\uFEFF]+"), DECIMAL = Pattern.compile("0|[1-9][0-9]*");
    private final AssetSource assets;
    private Directory indexed;
    WeatherData(AssetSource assets) { this.assets = assets; }

    private static String fold(String text) {
        String lower = Normalizer.normalize(text, Normalizer.Form.NFKD).toLowerCase(Locale.ROOT);
        return MARK.matcher(lower).replaceAll("").replace("ß", "ss");
    }
    private static boolean safeDecimal(String text) {
        return DECIMAL.matcher(text).matches() && (text.length() < 16 ||
            (text.length() == 16 && text.compareTo("9007199254740991") <= 0));
    }

    // Keep compact UTF-8 rows, primitive offsets/IDs and a single folded key per row;
    // never retain the parsed 209k-row JSONArray tree or a list of matched row objects.
    private static final class Packed extends ByteArrayOutputStream {
        JSONArray row(int begin, int end) throws JSONException {
            return new JSONArray(new String(buf, begin, end-begin, StandardCharsets.UTF_8));
        }
    }
    private static final class Directory {
        final Packed packed = new Packed();
        int count;
        int[] ids = new int[256], offsets = new int[257];
        String[] keys = new String[256];
        void append(JSONArray row, long id, String key) throws IOException {
            if (count >= MAX_ROWS) throw new IOException();
            if (count == keys.length) {
                int n = Math.min(MAX_ROWS, count*2);
                keys = Arrays.copyOf(keys,n); ids = Arrays.copyOf(ids,n); offsets = Arrays.copyOf(offsets,n+1);
            }
            byte[] encoded = row.toString().getBytes(StandardCharsets.UTF_8);
            if (encoded.length > MAX_CATALOG_BYTES-packed.size()) throw new IOException();
            packed.write(encoded); ids[count] = (int)id; keys[count] = key; offsets[++count] = packed.size();
        }
        JSONArray row(int i) throws JSONException { return packed.row(offsets[i], offsets[i+1]); }
        int find(long id) {
            for (int i=0; i<count; i++) if ((ids[i] & 0xffffffffL)==id) return i;
            return -1;
        }
    }
    // Bound decompressed input even when the catalog is malformed (e.g. all whitespace).
    private static final class Capped extends FilterInputStream {
        int left;
        Capped(InputStream in, int max) { super(in); left = max; }
        @Override public int read() throws IOException {
            int b = super.read(); if (b != -1 && --left < 0) throw new IOException(); return b;
        }
        @Override public int read(byte[] buffer, int off, int len) throws IOException {
            int n = super.read(buffer,off,Math.min(len,left+1));
            if (n>0 && (left-=n)<0) throw new IOException(); return n;
        }
    }
    private static String text(JsonReader in) throws IOException {
        if (in.peek()!=JsonToken.STRING) throw new IOException();
        return in.nextString();
    }
    private synchronized Directory directory() throws Failure {
        if (indexed != null) return indexed;
        Directory fresh = new Directory();
        try (InputStream raw = assets.open("studio/weather/cities.gz");
             JsonReader in = new JsonReader(new InputStreamReader(new Capped(new GZIPInputStream(raw), MAX_CATALOG_BYTES), StandardCharsets.UTF_8.newDecoder()))) {
            in.beginArray();
            while (in.hasNext()) {
                in.beginArray();
                long id = integer(in,1,0xffffffffL);
                String name=text(in), state=text(in), country=text(in);
                JSONArray row = new JSONArray().put(id).put(name).put(state).put(country);
                for (int col=4; col<=5; col++) {
                    if (in.peek()!=JsonToken.NUMBER) throw new IOException();
                    row.put(in.nextDouble());
                }
                if (in.hasNext()) row.put(text(in));
                if (in.hasNext()) row.put(in.nextBoolean());
                in.endArray();
                fresh.append(row, id, fold(name+'\0'+state+' '+country+' '+id));
            }
            in.endArray();
            if (in.peek()!=JsonToken.END_DOCUMENT) throw new IOException();
        } catch (IOException | JSONException | RuntimeException e) {
            throw new Failure(503, "catalog_unavailable", "Weather directory unavailable.");
        }
        return indexed = fresh;
    }
    private static JSONObject page(int total, JSONArray rows) throws JSONException {
        return new JSONObject().put("total",total).put("rows",rows);
    }
    JSONObject cities(String query, int start) throws Failure, JSONException {
        if (query==null || query.length()>120 || QUERY_CONTROL.matcher(query).find() || start<0) throw invalid();
        String phrase=SPACE.matcher(fold(query)).replaceAll(" ").trim();
        Directory d=directory(); JSONArray rows=new JSONArray();
        if (phrase.isEmpty()) {
            for (int i=start; i<d.count && rows.length()<PAGE; i++) rows.put(d.row(i));
            return page(d.count,rows);
        }
        if (safeDecimal(phrase)) {
            int i=d.find(Long.parseLong(phrase));
            if (i>=0 && start==0) rows.put(d.row(i));
            return page(i>=0 ? 1 : 0,rows);
        }
        String[] terms=phrase.split(" "); byte[] rank=new byte[d.count]; int[] totals=new int[4];
        for (int i=0; i<d.count; i++) {
            String key=d.keys[i]; boolean match=true;
            for (String term:terms) if (!key.contains(term)) { match=false; break; }
            if (match) {
                int r=key.startsWith(phrase) ? (key.charAt(phrase.length())=='\0' ? 1 : 2) : 3;
                rank[i]=(byte)r; totals[r]++;
            }
        }
        for (int r=1; r<=3 && rows.length()<PAGE; r++) {
            if (start>=totals[r]) { start-=totals[r]; continue; }
            for (int i=0; i<rank.length && rows.length()<PAGE; i++) if (rank[i]==r) {
                if (start>0) start--; else rows.put(d.row(i));
            }
        }
        return page(totals[1]+totals[2]+totals[3],rows);
    }

    private static final String VENDOR = "https://app.tittlelight.com/api/v1/current_weather_short?id=";
    private static final int MAX_RESPONSE = 16384, TIMEOUT_MS = 8000;
    private static Failure unavailable(boolean timeout) {
        return new Failure(timeout ? 504 : 502,"weather_unavailable","Current weather unavailable for this location.");
    }
    private static long integer(JsonReader in, long min, long max) throws IOException {
        if (in.peek()!=JsonToken.NUMBER) throw new IOException(); // nextDouble alone also accepts quoted numbers.
        double v=in.nextDouble();
        if (v<min || v>max || v!=(long)v) throw new IOException();
        return (long)v;
    }
    private static String label(JsonReader in) throws IOException {
        String s=text(in);
        if (s.isEmpty() || s.length()>256 || SPACE.matcher(s).matches()) throw new IOException();
        for (int i=0; i<s.length();) {
            int cp=s.codePointAt(i), type=Character.getType(cp); i+=Character.charCount(cp);
            if (type==Character.CONTROL || type==Character.FORMAT) throw new IOException();
        }
        return s;
    }
    // Android JsonReader enforces structure, but its string lexer also accepts non-JSON escapes.
    // Validate lexical tokens across the complete bounded body (including ignored vendor fields).
    private static final Pattern JSON_TOKEN = Pattern.compile(
        "[{}\\[\\],:]|[ \\t\\r\\n]++|\"(?:[^\\x00-\\x1f\"\\\\]++|\\\\(?:[\"\\\\/bfnrt]|u[0-9a-fA-F]{4}))*+\"|" +
        "(?:true|false|null|-?(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)(?=[ \\t\\r\\n,}\\]]|$)");
    private static JSONObject observation(byte[] bytes, long id) throws IOException, JSONException {
        String json=StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString();
        if (json.startsWith("\uFEFF")) json=json.substring(1);
        Matcher lexer=JSON_TOKEN.matcher(json);
        for (int pos=0; pos<json.length(); pos=lexer.end()) {
            if (!lexer.region(pos,json.length()).lookingAt()) throw new IOException();
        }
        JSONObject out=new JSONObject();
        try (JsonReader in=new JsonReader(new StringReader(json))) {
            in.beginObject();
            while (in.hasNext()) {
                String key=in.nextName();
                switch(key) {
                    case "city_id": out.put(key,integer(in,id,id)); break;
                    case "city_name": case "weather_description": out.put(key,label(in)); break;
                    case "temp": out.put(key,integer(in,0,255)); break;
                    case "humidity": out.put(key,integer(in,0,100)); break;
                    case "updated_at": out.put(key,integer(in,1,8640000000000L)); break;
                    case "weather_icon": out.put(key,integer(in,0,65535)); break;
                    default: in.skipValue();
                }
            }
            in.endObject();
            if (in.peek()!=JsonToken.END_DOCUMENT || out.length()!=7) throw new IOException();
            return out;
        }
    }
    // A socket read timeout alone can be continually reset by a trickling peer. Bound
    // the entire exchange and never queue stale lookups or spawn unbounded workers.
    private static final ExecutorService FETCH = new ThreadPoolExecutor(0, 2, 10, TimeUnit.SECONDS,
        new SynchronousQueue<Runnable>(), task -> {
            Thread t=new Thread(task,"studio-weather-https"); t.setDaemon(true); return t;
        });
    private static JSONObject fetch(HttpsURLConnection c, long id) throws IOException, JSONException {
        if (c.getResponseCode()!=200 || c.getContentLengthLong()>MAX_RESPONSE) throw new IOException();
        if (Thread.currentThread().isInterrupted()) throw new InterruptedIOException();
        try (InputStream in=new Capped(c.getInputStream(),MAX_RESPONSE)) {
            ByteArrayOutputStream body=new ByteArrayOutputStream(); byte[] buf=new byte[2048];
            for (int n; (n=in.read(buf))!=-1;) {
                if (Thread.currentThread().isInterrupted()) throw new InterruptedIOException();
                body.write(buf,0,n);
            }
            return observation(body.toByteArray(),id);
        }
    }
    JSONObject current(long cityId) throws Failure {
        if (cityId<1 || cityId>0xffffffffL) throw invalid();
        if (directory().find(cityId)<0) throw new Failure(404,"unknown_city","Location not in the Weather directory.");
        HttpsURLConnection c=null; Future<JSONObject> request=null;
        try {
            c=(HttpsURLConnection)new URL(VENDOR+cityId).openConnection();
            c.setRequestMethod("GET"); c.setRequestProperty("Accept","application/json");
            c.setInstanceFollowRedirects(false); c.setUseCaches(false);
            c.setConnectTimeout(TIMEOUT_MS); c.setReadTimeout(TIMEOUT_MS);
            final HttpsURLConnection connection=c;
            request=FETCH.submit(()->fetch(connection,cityId));
            return request.get(TIMEOUT_MS,TimeUnit.MILLISECONDS);
        } catch (TimeoutException timeout) { throw unavailable(true); }
        catch (ExecutionException e) { throw unavailable(e.getCause() instanceof SocketTimeoutException); }
        catch (InterruptedException e) { Thread.currentThread().interrupt(); throw unavailable(false); }
        catch (IOException | RuntimeException e) { throw unavailable(false); }
        finally {
            if (request!=null) request.cancel(true);
            if (c!=null) c.disconnect();
        }
    }
}
