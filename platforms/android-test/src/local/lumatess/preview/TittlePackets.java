package local.lumatess.preview;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.List;

/** Pure Tittle wire-format helpers. No Android or socket dependencies, so this runs as a plain JVM test. */
final class TittlePackets {
    private TittlePackets() {}

    static final int CHUNK = 512;
    static final byte[] CACHED = {0, 0, 0x20, 0, 13, 10};
    static final byte[] NEED_DATA = {0, 0, 0x20, 1, 1, 13, 10};

    static byte[] status() {
        return new byte[]{0x60, 1, 0, 13, 10};
    }

    static boolean lightAcknowledged(byte[] reply, boolean verifiedStatus) {
        return java.util.Arrays.equals(reply, new byte[]{0,0,0x10,0,13,10}) ||
                (verifiedStatus && java.util.Arrays.equals(reply, new byte[]{0,0,13,10}));
    }

    static byte[] light(int red, int green, int blue, int intensity) {
        for (int value : new int[]{red, green, blue, intensity}) {
            if (value < 0 || value > 255) throw new IllegalArgumentException("RGB and intensity must be 0..255");
        }
        return new byte[]{0x10, (byte) red, (byte) green, (byte) blue, (byte) intensity, 13, 10};
    }

    static byte[] start(int animationId, int version, int frameCount, int timeInterval, int intensity) {
        if (animationId < 0) throw new IllegalArgumentException("animation id");
        if (frameCount < 1 || frameCount > 0xffff) throw new IllegalArgumentException("frame count");
        if (version < 0 || version > 255) throw new IllegalArgumentException("version");
        if (intensity < 0 || intensity > 255) throw new IllegalArgumentException("intensity");
        byte[] packet = new byte[18];
        packet[0] = 0x20;
        packet[1] = (byte) (frameCount >>> 8);
        packet[2] = (byte) frameCount;
        packet[3] = (byte) Math.min(255, Math.max(0, timeInterval));
        packet[4] = (byte) (animationId >>> 24);
        packet[5] = (byte) (animationId >>> 16);
        packet[6] = (byte) (animationId >>> 8);
        packet[7] = (byte) animationId;
        packet[8] = (byte) version;
        packet[9] = (byte) intensity;
        packet[16] = 13;
        packet[17] = 10;
        return packet;
    }

    static List<byte[]> upload(byte[] data, boolean frameMode) {
        if (data == null || data.length == 0) throw new IllegalArgumentException("upload data must not be empty");
        int total = (data.length + CHUNK - 1) / CHUNK;
        if (total > 0xffff) throw new IllegalArgumentException("upload too large");
        int streamSum = 0;
        for (byte value : data) streamSum = (streamSum + (value & 255)) & 255;
        List<byte[]> packets = new ArrayList<byte[]>(total);
        for (int index = 0; index < total; index++) {
            int offset = index * CHUNK;
            int length = Math.min(CHUNK, data.length - offset);
            byte[] packet = new byte[10 + length];
            packet[0] = (byte) (frameMode ? 0x25 : 0x24);
            packet[1] = (byte) (total >>> 8);
            packet[2] = (byte) total;
            packet[3] = (byte) (index >>> 8);
            packet[4] = (byte) index;
            packet[5] = (byte) (length >>> 8);
            packet[6] = (byte) length;
            System.arraycopy(data, offset, packet, 7, length);
            int sum = 0;
            for (int i = 0; i < length; i++) sum = (sum + (data[offset + i] & 255)) & 255;
            packet[7 + length] = (byte) (frameMode ? streamSum : sum);
            packet[8 + length] = 13;
            packet[9 + length] = 10;
            packets.add(packet);
        }
        return packets;
    }

    static boolean acknowledged(byte[] reply, int index, byte command) {
        return reply != null && reply.length == 6
                && reply[0] == (byte) (index >>> 8) && reply[1] == (byte) index
                && reply[2] == command && reply[3] == 0 && reply[4] == 13 && reply[5] == 10;
    }

    /** One 512-voxel RGB page, background black, sparse pixels applied by index. */
    static byte[] framePage(int[] indexes, int[][] colors) {
        if (indexes == null || colors == null || indexes.length != colors.length) throw new IllegalArgumentException("pixels");
        byte[] page = new byte[512 * 3];
        for (int i = 0; i < indexes.length; i++) {
            int index = indexes[i];
            if (index < 0 || index > 511) throw new IllegalArgumentException("pixel index");
            int[] rgb = colors[i];
            if (rgb == null || rgb.length != 3) throw new IllegalArgumentException("pixel color");
            for (int channel = 0; channel < 3; channel++) {
                if (rgb[channel] < 0 || rgb[channel] > 255) throw new IllegalArgumentException("pixel color");
                page[index * 3 + channel] = (byte) rgb[channel];
            }
        }
        return page;
    }

    /** APK 2.2.25 CompressUtil.compressData: escape byte plus literal and run encoding, four FF terminator. */
    static byte[] compressPage(byte[] page) {
        if (page == null || page.length == 0) throw new IllegalArgumentException("page");
        int[] histogram = new int[256];
        for (byte value : page) histogram[value & 255]++;
        int escape = 0;
        for (int value = 1; value < 256; value++) if (histogram[value] < histogram[escape]) escape = value;
        ByteArrayOutputStream out = new ByteArrayOutputStream(page.length);
        out.write(escape);
        for (int start = 0; start < page.length; ) {
            int value = page[start] & 255;
            int end = start + 1;
            while (end < page.length && (page[end] & 255) == value) end++;
            int count = end - start;
            if (count <= 3) {
                if (value == escape) {
                    out.write(escape);
                    out.write(count - 1);
                } else {
                    for (int n = 0; n < count; n++) out.write(value);
                }
            } else {
                out.write(escape);
                if (count - 1 >= 128) out.write(128 | ((count - 1) >>> 8));
                out.write((count - 1) & 255);
                out.write(value);
            }
            start = end;
        }
        out.write(255);
        out.write(255);
        out.write(255);
        out.write(255);
        return out.toByteArray();
    }
}
