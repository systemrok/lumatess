package local.lumatess.preview;

import java.io.IOException;
import java.net.SocketTimeoutException;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;
import java.util.function.LongSupplier;

/** One worker, one authorized post-setup probe. Never renew the caller's deadline. */
final class SelectionWindow {
    private static final long SETTLE=TimeUnit.MILLISECONDS.toNanos(500);
    private static final long SLICE=TimeUnit.SECONDS.toNanos(4);
    private static final long POLL=TimeUnit.MILLISECONDS.toNanos(50);
    interface Sleep {void nanos(long duration)throws InterruptedException;}
    private final LongSupplier clock;
    private final Sleep sleep;
    private final long deadline;
    private boolean started,canRetry;

    SelectionWindow(long deadline){this(deadline,System::nanoTime,TimeUnit.NANOSECONDS::sleep);}
    SelectionWindow(long deadline,LongSupplier clock,Sleep sleep){
        this.deadline=deadline;this.clock=clock;this.sleep=sleep;
    }
    long end(){return deadline;}
    long begin(BooleanSupplier cancelled)throws IOException {
        if(started)throw new IllegalStateException();
        started=true;
        settle(cancelled);
        long now=clock.getAsLong();
        // With a shortened visit, keep one full remaining attempt rather than two tiny ones.
        canRetry=deadline-now>=2*SLICE+SETTLE;
        return canRetry?now+SLICE:deadline;
    }
    boolean retryAfterSilence(BooleanSupplier cancelled)throws IOException {
        if(!canRetry)return false;
        canRetry=false;
        if(deadline-clock.getAsLong()<SETTLE+SLICE)return false;
        settle(cancelled);
        return deadline-clock.getAsLong()>=SLICE;
    }
    private void settle(BooleanSupplier cancelled)throws IOException {
        long ready=clock.getAsLong()+SETTLE;
        if(ready>=deadline)throw new SocketTimeoutException();
        while(!cancelled.getAsBoolean()){
            long now=clock.getAsLong();
            if(now>=deadline)throw new SocketTimeoutException();
            if(now>=ready)return;
            try{sleep.nanos(Math.min(POLL,ready-now));}
            catch(InterruptedException interrupted){Thread.currentThread().interrupt();throw new IOException(interrupted);}
        }
        throw new IOException("Selection cancelled.");
    }
}
