package local.lumatess.preview;

import java.io.*;
import java.net.*;
import java.util.Arrays;
import java.util.concurrent.*;

/** One already-connected, Wi-Fi-bound socket owned by one explicit start. */
final class ModeSocket implements CachedModes.Session {
    private final Socket socket;
    private static final ScheduledThreadPoolExecutor timer=new ScheduledThreadPoolExecutor(1,r->{Thread t=new Thread(r,"mode-write-cutoff");t.setDaemon(true);return t;});
    static {timer.setRemoveOnCancelPolicy(true);}
    private final java.util.function.Consumer<String> lightProgress;
    ModeSocket(Socket socket){this(socket,null);}
    ModeSocket(Socket socket,java.util.function.Consumer<String> progress){this.socket=socket;this.lightProgress=progress;}
    static final class NoReply extends SocketTimeoutException {}
    public void close(){try{socket.close();}catch(IOException ignored){}}
    private static int remaining(long end)throws SocketTimeoutException {
        long ns=end-System.nanoTime();if(ns<=0)throw new SocketTimeoutException();
        return (int)(1+(ns-1)/1_000_000L);
    }
    public byte[] exchange(byte[] packet,long end,CachedModes.Guard guard)throws IOException{
        return exchangeWire(packet,end,guard,null);
    }
    @Override public byte[] exchangeSelection(byte[] packet,long end,CachedModes.Guard guard,AnalogClockTrace trace)throws IOException{
        try{return exchangeWire(packet,end,guard,trace);}
        catch(EOFException e){if(trace!=null)trace.outcome="eof";throw e;}
        catch(SocketTimeoutException e){if(trace!=null)trace.outcome="timeout";throw e;}
        catch(IOException e){if(trace!=null && trace.outcome.equals("unverified"))trace.outcome="io-error";throw e;}
        finally{if(trace!=null)trace.endExchange();}
    }
    private byte[] exchangeWire(byte[] packet,long end,CachedModes.Guard guard,AnalogClockTrace trace)throws IOException{
        InputStream in=socket.getInputStream();OutputStream out=socket.getOutputStream();
        boolean weather=packet[0]==(byte)0xb0;
        int max=packet[0]==0x60?29:(packet[0]==0x24 || weather)?6:7;
        byte[] b=new byte[max+1];int n=0;
        // Never consume a queued unsolicited reply as acknowledgement of a new write.
        if(in.available()!=0)throw new IOException("Unexpected device data before request.");
        guard.check();remaining(end);
        // SO_TIMEOUT bounds reads, not a blocked write. Close the socket at this step's deadline.
        ScheduledFuture<?> stop=timer.schedule(this::close,Math.max(0,end-System.nanoTime()),TimeUnit.NANOSECONDS);
        boolean light=lightProgress!=null && packet[0]==0x10;
        try{
            remaining(end);
            if(light)lightProgress.accept("unknown"); // write/flush can fail after a prefix.
            if(trace!=null)trace.writing();
            out.write(packet);
            if(trace!=null)trace.flushing();
            out.flush();
            if(trace!=null)trace.reading();
            if(light)lightProgress.accept("sent-unverified");
        }finally{stop.cancel(false);}
        for(;;){
            int count;
            try{socket.setSoTimeout(remaining(end));count=in.read(b,n,b.length-n);}
            catch(SocketTimeoutException timeout){if(n==0)throw new NoReply();throw timeout;}
            if(count<0)throw new EOFException();
            n+=count;
            if(trace!=null && count>0)trace.received(b,n);
            remaining(end);
            if(n>max){if(trace!=null)trace.outcome="oversized";throw new IOException("Oversized device reply.");}
            boolean frame=packet[0]==0x60?(n==27 || n==29):packet[0]==0x24?n==6:n>=4;
            if(frame && b[n-2]==13 && b[n-1]==10){
                if(weather && in.available()!=0)throw new IOException("Extended Weather reply.");
                return Arrays.copyOf(b,n);
            }
            if(n==max){if(trace!=null)trace.outcome="malformed";throw new IOException("Malformed device reply.");}
        }
    }
}
