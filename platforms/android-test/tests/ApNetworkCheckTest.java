package local.lumatess.preview;
import java.util.Arrays;
import java.util.Collections;
import java.util.concurrent.atomic.AtomicInteger;

/** Android observations are substituted here; there is no radio, OS permission change, or network traffic. */
public class ApNetworkCheckTest {
    static void check(boolean ok){if(!ok)throw new AssertionError();}
    static void expect(ApNetworkCheck.Reason reason, ApNetworkCheck.Read<?> read) throws Exception {
        try { read.get(); throw new AssertionError("allowed " + reason); }
        catch (ApNetworkCheck.Failure f) { if (f.reason != reason) throw new AssertionError(f); }
    }
    public static void main(String[] args) throws Exception {
        String cellular="cell", ap="wifi", radio="02:11:22:33:44:55";
        check(ap.equals(ApNetworkCheck.pick(Collections.singletonList(ap), false, null))); // cellular default is not a credential route
        expect(ApNetworkCheck.Reason.NOT_DEFAULT, () -> ApNetworkCheck.pick(Collections.singletonList(ap),false,cellular)); // home scan still uses default
        expect(ApNetworkCheck.Reason.VPN, () -> ApNetworkCheck.pick(Collections.singletonList(ap),true,null));
        expect(ApNetworkCheck.Reason.MULTIPLE_WIFI, () -> ApNetworkCheck.pick(Arrays.asList(ap,"other"),false,null));
        expect(ApNetworkCheck.Reason.NO_WIFI, () -> ApNetworkCheck.pick(Collections.emptyList(),false,null));
        expect(ApNetworkCheck.Reason.SSID_HIDDEN, () -> ApNetworkCheck.radio("<unknown ssid>","Tittle-AP",radio));
        expect(ApNetworkCheck.Reason.WRONG_SSID, () -> ApNetworkCheck.radio("\"Tittle-ap\"","Tittle-AP",radio));
        expect(ApNetworkCheck.Reason.BSSID_HIDDEN, () -> ApNetworkCheck.radio("\"Tittle-AP\"","Tittle-AP","02:00:00:00:00:00"));
        ApNetworkCheck.Observations<String,String> observations=new ApNetworkCheck.Observations<>();
        observations.info(cellular,"unrelated");observations.blocked(cellular,false);
        expect(ApNetworkCheck.Reason.PENDING,()->observations.current(ap));
        observations.info(ap,radio);
        expect(ApNetworkCheck.Reason.PENDING,()->observations.current(ap));
        observations.blocked(ap,true);expect(ApNetworkCheck.Reason.BLOCKED,()->observations.current(ap));
        observations.blocked(ap,false);check(radio.equals(observations.current(ap)));
        observations.lost(ap);expect(ApNetworkCheck.Reason.PENDING,()->observations.current(ap));
        observations.info(ap,null);observations.blocked(ap,false);expect(ApNetworkCheck.Reason.NO_INFO,()->observations.current(ap));
        // Even a correct observation delivered after the deadline cannot open the form.
        expect(ApNetworkCheck.Reason.PENDING, () -> ApNetworkCheck.await(() -> {
            try {Thread.sleep(30);}catch(InterruptedException e){throw new AssertionError(e);}return ap;
        }, ()->false,10));
        AtomicInteger attempts=new AtomicInteger();
        check(ap.equals(ApNetworkCheck.await(() -> {if(attempts.incrementAndGet()==1)throw new ApNetworkCheck.Failure(ApNetworkCheck.Reason.PENDING);return ap;}, ()->false,500)));
        for(ApNetworkCheck.Reason transientReason: Arrays.asList(ApNetworkCheck.Reason.NO_INFO,ApNetworkCheck.Reason.SSID_HIDDEN,ApNetworkCheck.Reason.BSSID_HIDDEN,ApNetworkCheck.Reason.WRONG_SSID)){
            attempts.set(0);
            check(ap.equals(ApNetworkCheck.await(()->{if(attempts.incrementAndGet()==1)throw new ApNetworkCheck.Failure(transientReason);return ap;},()->false,500)));
            attempts.set(0);
            expect(transientReason,()->ApNetworkCheck.await(()->{if(attempts.incrementAndGet()==1)throw new ApNetworkCheck.Failure(transientReason);return ap;},()->false,500,false));
        }
        attempts.set(0);
        expect(ApNetworkCheck.Reason.GATEWAY, () -> ApNetworkCheck.await(() -> {if(attempts.incrementAndGet()==1)throw new ApNetworkCheck.Failure(ApNetworkCheck.Reason.GATEWAY);return ap;}, ()->false,500,false));
        check(attempts.get()==1); // a failed write gate is not silently retried
        attempts.set(0);
        expect(ApNetworkCheck.Reason.CANCELLED, () -> ApNetworkCheck.await(() -> {attempts.incrementAndGet();throw new ApNetworkCheck.Failure(ApNetworkCheck.Reason.PENDING);}, ()->attempts.get()>0,500));
        expect(ApNetworkCheck.Reason.PENDING, () -> ApNetworkCheck.await(() -> {throw new ApNetworkCheck.Failure(ApNetworkCheck.Reason.PENDING);}, ()->false,25));
        System.out.println("PASS: non-default Wi-Fi, home default constraint, ambiguity/VPN, redactions, delayed callback, timeout and cancellation");
    }
}
