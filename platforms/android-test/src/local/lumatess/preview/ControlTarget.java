package local.lumatess.preview;

import java.io.IOException;

/** Identity evidence for an ordinary control, not authority to own a persistent slot. */
final class ControlTarget {
    interface StatusCheck {void accept(TittleStatus.Reply status)throws IOException;}
    // A short ACK has no opcode. Accept it only following full status and our single
    // light command on the SAME verified TCP stream (not two connections to one IP).
    static byte[] light(CachedModes.Session session,byte[] packet,CachedModes.Guard current,StatusCheck check)throws IOException {
        long end=System.nanoTime()+java.util.concurrent.TimeUnit.MILLISECONDS.toNanos(3500);
        return light(session,packet,current,check,end);
    }
    static byte[] light(CachedModes.Session session,byte[] packet,CachedModes.Guard current,
                        StatusCheck check,long end)throws IOException {
        check.accept(TittleStatus.parse(session.exchange(TittlePackets.status(),end,current)));
        current.check();
        String unconfirmed="Light acknowledgement not verified; the display may have changed. No retry sent.";
        byte[] ack;
        try{ack=session.exchange(packet,end,current);}catch(IOException missing){throw new IOException(unconfirmed,missing);}
        if(!TittlePackets.lightAcknowledged(ack,true))throw new IOException(unconfirmed);
        return ack;
    }
    private static boolean conflict(String a,String b){return !a.isEmpty() && !b.isEmpty() && !a.equalsIgnoreCase(b);}
    static void verify(TittleStatus.Reply selected,TittleStatus.Reply fresh,String prior,String expected,String observed)throws IOException {
        if(conflict(prior,observed)||conflict(expected,observed))throw new IOException("Device identity changed. Nothing sent.");
        if(!selected.name.equals(fresh.name)||!selected.firmware.equals(fresh.firmware))throw new IOException("Device status changed. Probe again. Nothing sent.");
    }
}
