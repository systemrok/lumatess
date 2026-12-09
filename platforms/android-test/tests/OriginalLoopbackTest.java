package local.lumatess.preview;

import java.io.*;
import java.net.*;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;

/** Real TCP sockets only inside this fixture: the production connector is not modified. */
public class OriginalLoopbackTest {
    static final byte[] STATUS={0x60,2,10,0,1,1,'C','u','b','e',0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,13,10};
    static final byte[] QUERY={0x60,1,0,13,10};
    static void run(Path root, OriginalSlots slots, String slug, String scenario) throws Exception {
        InetAddress loop=InetAddress.getByAddress(new byte[]{127,0,0,1});
        String mac="02:11:22:33:44:55";
        List<byte[]> packets=new ArrayList<>(), replies=new ArrayList<>();
        packets.add(QUERY); replies.add(STATUS);
        Path wire=root.resolve("wire").resolve(slug);
        packets.add(Files.readAllBytes(wire.resolve("0.bin")));
        replies.add(scenario.equals("cached")?new byte[]{0,0,0x20,0,13,10}:scenario.equals("ambiguous")?new byte[]{0,0,0x20,2,13,10}:new byte[]{0,0,0x20,1,1,13,10});
        if(scenario.equals("upload")) for(int i=1;Files.isRegularFile(wire.resolve(i+".bin"));i++){
            packets.add(Files.readAllBytes(wire.resolve(i+".bin")));replies.add(new byte[]{0,(byte)(i-1),0x24,0,13,10});
        }
        try(ServerSocket local=new ServerSocket(0,1,loop)){
            local.setSoTimeout(3000); ExecutorService executor=Executors.newSingleThreadExecutor();
            try{
                Future<Void> checked=executor.submit(()->{
                    for(int i=0;i<packets.size();i++)try(Socket incoming=local.accept()){
                        if(!incoming.getInetAddress().equals(loop))throw new AssertionError("non-loopback peer");
                        incoming.setSoTimeout(3000);byte[] got=new byte[packets.get(i).length];
                        new DataInputStream(incoming.getInputStream()).readFully(got);
                        if(!Arrays.equals(got,packets.get(i)))throw new AssertionError("Wire mismatch at "+i);
                        incoming.getOutputStream().write(replies.get(i));
                    }
                    local.setSoTimeout(200);
                    try(Socket unexpected=local.accept()){throw new AssertionError("Unexpected retry");}catch(SocketTimeoutException expected){}
                    return null;
                });
                try{
                    OriginalPlayer.Result r=OriginalPlayer.play((k,n)->Files.readAllBytes(root.resolve(k)),slots,"192.168.4.20",mac,mac,TittleStatus.parse(STATUS),slug,193,scenario.equals("cached"),()->{},end->mac,end->new Socket(loop,local.getLocalPort()),phase->{});
                    if(scenario.equals("ambiguous")||r.uploadPackets!=packets.size()-2)throw new AssertionError(scenario);
                }catch(OriginalPlayer.Failure e){if(!scenario.equals("ambiguous")||!e.code.equals("invalid_reply"))throw e;}
                checked.get(5,TimeUnit.SECONDS);
            }finally{executor.shutdownNow();}
        }
    }
    public static void main(String[] args)throws Exception{
        Path root=Paths.get(args[0]);OriginalSlots slots=new OriginalSlots(Files.createTempDirectory(root,"loop-ledger").toFile());
        run(root,slots,"pocket-loom","upload");run(root,slots,"pocket-loom","cached");run(root,slots,"prism-tide","ambiguous");
        System.out.println("Ephemeral IPv4 loopback: byte-matched Pocket Loom upload and owned cache hit; ambiguous Prism Tide selection stopped with no upload/reconnect.");
    }
}
