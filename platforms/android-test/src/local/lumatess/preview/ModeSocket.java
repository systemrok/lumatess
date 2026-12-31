package local.lumatess.preview;

import java.io.*;
import java.net.*;
import java.util.Arrays;
import java.util.concurrent.*;

/** One already-connected, Wi-Fi-bound socket owned by one explicit start. */
final class ModeSocket implements CachedModes.Session {
    // The standalone worker is dedicated to one operation. Do not inherit an observer in
    // deadline threads, unrelated reads or another bridge. Never hand it a write buffer.
    interface ReadObserver { void read(byte[] bytes,int offset,int count); }
    private static final ThreadLocal<ReadObserver> observer=new ThreadLocal<>();
    static void observe(ReadObserver current){observer.set(current);}
    static void stopObserving(){observer.remove();}
    static void received(byte[] bytes,int offset,int count){
        ReadObserver current=observer.get();
        if(current!=null && count>0)current.read(bytes,offset,count);
    }
    // Socket-local staging excludes identity exchanges and unsolicited data.
    private ReadObserver staged;
    ModeSocket stageControlReads(ReadObserver sink){staged=sink;return this;}
    private final Socket socket;
    private static final ScheduledThreadPoolExecutor timer=new ScheduledThreadPoolExecutor(1,r->{Thread t=new Thread(r,"mode-write-cutoff");t.setDaemon(true);return t;});
    static {timer.setRemoveOnCancelPolicy(true);}
    private final java.util.function.Consumer<String> lightProgress;
    private final CachedModes.Guard beforeLight;
    ModeSocket(Socket socket){this(socket,null);}
    ModeSocket(Socket socket,java.util.function.Consumer<String> progress){this(socket,progress,null);}
    ModeSocket(Socket socket,java.util.function.Consumer<String> progress,CachedModes.Guard beforeLight){
        this.socket=socket;this.lightProgress=progress;this.beforeLight=beforeLight;
    }
    static final class NoReply extends SocketTimeoutException {
        // A deadline before read, or a silent rename EOF, is not a probe read timeout.
        final boolean emptyRead;
        NoReply(){this(false);}
        private NoReply(boolean emptyRead){this.emptyRead=emptyRead;}
    }
    public void close(){try{socket.close();}catch(IOException ignored){}}
    private static int remaining(long end)throws SocketTimeoutException {
        long ns=end-System.nanoTime();if(ns<=0)throw new SocketTimeoutException();
        return (int)(1+(ns-1)/1_000_000L);
    }
    public byte[] exchange(byte[] packet,long end,CachedModes.Guard guard)throws IOException{
        return exchangeWire(packet,end,guard,null,false);
    }
    @Override public byte[] exchangeWeather25(byte[] packet,long end,CachedModes.Guard guard)throws IOException{
        return exchangeWire(packet,end,guard,null,true);
    }
    @Override public byte[] exchangeSelection(byte[] packet,long end,CachedModes.Guard guard,AnalogClockTrace trace)throws IOException{
        try{return exchangeWire(packet,end,guard,trace,false);}
        catch(EOFException e){if(trace!=null)trace.outcome="eof";throw e;}
        catch(SocketTimeoutException e){if(trace!=null)trace.outcome="timeout";throw e;}
        catch(IOException e){if(trace!=null && trace.outcome.equals("unverified"))trace.outcome="io-error";throw e;}
        finally{if(trace!=null)trace.endExchange();}
    }
    private byte[] exchangeWire(byte[] packet,long end,CachedModes.Guard guard,AnalogClockTrace trace,boolean shortWeatherAck)throws IOException{
        return exchangeWire(packet,end,guard,trace,shortWeatherAck,0);
    }
    // Bind the read-only identity request to the session that supplied the status.
    @Override public byte[] deviceInfo(Inet4Address target,int length,long end,CachedModes.Guard guard)throws IOException{
        if(!target.equals(socket.getInetAddress()) || socket.getPort()!=TittleStatus.PORT)
            throw new IOException("Identity peer changed.");
        return exchangeExact(new byte[]{0x70,3,13,10},length,end,guard);
    }
    // Only a full record can verify Music. Keep the status, readback and selection on this socket.
    @Override public void requireMusicPeer(String ip)throws IOException{
        if(!ip.equals(socket.getInetAddress().getHostAddress()) || socket.getPort()!=TittleStatus.PORT ||
            socket.getInputStream().available()!=0)throw new IOException("Unexpected Music peer or pending data.");
    }
    @Override public byte[] currentMusic(String ip,long end,CachedModes.Guard guard)throws IOException{
        requireMusicPeer(ip);
        return exchangeExact(new byte[]{0x70,5,13,10},20,end,guard);
    }
    // Device info must carry the exact UTF-8 status name.
    // Binary MAC/IP bytes may themselves contain CRLF, so never scan for a delimiter.
    byte[] exchangeExact(byte[] packet,int length,long end,CachedModes.Guard guard)throws IOException{
        if(length<4 || length>35)throw new IOException("Invalid reply size.");
        return exchangeWire(packet,end,guard,null,false,length);
    }
    private byte[] exchangeWire(byte[] packet,long end,CachedModes.Guard guard,AnalogClockTrace trace,boolean shortWeatherAck,int exact)throws IOException{
        return exchangeWire(packet,end,guard,trace,shortWeatherAck,exact,null);
    }
    // Optional nonblocking write-attempt marker. The network guard can pass and a
    // subsequent deadline or pending-input check can still reject before a write.
    byte[] exchangeExact(byte[] packet,int length,long end,CachedModes.Guard guard,CachedModes.Guard atWrite)throws IOException{
        if(length<4 || length>35)throw new IOException("Invalid reply size.");
        return exchangeWire(packet,end,guard,null,false,length,atWrite);
    }
    private byte[] exchangeWire(byte[] packet,long end,CachedModes.Guard guard,AnalogClockTrace trace,
                                boolean shortWeatherAck,int exact,CachedModes.Guard atWrite)throws IOException{
        if(packet[0]==0x60)TittleStatus.awaitStatus(socket.getInetAddress(),end);
        InputStream in=socket.getInputStream();OutputStream out=socket.getOutputStream();
        boolean weather=packet[0]==(byte)0xb0;
        int max=exact!=0?exact:packet[0]==0x60?29:(packet[0]==0x24 || weather)?6:7;
        byte[] b=new byte[max+1];int n=0;
        // Never consume a queued unsolicited reply as acknowledgement of a new write.
        if(in.available()!=0)throw new IOException("Unexpected device data before request.");
        remaining(end);
        // SO_TIMEOUT bounds reads, not a blocked write. Close the socket at this step's deadline.
        ScheduledFuture<?> stop=timer.schedule(this::close,Math.max(0,end-System.nanoTime()),TimeUnit.NANOSECONDS);
        boolean light=lightProgress!=null && packet[0]==0x10;
        try{
            remaining(end);
            guard.check(); // Final authorization immediately before a potentially partial write.
            if(packet[0]==0x10 || packet[0]==0x60 || (packet[0]==0x70 && (packet[1]==3 || packet[1]==5))){
                // The final link/selection check can take time even after status pacing.
                if(in.available()!=0)throw new IOException("Unexpected device data before request.");
                remaining(end);
            }
            if(packet[0]==0x10 && beforeLight!=null)beforeLight.check();
            if(light)lightProgress.accept("unknown"); // write/flush can fail after a prefix.
            if(trace!=null)trace.writing();
            if(atWrite!=null)atWrite.check();
            remaining(end); // Guards and diagnostics can outlive the timer.
            out.write(packet);
            if(trace!=null)trace.flushing();
            remaining(end);
            out.flush();
            if(trace!=null)trace.reading();
            if(light)lightProgress.accept("sent-unverified");
        }finally{stop.cancel(false);}
        for(;;){
            int count;
            boolean reading=false;
            try{socket.setSoTimeout(remaining(end));reading=true;count=in.read(b,n,b.length-n);}
            catch(SocketTimeoutException timeout){
                if(n==0 && reading && timeout.bytesTransferred==0)throw new NoReply(true);
                if(n==0)throw new NoReply();throw timeout;
            }
            // Only the exact four-byte rename exchange permits a silent EOF
            // after flush. Never reclassify a truncated response or upload.
            if(count<0 && n==0 && exact==4 && packet[0]==0x70 && packet[1]==2)throw new NoReply();
            if(count<0)throw new EOFException();
            ModeSocket.received(b,n,count);
            if(staged!=null && count>0 && exact==0 && (packet[0]==0x60 || packet[0]==0x10))staged.read(b,n,count);
            n+=count;
            if(trace!=null && count>0)trace.received(b,n);
            remaining(end);
            if(n>max){if(trace!=null)trace.outcome="oversized";throw new IOException("Oversized device reply.");}
            boolean frame=exact!=0?n==exact:packet[0]==0x60?(n==27 || n==29):packet[0]==0x24?n==6:
                weather?(n==6 || (shortWeatherAck && n==4 && b[0]==0 && b[1]==0)):n>=4;
            if(frame && b[n-2]==13 && b[n-1]==10){
                if((packet[0]==0x10 || weather || exact!=0) && in.available()!=0)throw new IOException("Extended device reply.");
                return Arrays.copyOf(b,n);
            }
            if(n==max){if(trace!=null)trace.outcome="malformed";throw new IOException("Malformed device reply.");}
        }
    }
}
