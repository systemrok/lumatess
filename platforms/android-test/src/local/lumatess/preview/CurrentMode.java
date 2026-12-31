package local.lumatess.preview;

import java.io.InputStream;
import java.io.IOException;
import java.net.Socket;
import java.util.concurrent.*;

/** Optional read-only snapshot; never a source of selection or command authority. */
final class CurrentMode {
    private CurrentMode() {}
    interface Connection { void connect(Socket socket,long deadline) throws IOException; }

    private static final ScheduledThreadPoolExecutor worker=new ScheduledThreadPoolExecutor(1,r->{
        Thread t=new Thread(r,"current-mode-read");t.setDaemon(true);return t;
    });
    static { worker.setRemoveOnCancelPolicy(true); }

    private static int remaining(long deadline) throws IOException {
        long ms=TimeUnit.NANOSECONDS.toMillis(deadline-System.nanoTime());
        if (ms<=0) throw new java.net.SocketTimeoutException();
        return (int)ms;
    }

    static final class Snapshot {
        final String label,replyHex;
        final long presetId;
        final int presetVersion;
        Snapshot(String label,String replyHex,long presetId,int presetVersion){
            this.label=label;this.replyHex=replyHex;this.presetId=presetId;this.presetVersion=presetVersion;
        }
    }

    // Only the private bridge uses the option; never coerce JSON strings or numbers.
    static boolean captureRequested(Object requested,Object option)throws IOException {
        if(option==null)return false;
        if(!Boolean.TRUE.equals(requested) || !Boolean.TRUE.equals(option))throw new IOException("Invalid probe reply option.");
        return true;
    }

    static Snapshot query(Object requested,boolean capture,Connection connection) {
        if (!Boolean.TRUE.equals(requested)) return null;
        long deadline=System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(900);
        // Route lookup and writes have no socket timeout. The caller owns the socket
        // so it can cut off the whole operation, including an already-started write.
        try (Socket socket=new Socket(java.net.Proxy.NO_PROXY)) {
            Future<Snapshot> result=worker.submit(()->{
                remaining(deadline);
                connection.connect(socket,deadline);
                remaining(deadline);
                socket.getOutputStream().write(new byte[]{0x70,5,13,10});
                return read(socket,deadline,capture);
            });
            try { return result.get(deadline-System.nanoTime(),TimeUnit.NANOSECONDS); }
            finally { result.cancel(true); }
        } catch (ExecutionException e) {
            if (e.getCause() instanceof Error) throw (Error)e.getCause();
            return null;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();return null;
        } catch (IOException | TimeoutException | SecurityException unavailable) { return null; }
    }

    private static Snapshot read(Socket socket,long deadline,boolean capture) throws IOException {
        InputStream input=socket.getInputStream();
        // One extra byte detects a coalesced suffix without waiting for EOF on a live Tittle.
        byte[] frame=new byte[21];
        int n=0,need=3;
        while(n<need) {
            socket.setSoTimeout(remaining(deadline));
            int count=input.read(frame,n,frame.length-n);
            if (count<0) return null;
            n+=count;
            if (n>=3) {
                if (frame[0]!=0x70 || frame[1]!=5) return null;
                need=capture && frame[2]==0 ? 10 : frame[2]==16 ? 14 : 20;
            }
        }
        remaining(deadline);
        for(int i=need-7;i<need-2;i++) if(frame[i]!=(byte)255) return null;
        if(frame[need-2]!=13 || frame[need-1]!=10)return null;
        String name=label(frame[2]&255,frame[3]);
        if(name==null && !(need==10 && n==10))return null;
        // Preserve the existing label even if a peer appended data; never export such a read.
        String hex=null;
        if(capture && n==need){
            StringBuilder text=new StringBuilder(2*n);
            for(int i=0;i<n;i++)text.append(Character.forDigit((frame[i]&255)>>>4,16)).append(Character.forDigit(frame[i]&15,16));
            hex=text.toString();
        }
        // Record fields are independent of raw byte capture. Never retain the frame.
        boolean record=n==20 && (frame[2]==0x20 || frame[2]==0x30 || frame[2]==0x40);
        return new Snapshot(name,hex,record ? java.nio.ByteBuffer.wrap(frame).getInt(6)&0xffffffffL : -1,
                            record ? frame[10]&255 : -1);
    }

    private static String label(int mode, byte setting) {
        switch (mode) {
            case 0x10: return setting==0 ? "Lamp (off)" : "Lamp";
            case 0x20: return "Animation";
            case 0x90: return "Paint";
            case 0x30: return "Clock";
            case 0x40: return "Music";
            case 0x50: return "Mood lighting";
            default: return null;
        }
    }
}
