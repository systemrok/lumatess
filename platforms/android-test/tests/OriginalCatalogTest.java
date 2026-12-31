package local.lumatess.preview;

import java.nio.file.*;
import java.nio.charset.StandardCharsets;
import java.io.IOException;
import java.util.Arrays;

public class OriginalCatalogTest {
    static byte[] asset(Path base,String key,int limit)throws IOException{
        byte[] actual=Files.readAllBytes(base.resolve(key));
        if(actual.length>limit)throw new IOException("limit");
        return actual;
    }
    interface Attempt {void run() throws Exception;}
    static void refused(Attempt attempt)throws Exception{
        try{attempt.run();}catch(IOException expected){return;}
        throw new AssertionError("Expected refusal");
    }
    public static void main(String[] args)throws Exception{
        Path root=Paths.get(args[0]), originals=Paths.get(args[1]);
        String[] slugs={"magnetic-sand","spiral-comet","prism-tide","neon-relay","snow-globe-at-midnight","pocket-loom","lighthouse-keeper","droplight"};
        for(String slug:slugs){
            OriginalCatalog c=OriginalCatalog.load((k,n)->asset(root,k,n),slug);
            assert c.factory.size()==138 && c.factory.contains(94) && c.factory.contains(6265);
            assert Arrays.equals(c.payload,Files.readAllBytes(originals.resolve(slug+"/animation.bin")));
        }
        refused(()->OriginalCatalog.load((k,n)->asset(root,k,n),"../magnetic-sand"));
        for(String mutation:new String[]{"id","slug","hash","path","payload","size"}){
            refused(()->OriginalCatalog.load((k,n)->{
                byte[] b=asset(root,k,n);
                if(k.endsWith("catalog.js")){
                    String s=new String(b,StandardCharsets.US_ASCII), bad=s;
                    if(mutation.equals("id"))bad=s.replace("\"animationId\":94,","\"animationId\":10000000,");
                    if(mutation.equals("slug"))bad=s.replace("\"key\":\"prism-tide\"","\"key\":\"new-title\"");
                    if(mutation.equals("hash"))bad=s.replace("4e58c1c25dd1d600","4e58c1c25dd1d601");
                    if(mutation.equals("path"))bad=s.replace("originals/prism-tide.bin","originals/pocket-loom.bin");
                    if(!mutation.equals("size") && !mutation.equals("payload"))assert !s.equals(bad):mutation;
                    return bad.getBytes(StandardCharsets.US_ASCII);
                }
                if(mutation.equals("payload"))b[0]^=1;
                if(mutation.equals("size"))return Arrays.copyOf(b,b.length-1);
                return b;
            },"magnetic-sand"));
        }
        System.out.println("Verified eight packaged gallery assets, Factory exclusion inventory and tamper refusals.");
    }
}
