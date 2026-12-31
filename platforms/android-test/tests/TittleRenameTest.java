package local.lumatess.preview;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;

/** In-memory, request-driven TCP stream. Never opens a network connection. */
public final class TittleRenameTest {
    static final String IP="10.77.0.91", MAC="02:0d:0a:00:00:91", OLD="Desk", NAME="A ~!1234567890123456";
    static byte[] status(String name){
        byte[] b=new byte[29];b[0]=0x60;b[1]=2;b[2]=10;b[4]=1;b[5]=5;b[27]=13;b[28]=10;
        byte[] text=name.getBytes(StandardCharsets.UTF_8);System.arraycopy(text,0,b,6,text.length);return b;
    }
    static byte[] frame(int op, String name, byte... suffix){
        byte[] text=name.getBytes(StandardCharsets.UTF_8), b=new byte[text.length+5+suffix.length];
        b[0]=0x70;b[1]=(byte)op;System.arraycopy(text,0,b,2,text.length);
        System.arraycopy(suffix,0,b,3+text.length,suffix.length);b[b.length-2]=13;b[b.length-1]=10;return b;
    }
    static byte[] info(String name){return frame(3,name,new byte[]{2,13,10,0,0,(byte)0x91,10,77,0,91});}
    static void check(boolean ok,String why){if(!ok)throw new AssertionError(why);}
    static class Peer extends Socket {
        final List<byte[]> sent=new ArrayList<>();
        final byte[][] replies={status(OLD),info(OLD),{0,0,13,10},status(NAME),info(NAME)};
        int opens,closes,staleAt=-1,failWrite=-1;boolean closed,silent;long identityAt,gap;
        List<Integer> sessions=new ArrayList<>();
        ByteArrayInputStream pending=new ByteArrayInputStream(new byte[0]);
        public void setSoTimeout(int ms){check(ms>0 && ms<=10000,"bounded read");}
        public void close(){if(!closed)closes++;closed=true;}
        public OutputStream getOutputStream(){return new OutputStream(){
            public void write(int b){throw new AssertionError("expected whole request");}
            public void write(byte[] b)throws IOException{
                check(!closed && pending.available()==0,"one request at a time");
                sent.add(b.clone());sessions.add(opens);
                if(sent.size()==2)identityAt=System.nanoTime();
                if(sent.size()==3)gap=System.nanoTime()-identityAt;
                if(sent.size()==failWrite)throw new SocketTimeoutException("private detail");
                pending=new ByteArrayInputStream(silent && sent.size()==3?new byte[0]:replies[sent.size()-1]);
            }
        };}
        public InputStream getInputStream(){return new InputStream(){
            public int available(){return pending.available();}
            public int read(){return pending.read();}
            public int read(byte[] b,int start,int n)throws IOException{
                if(silent && sent.size()==3)throw new SocketTimeoutException();
                return pending.read(b,start,Math.min(1,n));
            }
        };}
        String receipt;
        final byte[] selected=status(OLD);
        Peer firmware(int minor){
            selected[2]=replies[0][2]=replies[3][2]=(byte)minor;
            return this;
        }
        TittleStatus.Reply run(String mac,String name)throws IOException{
            TittleRename.Result result=TittleRename.send(TittleStatus.privateIP(IP),mac,name,TittleStatus.parse(selected),
                ()->{if(sent.size()==staleAt)throw new IOException("private detail");},
                end->{check(opens==closes,"close before readback");opens++;closed=false;return new ModeSocket(this);});
            receipt=result.ack;return result.device;
        }
    }
    static void refuse(Peer p,boolean attempted)throws Exception{
        try{p.run(MAC,NAME);throw new AssertionError("unverified rename succeeded");}
        catch(IOException expected){
            String reason=expected.getMessage();
            check(reason!=null && !reason.contains("private detail") && reason.contains(attempted?"unconfirmed":"not sent"),
                "ambiguous or unsafe error: "+reason);
        }
        int writes=0;for(byte[] b:p.sent)if(b[0]==0x70 && b[1]==2)writes++;
        check(writes==(attempted?1:0) && p.opens==p.closes && p.opens<=2 && p.closed,"unexpected write, retry or socket leak");
    }
    // Every case owns its peer, streams, clock observations and guard. Never split
    // a transaction across workers or replace the real production timing gates.
    interface Case { void run() throws Exception; }

    static void runCases(Map<String,Case> cases,int workers)throws Exception{
        if(workers<1 || workers>6 || cases.isEmpty())throw new IllegalArgumentException("rename case plan");
        ExecutorService pool=Executors.newFixedThreadPool(workers);
        CompletionService<String> results=new ExecutorCompletionService<>(pool);
        Set<String> pending=new HashSet<>(cases.keySet());
        try{
            for(Map.Entry<String,Case> entry:cases.entrySet()){
                String id=entry.getKey();Case task=entry.getValue();
                results.submit(()->{
                    try{task.run();}
                    catch(Exception|AssertionError e){throw new AssertionError("rename case: "+id,e);}
                    return id;
                });
            }
            for(int i=0;i<cases.size();i++)check(pending.remove(results.take().get()),"unexpected result");
            check(pending.isEmpty(),"missing rename case");
        }finally{
            pool.shutdownNow();
            check(pool.awaitTermination(12,TimeUnit.SECONDS),"rename worker did not stop");
        }
    }

    static void negative()throws Exception{
        Map<String,Case> cases=new LinkedHashMap<>();
        for(int at:new int[]{0,3}){
            String phase=at==0?"before-":"after-";
            cases.put(phase+"pad",()->{
                Peer pad=new Peer();pad.replies[at][26]=1;refuse(pad,at>0);
            });
            for(int field:new int[]{0,1,2,6,27,28}){
                cases.put(phase+"status-"+field,()->{
                    Peer p=new Peer();p.replies[at][field]^=1;refuse(p,at>0);
                });
            }
            cases.put(phase+"old",()->{
                Peer old=new Peer();old.replies[at][2]=5;refuse(old,at>0);
            });
            cases.put(phase+"short",()->{
                Peer shortStatus=new Peer();shortStatus.replies[at]=Arrays.copyOf(shortStatus.replies[at],27);
                shortStatus.replies[at][25]=13;shortStatus.replies[at][26]=10;refuse(shortStatus,at>0);
            });
            int n=new Peer().replies[at+1].length;
            for(int field:new int[]{0,1,2,n-13,n-12,n-7,n-6,n-3,n-2,n-1}){
                cases.put(phase+"info-"+field,()->{
                    Peer p=new Peer();p.replies[at+1][field]^=1;refuse(p,at>0);
                });
            }
        }
        cases.put("wrong",()->{
            Peer wrong=new Peer();wrong.replies[3]=status(OLD);wrong.replies[4]=info(OLD);refuse(wrong,true);
        });
        for(int i=0;i<5;i++){
            final int at=i;
            cases.put("eof-"+at,()->{
                Peer eof=new Peer();eof.replies[at]=new byte[0];
                if(at==2)check(NAME.equals(eof.run(MAC,NAME).name) && eof.sent.size()==5,"no reply still needs readback");
                else refuse(eof,at>=2);
            });
            cases.put("extra-"+at,()->{
                Peer extra=new Peer();extra.replies[at]=Arrays.copyOf(extra.replies[at],extra.replies[at].length+1);refuse(extra,at>=2);
            });
            cases.put("timeout-"+at,()->{
                Peer timeout=new Peer();timeout.failWrite=at+1;refuse(timeout,at>=2);
            });
        }
        for(int i=1;i<=5;i++){
            final int at=i;
            cases.put("stale-"+at,()->{
                Peer stale=new Peer();stale.staleAt=at;refuse(stale,at>2);
            });
        }
        int index=0;
        for(byte[] ack:new byte[][]{{0,1,13,10},{0,0,13},{0,0,13,10,0,0,13,10}}){
            cases.put("ack-"+index++,()->{
                Peer p=new Peer();p.replies[2]=ack;refuse(p,true);check(p.sent.size()==3,"continued after invalid ACK");
            });
        }
        check(cases.size()==62,"negative case inventory");
        int workers=Integer.parseInt(System.getProperty("rename.workers","6"));
        runCases(cases,workers);
        System.out.println("RENAME_OK "+workers+" "+String.join(",",cases.keySet()));
    }
    static void firmware25()throws Exception{
        Peer boundary=new Peer().firmware(5);
        TittleStatus.Reply result=boundary.run(MAC,NAME);
        check("2.5".equals(result.firmware) && NAME.equals(result.name) && "received".equals(boundary.receipt),"2.5 verified name");
        check(boundary.gap>=2_000_000_000L && boundary.sessions.equals(Arrays.asList(1,1,1,2,2)) &&
              Arrays.equals(boundary.sent.get(2),frame(2,NAME)),"2.5 single 20-byte write then fresh socket");
        Peer same=new Peer().firmware(5);
        check("2.5".equals(same.run(MAC,OLD).firmware) && same.sent.size()==2 && "not-needed".equals(same.receipt),"2.5 unchanged");
        Peer drift=new Peer().firmware(5);drift.replies[3][2]=10;refuse(drift,true);
        Peer mismatch=new Peer().firmware(5);mismatch.replies[0][2]=10;refuse(mismatch,false);
        for(int minor:new int[]{4,6,9,11}){
            Peer unsupported=new Peer().firmware(minor);
            try{unsupported.run(MAC,NAME);throw new AssertionError("unsupported firmware");}catch(IOException expected){}
            check(unsupported.opens==0,"unsupported firmware opened socket");
        }
    }
    public static void main(String[] args)throws Exception{
        firmware25();
        for(String bad:new String[]{"", " "," leading","trailing ","A\0B","A\rB","A\nB","A\tB","A\u007fB","Caf\u00e9",NAME+"!",null}){
            Peer p=new Peer();
            try{p.run(MAC,bad);throw new AssertionError("name accepted");}catch(IOException expected){}
            check(p.opens==0,"invalid name reached transport");
        }
        for(String bad:new String[]{"", "02:00", "00:00:00:00:00:00", "01:00:00:00:00:00",MAC+" ",MAC.toUpperCase(Locale.ROOT),null}){
            Peer p=new Peer();
            try{p.run(bad,NAME);throw new AssertionError("MAC accepted");}catch(IOException expected){}
            check(p.opens==0,"invalid MAC reached transport");
        }
        Peer shortName=new Peer();shortName.replies[3]=status("!");shortName.replies[4]=info("!");
        check(shortName.run(MAC,"!").name.equals("!"),"one byte");
        Peer peer=new Peer(); TittleStatus.Reply result=peer.run(MAC,NAME);
        check(NAME.length()==20 && NAME.equals(result.name) && "2.10".equals(result.firmware),"fresh readback");
        byte[] status={0x60,1,0,13,10}, info={0x70,3,13,10};
        check(peer.sessions.equals(Arrays.asList(1,1,1,2,2)) && peer.closes==2 && peer.closed && Arrays.deepEquals(peer.sent.toArray(),
            new byte[][]{status,info,frame(2,NAME),status,info}),"same-stream preflight and write; fresh readback connection");
        Peer same=new Peer();same.replies[2]=status(OLD);same.replies[3]=info(OLD);
        check(same.run(MAC,OLD).name.equals(OLD) && same.sessions.equals(Arrays.asList(1,1)) &&
            Arrays.deepEquals(same.sent.toArray(),new byte[][]{status,info}),"already named: verify without rewriting");
        check(peer.gap>=2_000_000_000L,"missing two-second guard");
        Peer lost=new Peer();lost.silent=true;
        check(NAME.equals(lost.run(MAC,NAME).name) && lost.sessions.equals(Arrays.asList(1,1,1,2,2)),"silence with exact readback");
        check("missing".equals(lost.receipt) && "received".equals(peer.receipt) && "not-needed".equals(same.receipt),"distinct ACK and verified name");
        Peer different=new Peer();different.silent=true;different.replies[4][NAME.length()+3]^=2;refuse(different,true);
        negative();
        System.out.println("PASS: physical rename, one verified write stream, exact wire and fresh readback");
    }
}
