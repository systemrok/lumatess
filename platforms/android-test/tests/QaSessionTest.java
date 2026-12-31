package local.lumatess.preview;

import java.util.concurrent.atomic.AtomicLong;

public final class QaSessionTest {
    static int tests;
    static void require(boolean b) { if (!b) throw new AssertionError(); tests++; }
    public static void main(String[] args) throws Exception {
        String root="https://offline.lumatess.invalid/";
        require("studio.html".equals(QaSession.assetKey(root+"studio.html",true,false)));
        require("studio.html".equals(QaSession.assetKey(root+"studio.html#lamp",true,true)));
        require("studio.js".equals(QaSession.assetKey(root+"studio.js",false,false)));
        require(QaSession.assetKey(root+"studio.html#lamp",true,false)==null);
        require(QaSession.assetKey(root+"studio.html#lamp",false,true)==null);
        require(QaSession.assetKey("https://external.invalid/studio.html#lamp",true,true)==null);
        for(String bad:new String[]{"studio.html#clock","studio.html?setupReturn=1#lamp","studio.html#lamp/../x",
                "studio.js#lamp","studio.html%23lamp","../studio.html","studio.html#lamp#lamp","studio.html?x","other.html#lamp"}) {
            require(QaSession.assetKey(root+bad,true,true)==null);
        }
        AtomicLong now=new AtomicLong(5);
        QaSession expired=new QaSession(now::get,100);
        require(expired.allow("interfaces"));
        now.set(105);
        require(!expired.allow("interfaces")); // equality is expired
        now.set(5); require(!expired.live());
        QaSession cold=new QaSession(now::get,100);
        require(!cold.allow("probe"));require(!cold.live());
        for(String op:new String[]{"scan","light","rename","off","studio/modes/start","studio/device/play","studio/weather/start","unknown",""}) {
            QaSession denied=new QaSession(now::get,100);
            require(!denied.allow(op) && !denied.live());
        }
        QaSession out=new QaSession(now::get,100);
        require(!out.report("reload",true) && !out.live());
        QaSession late=new QaSession(now::get,100);
        require(late.report("startup",true)); now.addAndGet(101);
        require(!late.live() && !late.done());
        QaSession bad=new QaSession(now::get,100);
        require(!bad.report("startup",false) && !bad.live());
        QaSession dup=new QaSession(now::get,100);
        require(dup.report("startup",true) && !dup.report("startup",true) && !dup.live());
        QaSession run=new QaSession(now::get,100);
        require(run.allow("studio/weather/current") && run.allow("studio/weather/cities"));
        require(!run.reload());
        for(String id:QaSession.STEPS) {
            require(run.report(id,true));require(id.equals(run.next()));run.accept(id);
        }
        require(run.done() && run.reload());
        require(!run.report("startup",true) && !run.done());
        QaSession rollback=new QaSession(now::get,100);
        now.decrementAndGet();require(!rollback.live());
        System.out.println(tests+" assertions passed");
    }
}
