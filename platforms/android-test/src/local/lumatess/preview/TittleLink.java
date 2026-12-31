package local.lumatess.preview;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.Inet4Address;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

/** Explicit, user-initiated device commands. Every exchange is bound to the selected Wi-Fi network. */
final class TittleLink {
    private TittleLink() {}
    static final int PORT = 9999;
    static final long PLAY_BUDGET_MS = 60000;

    static byte[] exchange(Context context, Inet4Address target, byte[] packet, int maxReply, long deadline) throws IOException {
        ConnectivityManager cm = context.getSystemService(ConnectivityManager.class);
        Network network = WifiPeer.select(cm);
        return exchange(cm, network, target, packet, maxReply, deadline);
    }

    static byte[] exchange(ConnectivityManager cm, Network network, Inet4Address target, byte[] packet, int maxReply, long deadline) throws IOException {
        return exchange(cm,network,target,packet,maxReply,deadline,()->{});
    }

    static byte[] exchange(ConnectivityManager cm,Network network,Inet4Address target,byte[] packet,int maxReply,long deadline,CachedModes.Guard beforeWrite)throws IOException {
        return exchange(cm,network,target,packet,maxReply,deadline,beforeWrite,null);
    }

    private static byte[] exchange(ConnectivityManager cm,Network network,Inet4Address target,byte[] packet,int maxReply,long deadline,CachedModes.Guard beforeWrite,Consumer<String> progress)throws IOException {
        Socket socket = new Socket(Proxy.NO_PROXY);
        try {
            Inet4Address local = WifiPeer.require(cm, network, target);
            network.bindSocket(socket);
            socket.bind(new InetSocketAddress(local, 0));
            socket.connect(new InetSocketAddress(target, PORT), remaining(deadline));
            if(packet[0]==0x60)TittleStatus.awaitStatus(target,deadline);
            socket.setSoTimeout(remaining(deadline));
            if (!local.equals(WifiPeer.require(cm,network,target))) throw new IOException("Wi-Fi address changed. Probe again.");
            beforeWrite.check();
            java.io.OutputStream output=socket.getOutputStream();
            if(progress!=null)progress.accept("unknown"); // A partial write is possible.
            remaining(deadline);
            output.write(packet);
            remaining(deadline);
            output.flush();
            if(progress!=null)progress.accept("sent-unverified");
            return readReply(socket,packet[0],maxReply,deadline);
        } finally {
            try { socket.close(); } catch (IOException ignored) {}
        }
    }

    static byte[] readReply(Socket socket,byte opcode,int maxReply,long deadline)throws IOException {
        InputStream input = socket.getInputStream();
        ByteArrayOutputStream reply = new ByteArrayOutputStream();
        byte[] chunk=new byte[maxReply+1];
        while (true) {
            socket.setSoTimeout(remaining(deadline));
            int count = input.read(chunk,0,Math.min(chunk.length,maxReply+1-reply.size()));
            if (count < 0) break;
            ModeSocket.received(chunk,0,count);
            reply.write(chunk,0,count);
            if (reply.size() > maxReply) throw new IOException("Oversized device reply.");
            byte[] data = reply.toByteArray();
            boolean frameLength = opcode == 0x60 ? (data.length == 27 || data.length == 29) : data.length >= 2;
            if (frameLength && data[data.length - 2] == 13 && data[data.length - 1] == 10) break;
        }
        return reply.toByteArray();
    }

    static int remaining(long deadline) throws SocketTimeoutException {
        long ms = TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime());
        if (ms <= 0) throw new SocketTimeoutException("Device command timed out.");
        return (int) Math.min(Integer.MAX_VALUE, ms);
    }

    static String play(Context context, Inet4Address target, JSONObject row, byte[] data) throws IOException {
        ConnectivityManager cm=context.getSystemService(ConnectivityManager.class);
        return play(cm,WifiPeer.select(cm),target,row,data,180,()->{},status->{},false,null) ? "Selected on the device (already stored)." : "Playing on the device.";
    }

    static boolean play(ConnectivityManager cm,Network network,Inet4Address target,JSONObject row,byte[] data,int brightness,CachedModes.Guard current,ControlTarget.StatusCheck check,boolean cacheOnly,Consumer<String> progress) throws IOException {
        long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(PLAY_BUDGET_MS);
        check.accept(TittleStatus.parse(exchange(cm, network, target, TittlePackets.status(), 29, deadline,current)));
        current.check();
        int id = row.optInt("animationId", -1);
        int version = row.optInt("version", -1);
        int frameCount = row.optInt("frameCount", -1);
        int interval = row.optInt("timeInterval", 8);
        boolean frames = row.optBoolean("frames", false);
        if (id < 0 || version < 0 || frameCount < 1) throw new IOException("This animation has no playable metadata.");
        byte[] selection = exchange(cm, network, target, TittlePackets.start(id, version, frameCount, interval, brightness), 7, deadline,current,progress);
        current.check();
        if (Arrays.equals(selection, TittlePackets.CACHED)) return true;
        if (!Arrays.equals(selection, TittlePackets.NEED_DATA)) throw new IOException("The device returned an unexpected selection reply.");
        if(cacheOnly)throw new CachedModes.Failure("data_required","Animation is not cached. No upload or retry.");
        List<byte[]> packets = TittlePackets.upload(data, frames);
        for (int index = 0; index < packets.size(); index++) {
            byte[] packet = packets.get(index);
            byte[] ack = exchange(cm, network, target, packet, 7, deadline,current);
            current.check();
            if (!TittlePackets.acknowledged(ack, index, packet[0]))
                throw new IOException("The device rejected upload packet " + (index + 1) + " of " + packets.size() + ".");
        }
        return false;
    }

    static String light(Context context, Inet4Address target, int red, int green, int blue, int intensity) throws IOException {
        long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(TittleStatus.BUDGET_MS);
        ConnectivityManager cm = context.getSystemService(ConnectivityManager.class);
        Network network = WifiPeer.select(cm);
        byte[] reply = exchange(cm, network, target, TittlePackets.light(red, green, blue, intensity), 8, deadline);
        if (TittlePackets.lightAcknowledged(reply, false)) return "Color command acknowledged.";
        if (TittlePackets.lightAcknowledged(reply, true)) {
            // Short ACK has no opcode. Verify status on the same Wi-Fi network and target; never resend light.
            TittleStatus.parse(exchange(cm, network, target, TittlePackets.status(), 29, deadline));
            return "Color command acknowledged.";
        }
        throw new IOException("The device did not acknowledge the color command.");
    }

    /** Decode factory frame JSON into the compressed per-frame pages the device expects. */
    static byte[] encodeFrames(byte[] json, int expectedFrames) throws IOException {
        if (expectedFrames < 1 || expectedFrames > 84) throw new IOException("Unsupported frame count.");
        try {
            JSONArray rows = new JSONArray(new String(json, StandardCharsets.UTF_8));
            if (rows.length() != expectedFrames) throw new IOException("Frame count mismatch.");
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            for (int index = 0; index < rows.length(); index++) {
                JSONObject row = rows.getJSONObject(index);
                if (row.getInt("order") != index) throw new IOException("Frame order mismatch.");
                JSONArray pixels = row.getJSONArray("pixels");
                if (pixels.length() > 512) throw new IOException("Too many frame pixels.");
                int[] indexes = new int[pixels.length()];
                int[][] colors = new int[pixels.length()][];
                Set<Integer> seen = new HashSet<Integer>();
                for (int i = 0; i < pixels.length(); i++) {
                    JSONObject pixel = pixels.getJSONObject(i);
                    int position = pixel.getInt("index");
                    if (position < 0 || position > 511 || !seen.add(position)) throw new IOException("Invalid frame pixel.");
                    indexes[i] = position;
                    colors[i] = new int[]{pixel.getInt("red"), pixel.getInt("green"), pixel.getInt("blue")};
                }
                out.write(TittlePackets.compressPage(TittlePackets.framePage(indexes, colors)));
            }
            return out.toByteArray();
        } catch (org.json.JSONException error) {
            throw new IOException("Invalid frame data.");
        }
    }
}
