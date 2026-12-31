package local.lumatess.preview;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.Arrays;
import java.util.concurrent.TimeUnit;

/** A single transaction on the selected Wi-Fi stream. No generic ACK, cache fill or retry. */
final class WeatherSender {
    private WeatherSender() {}
    private static final byte[] ACK={0,0,(byte)0xb0,0,13,10}, ACK_25={0,0,13,10};
    private static long step(long end){return Math.min(end,System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(2500));}

    static void send(long id,int icon,int temp,int humidity,int brightness,String unit,
                     CachedModes.Guard current,ControlTarget.StatusCheck identity,CachedModes.Link link)throws IOException {
        if(id<1 || id>0xffffffffL || icon<0 || icon>65535 || temp<0 || temp>255 || humidity<0 || humidity>100 ||
                brightness<0 || brightness>255 || !("C".equals(unit) || "F".equals(unit)))
            throw new CachedModes.Failure("invalid_request","Invalid Weather request. Nothing sent.");
        // Retail >BIHBBBB4x2s. Temperature already carries the vendor's offset, even for °F.
        byte[] command=ByteBuffer.allocate(17).put((byte)0xb0).putInt((int)id).putShort((short)icon)
            .put((byte)temp).put((byte)humidity).put((byte)brightness).put((byte)("F".equals(unit)?1:0))
            .putInt(0).put((byte)13).put((byte)10).array();
        final long end=System.nanoTime()+TimeUnit.SECONDS.toNanos(5);
        final boolean[] attempted={false}; // Mark at the transport's before-write boundary, not at open.
        CachedModes.Guard check=()->{
            try {current.check();link.requireLan();current.check();}
            catch(IOException changed){throw new CachedModes.Failure("selection_changed",attempted[0]?
                "Selection changed; Weather outcome unknown. No retry.":"Selection changed. No Weather command sent.");}
        };
        check.check();
        try(CachedModes.Session session=link.open(step(end))){
            TittleStatus.Reply fresh=TittleStatus.parse(session.exchange(TittlePackets.status(),step(end),check));
            if(!fresh.firmware.startsWith("2."))throw new IOException("Unsupported firmware.");
            identity.accept(fresh);
            boolean shortWeatherAck="2.5".equals(fresh.firmware);
            CachedModes.Guard beforeWrite=()->{check.check();attempted[0]=true;};
            byte[] reply=shortWeatherAck?session.exchangeWeather25(command,step(end),beforeWrite):session.exchange(command,step(end),beforeWrite);
            check.check();
            if(!Arrays.equals(reply,ACK) && !(shortWeatherAck && Arrays.equals(reply,ACK_25)))throw new IOException("Unexpected Weather reply.");
        }catch(CachedModes.Failure e){throw e;}
        catch(IOException e){
            check.check();
            throw attempted[0]?new CachedModes.Failure("weather_ack_unverified","Weather acknowledgement not verified. The display may have changed. No retry."):
                new CachedModes.Failure("status_unverified","Tittle status not verified. No Weather command sent.");
        }
    }
}
