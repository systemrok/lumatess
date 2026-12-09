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

    static String query(Object requested,Connection connection) {
        if (!Boolean.TRUE.equals(requested)) return null;
        long deadline=System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(900);
        // Route lookup and writes have no socket timeout. The caller owns the socket
        // so it can cut off the whole operation, including an already-started write.
        try (Socket socket=new Socket(java.net.Proxy.NO_PROXY)) {
            Future<String> result=worker.submit(()->{
                remaining(deadline);
                connection.connect(socket,deadline);
                remaining(deadline);
                socket.getOutputStream().write(new byte[]{0x70,5,13,10});
                return read(socket,deadline);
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

    private static String read(Socket socket,long deadline) throws IOException {
        InputStream input=socket.getInputStream();
        byte[] frame=new byte[20];
        int need=3;
        for (int n=0;n<need;) {
            socket.setSoTimeout(remaining(deadline));
            int count=input.read(frame,n,need-n);
            if (count<0) return null;
            n+=count;
            if (n==3) {
                if (frame[0]!=0x70 || frame[1]!=5) return null;
                need=frame[2]==16 ? 14 : 20;
            }
        }
        remaining(deadline);
        for(int i=need-7;i<need-2;i++) if(frame[i]!=(byte)255) return null;
        return frame[need-2]==13 && frame[need-1]==10 ? label(frame[2]&255,frame[3]) : null;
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
