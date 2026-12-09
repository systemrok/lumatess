package local.lumatess.preview;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;
import org.json.*;

/** Authority for packaged stock binary uploads. Neither the request nor gallery metadata
 * can add a title, select a file, or authorize replacement bytes. */
final class OriginalCatalog {
    private static final class Pin {
        final String slug,sha; final int size;
        Pin(String slug,int size,String sha){this.slug=slug;this.size=size;this.sha=sha;}
    }
    // Reviewed app/resources/originals/manifest.json playback projection. Keep retired lanes retired.
    private static final Pin[] PINS={
        new Pin("magnetic-sand",684,"f930c09001a8729371be824e46a378e96875faa8cf8408165765ea446249d1cd"),
        new Pin("spiral-comet",416,"853a5c95da49feb9027047dcd365e997cfe8d7249fa74da112cc6913ed1929b8"),
        new Pin("prism-tide",560,"4e58c1c25dd1d600785cf3b53948222b0a3c67235e9b0e6f8e250fc5401d0b37"),
        new Pin("neon-relay",888,"5c5a651028444e96521e00c1223b01dd14f3bc79ad0a1a1e2b15962cbdb237a5"),
        new Pin("snow-globe-at-midnight",420,"7fd7492fa0f3f638be4decf3928c9355e7155b4ec389e86e910a821ee6af086a"),
        new Pin("pocket-loom",2328,"29a52300906b2008ddc8703fc4775d42a0848f1fe551a62aa9ff5905c4526d58"),
        new Pin("lighthouse-keeper",1900,"c2cc07d7f942739a87673bc6da0b841014fbf4e4bc58b465a98f83e574670ba9")
    };
    private static final String FACTORY_IDS="85fbd25b00686843bf87e8b55d3f4804a44014bdbf6bc96d1d7c4edfe88b2c11";
    final byte[] payload; final String sha; final Set<Integer> factory;
    private OriginalCatalog(byte[] data,String sha,Set<Integer> factory){payload=data;this.sha=sha;this.factory=Collections.unmodifiableSet(factory);}
    private static Pin pin(String slug){for(Pin pin:PINS)if(pin.slug.equals(slug))return pin;return null;}
    private static String hash(byte[] data){
        try{StringBuilder s=new StringBuilder();for(byte b:MessageDigest.getInstance("SHA-256").digest(data))s.append(String.format(Locale.ROOT,"%02x",b&255));return s.toString();}
        catch(NoSuchAlgorithmException impossible){throw new AssertionError(impossible);}
    }
    private static IOException invalid(){return new IOException("Bundled animation inventory or bytes failed verification. Nothing sent.");}
    static OriginalCatalog load(CachedModes.Assets assets,String slug)throws IOException{
        Pin requested=pin(slug);if(requested==null)throw new IOException("Unknown Lumatess Original. Nothing sent.");
        try{
            String raw=new String(assets.read("gallery/catalog.js",4*1024*1024),StandardCharsets.US_ASCII);
            String prefix="window.LUMATESS_CATALOG=";if(!raw.startsWith(prefix)||!raw.endsWith(";\n"))throw invalid();
            JSONObject catalog=new JSONObject(raw.substring(prefix.length(),raw.length()-2));
            JSONArray rows=catalog.getJSONArray("originals");Set<String> seen=new HashSet<>();
            if(rows.length()!=PINS.length)throw invalid();
            for(int i=0;i<rows.length();i++){
                JSONObject row=rows.getJSONObject(i);Pin p=pin(row.getString("key"));
                if(p==null || !seen.add(p.slug) || !p.sha.equals(row.get("sha256")) || !Boolean.TRUE.equals(row.get("scene"))
                    || !("originals/"+p.slug+".bin").equals(row.get("binary")))throw invalid();
            }
            TreeSet<Integer> ids=new TreeSet<>();rows=catalog.getJSONArray("factory");if(rows.length()!=138)throw invalid();
            for(int i=0;i<rows.length();i++){
                Object id=rows.getJSONObject(i).get("animationId");if(!(id instanceof Integer)||!ids.add((Integer)id))throw invalid();
            }
            StringBuilder serialized=new StringBuilder();for(int id:ids){if(serialized.length()!=0)serialized.append(',');serialized.append(id);}
            if(!FACTORY_IDS.equals(hash(serialized.toString().getBytes(StandardCharsets.US_ASCII))))throw invalid();
            byte[] data=assets.read("gallery/originals/"+requested.slug+".bin",requested.size);
            if(data.length!=requested.size || !requested.sha.equals(hash(data)))throw invalid();
            return new OriginalCatalog(data,requested.sha,ids);
        }catch(JSONException|IOException e){throw invalid();}
    }
}
