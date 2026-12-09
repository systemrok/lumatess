package local.lumatess.preview;

import java.util.Collections;
import java.util.Map;

/** Offline tests: no Context, sockets, threads or emulator. */
public final class SavedDevicesTest {
    static void check(boolean value, String why) { if (!value) throw new AssertionError(why); }
    static final String A = "192.168.5.4", B = "10.0.1.3";
    static TittleStatus.Reply reply() throws Exception {
        byte[] frame = new byte[27]; frame[0]=0x60; frame[1]=2; frame[2]=10; frame[6]='A'; frame[25]=13; frame[26]=10;
        return TittleStatus.parse(frame);
    }
    public static void main(String[] args) throws Exception {
        SavedDevices s = new SavedDevices(Collections.emptyMap());
        SavedDevices.Request checkA = s.beginCheck(A);
        check(s.names().isEmpty() && s.preferred() == null, "starting check is not selection");
        check(s.verified(checkA,reply()), "current, verified reply is accepted");
        check(A.equals(s.preferred()) && "A".equals(s.names().get(A)), "successful check remembers address and name");
        Map<String,?> disk = s.snapshot();
        SavedDevices restart = new SavedDevices(disk);
        check(A.equals(restart.preferred()) && restart.names().equals(s.names()), "preferred and saved survive reopen");
        SavedDevices.Request stale = s.beginCheck(B);
        SavedDevices.Request scan = s.beginDiscovery();
        check(stale.getAsBoolean() && !s.verified(stale,reply()), "replaced request cannot replace preference");
        check(!s.verified(scan,reply()), "scan token cannot select or save even with a parsed reply");
        check(s.finish(scan) && !s.finish(scan), "scan completion is single-use");
        check(s.snapshot().equals(disk), "discovery has no durable effects");
        SavedDevices.Request failed = s.beginCheck(B);
        check(!s.verified(failed,null) && s.finish(failed), "missing reply never accepted");
        check(!s.verified(failed,reply()) && A.equals(s.preferred()), "failure preserves preferred and rejects late success");
        SavedDevices.Request detached = s.beginCheck(B);
        s.cancel(); check(detached.getAsBoolean() && !s.verified(detached,reply()), "detached request cannot save");
        SavedDevices.Request badEdit = s.beginCheck(B);
        try { s.beginCheck("public.example"); throw new AssertionError("unchecked hostname"); } catch (java.io.IOException expected) {}
        check(!s.verified(badEdit,reply()) && s.snapshot().equals(disk), "invalid replacement cannot preserve old request");
        SavedDevices.Request replacement = s.beginCheck(B);
        check(s.verified(replacement,reply()) && !s.verified(replacement,reply()), "only fresh manual check may select once");
        check(s.names().size()==2 && B.equals(s.preferred()), "successful replacement keeps old saved address");
        check(!s.rename("192.168.9.9","Unknown"), "rename cannot create entries");
        for (String invalid : new String[]{"", "  ", "One\nTwo", "Spoof\u202ename", new String(new char[65]).replace('\0','x')})
            check(!s.rename(B,invalid), "invalid display name rejected");
        check(s.rename(B,"  Studio device  ") && "Studio device".equals(s.names().get(B)), "rename locally");
        s.verified(s.beginCheck(B),reply());
        s = new SavedDevices(s.snapshot());
        check("Studio device".equals(s.names().get(B)) && B.equals(s.preferred()), "rename survives recheck and restart");
        SavedDevices.Request forgotten = s.beginCheck(A);
        check(s.forget(A) && !s.verified(forgotten,reply()) && B.equals(s.preferred()), "forget cannot resurrect or unset another preference");
        check(s.forget(B) && new SavedDevices(s.snapshot()).preferred()==null && s.names().isEmpty(), "forgetting preferred clears selection");
        java.util.HashMap<String,Object> corrupt = new java.util.HashMap<>();
        corrupt.put("preferred",A); corrupt.put(A,"bad\nname"); corrupt.put(B,3); corrupt.put("8.8.8.8","Public");
        s = new SavedDevices(corrupt);
        check(s.preferred()==null && s.names().isEmpty(), "malformed private storage is not restored");
        System.out.println("PASS: verified-only selection, cancellation, restart, rename, forget, and corrupt storage");
    }
}
