package local.lumatess.preview;

import java.util.function.LongSupplier;

/** A process-local, non-renewable run. No operator policy is read from the page. */
final class QaSession {
    static final String[] STEPS = ("startup tabs lamp wheel favorite brightness clock faces music effects " +
        "sensitivity new-music animation factory originals preview weather short-query city-results unit " +
        "settings logs closed reload persisted").split(" ");
    /** WebView may keep the current route fragment on a full document reload.
     * Accept only the harness's Lamp reload, after the runner acknowledged its barrier. */
    static final String ORIGIN="https://offline.lumatess.invalid/";
    static final String PAGE=ORIGIN+"studio.html";
    static String assetKey(String url,boolean mainFrame,boolean reload) {
        if (mainFrame) {
            if (PAGE.equals(url) || (reload && (PAGE+"#lamp").equals(url))) return "studio.html";
            return null;
        }
        if (!url.startsWith(ORIGIN)) return null;
        String key=url.substring(ORIGIN.length()).split("\\?",2)[0];
        return key.matches("[A-Za-z0-9_-]+(?:[./][A-Za-z0-9_-]+)*") ? key : null;
    }
    final long end;
    private final LongSupplier clock;
    private long last;
    private int index;
    private boolean stopped, reloading;
    private String pending;

    QaSession(LongSupplier clock, long duration) {
        this.clock=clock;
        last=clock.getAsLong();
        if (last<0 || duration<=0 || duration>120000) throw new IllegalArgumentException();
        end=Math.addExact(last,duration);
    }
    synchronized void stop() { stopped=true; notifyAll(); }
    synchronized boolean live() {
        long now=clock.getAsLong();
        if (now<last || now>=end) stop();
        last=now;
        return !stopped;
    }
    synchronized boolean allow(String op) {
        if (!"interfaces".equals(op) && !"studio/weather/current".equals(op) &&
            !"studio/weather/cities".equals(op)) stop();
        return live();
    }
    synchronized boolean report(String id,boolean pass) {
        if (!live() || !pass || pending!=null || index>=STEPS.length || !STEPS[index].equals(id)) {
            stop(); return false;
        }
        pending=id; notifyAll(); return true;
    }
    synchronized String next() throws InterruptedException {
        while (live() && pending==null && index<STEPS.length) wait(Math.min(200,end-last));
        if (!live() || pending==null) throw new IllegalStateException();
        return pending;
    }
    synchronized void accept(String id) {
        if (!live() || pending==null || !pending.equals(id)) { stop(); throw new IllegalStateException(); }
        if ("reload".equals(id)) reloading=true;
        index++; pending=null;
    }
    synchronized String stage() { return index<STEPS.length?STEPS[index]:"finish"; }
    synchronized boolean reload() { return reloading; }
    synchronized boolean done() { return live() && index==STEPS.length; }
}
