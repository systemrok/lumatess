package local.lumatess.preview;

import java.io.ByteArrayOutputStream;
import java.util.Arrays;
import java.util.List;

/** Plain-JVM tests for the wire format; run without an Android device or SDK. */
public final class TittlePacketsTest {
    private static int checks;
    private static void check(boolean condition, String why) {
        checks++;
        if (!condition) throw new AssertionError(why);
    }

    public static void main(String[] args) {
        check(Arrays.equals(TittlePackets.status(), new byte[]{0x60, 1, 0, 13, 10}), "status packet");
        check(Arrays.equals(TittlePackets.light(1, 2, 3, 4), new byte[]{0x10, 1, 2, 3, 4, 13, 10}), "light packet");
        try { TittlePackets.light(0, 0, 0, 256); check(false, "intensity range"); } catch (IllegalArgumentException expected) { checks++; }

        check(TittlePackets.lightAcknowledged(new byte[]{0,0,16,0,13,10}, false), "long ACK");
        check(!TittlePackets.lightAcknowledged(new byte[]{0,0,13,10}, false), "short ACK without status");
        check(TittlePackets.lightAcknowledged(new byte[]{0,0,13,10}, true), "short ACK with status");
        for (byte[] bad : new byte[][]{{0,0,13},{1,0,13,10},{0,0,13,10,0},{0,0,16,1,13,10}})
            check(!TittlePackets.lightAcknowledged(bad, true), "bad light ACK");
        byte[] start = TittlePackets.start(0x01020304, 7, 0x0102, 9, 180);
        check(start.length == 18 && start[0] == 0x20 && start[1] == 1 && start[2] == 2, "start header");
        check(start[3] == 9 && start[4] == 1 && start[5] == 2 && start[6] == 3 && start[7] == 4, "start fields");
        check(start[8] == 7 && start[9] == (byte) 180 && start[16] == 13 && start[17] == 10, "start tail");

        byte[] data = new byte[1025];
        for (int i = 0; i < data.length; i++) data[i] = (byte) (i * 7);
        List<byte[]> packets = TittlePackets.upload(data, false);
        check(packets.size() == 3, "chunk count");
        check(packets.get(0).length == 10 + 512 && packets.get(1).length == 10 + 512 && packets.get(2).length == 10 + 1, "chunk lengths");
        for (int index = 0; index < packets.size(); index++) {
            byte[] packet = packets.get(index);
            check(packet[0] == 0x24 && packet[3] == 0 && packet[4] == (byte) index, "chunk header");
            int length = ((packet[5] & 255) << 8) | (packet[6] & 255);
            int sum = 0;
            for (int i = 0; i < length; i++) sum = (sum + (packet[7 + i] & 255)) & 255;
            check(packet[7 + length] == (byte) sum && packet[8 + length] == 13 && packet[9 + length] == 10, "chunk checksum");
        }
        check(TittlePackets.upload(data, true).get(0)[0] == 0x25, "frame mode command");

        check(TittlePackets.acknowledged(new byte[]{0, 2, 0x24, 0, 13, 10}, 2, (byte) 0x24), "ack");
        check(!TittlePackets.acknowledged(new byte[]{0, 3, 0x24, 0, 13, 10}, 2, (byte) 0x24), "ack index");
        check(!TittlePackets.acknowledged(new byte[]{0, 2, 0x24, 1, 13, 10}, 2, (byte) 0x24), "ack status");

        byte[] page = TittlePackets.framePage(new int[]{0, 511}, new int[][]{{1, 2, 3}, {4, 5, 6}});
        check(page.length == 1536 && page[0] == 1 && page[2] == 3 && page[511 * 3] == 4 && page[511 * 3 + 2] == 6, "frame page");

        byte[] source = new byte[1536];
        for (int i = 0; i < 100; i++) source[i] = 9;
        for (int i = 100; i < 130; i++) source[i] = 1;
        source[1400] = 7;
        byte[] packed = TittlePackets.compressPage(source);
        check(Arrays.equals(decompress(packed), source), "compress round trip");
        check(packed[packed.length - 4] == (byte) 255 && packed[packed.length - 1] == (byte) 255, "compression terminator");
        System.out.println("PASS: " + checks + " Tittle packet/compression checks");
    }

    /** Test-only decoder for the escape/run format produced by compressPage. */
    private static byte[] decompress(byte[] packed) {
        int escape = packed[0] & 255;
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        int end = packed.length - 4; // the page terminator is four FF bytes, outside the RLE stream
        for (int i = 1; i < end; ) {
            int value = packed[i] & 255;
            if (value != escape) { out.write(value); i++; continue; }
            int count = packed[i + 1] & 255;
            int run, fill;
            if (count >= 128) {
                run = (((count & 127) << 8) | (packed[i + 2] & 255)) + 1;
                fill = packed[i + 3] & 255;
                i += 4;
            } else {
                run = count + 1;
                fill = packed[i + 2] & 255;
                i += 3;
            }
            for (int n = 0; n < run; n++) out.write(fill);
        }
        return out.toByteArray();
    }
}
