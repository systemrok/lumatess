package local.lumatess.preview;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/** Desktop-compatible visible-SSID ESPTouch v1. Lengths are as sensitive as the input. */
final class SmartEncoding implements AutoCloseable {
    static final int[] GUIDE={515,514,513,512};
    final int marker;
    final int[] data;

    static boolean radio(String value){
        return value!=null && value.matches("(?i)[0-9a-f]{2}(?::[0-9a-f]{2}){5}") &&
            !value.equals("02:00:00:00:00:00") && !value.equals("00:00:00:00:00:00") &&
            (Integer.parseInt(value.substring(0,2),16)&1)==0;
    }
    private static boolean text(String s,int min,int max){
        if(s==null || s.length()>max || s.indexOf(0)>=0 || s.indexOf('\r')>=0 || s.indexOf('\n')>=0 ||
                !StandardCharsets.UTF_8.newEncoder().canEncode(s))return false;
        byte[] raw=s.getBytes(StandardCharsets.UTF_8);
        try{return raw.length>=min && raw.length<=max;}finally{Arrays.fill(raw,(byte)0);}
    }
    static boolean ssidText(String ssid){
        if(!text(ssid,1,32))return false;
        // Reject blank names without trimming meaningful spaces from the wire value.
        for(int i=0;i<ssid.length();i++){
            char ch=ssid.charAt(i);
            if(!Character.isWhitespace(ch) && !Character.isSpaceChar(ch) && ch!='\u0085' && ch!='\ufeff')return true;
        }
        return false;
    }
    static boolean validPassword(String password){return "".equals(password) || text(password,8,63);}
    static boolean valid(String ssid,String bssid,String password){
        return ssidText(ssid) && !"Tittle-AP".equals(ssid) && radio(bssid) &&
            validPassword(password);
    }
    private static int crc(int crc,int value){
        crc^=value&255;
        for(int i=0;i<8;i++)crc=(crc>>>1)^((crc&1)==0?0:0x8c);
        return crc;
    }
    SmartEncoding(String ssid,String bssid,String password,byte[] ip){
        if(!valid(ssid,bssid,password)||ip.length!=4)throw new IllegalArgumentException();
        byte[] name=ssid.getBytes(StandardCharsets.UTF_8),key=password.getBytes(StandardCharsets.UTF_8);
        byte[] raw=new byte[9+key.length];
        marker=raw.length+name.length;
        data=new int[raw.length*3];
        try{
            raw[0]=(byte)marker;raw[1]=(byte)key.length;
            for(byte b:name)raw[2]=(byte)crc(raw[2]&255,b);
            for(String octet:bssid.split(":"))raw[3]=(byte)crc(raw[3]&255,Integer.parseInt(octet,16));
            System.arraycopy(ip,0,raw,5,4);System.arraycopy(key,0,raw,9,key.length);
            int xor=0;
            for(byte b:raw)xor^=b;
            for(byte b:name)xor^=b;
            raw[4]=(byte)xor;
            for(int i=0;i<raw.length;i++){
                int b=raw[i]&255,c=crc(crc(0,b),i);
                data[i*3]=40+((c&0xf0)|(b>>>4));
                data[i*3+1]=40+256+i;
                data[i*3+2]=40+(((c&15)<<4)|(b&15));
            }
        }finally{Arrays.fill(key,(byte)0);Arrays.fill(raw,(byte)0);}
    }
    @Override public void close(){Arrays.fill(data,0);}
}
