package local.lumatess.preview;

import java.util.*;

/** Ephemeral form hints, never evidence that an AP belongs to the sender's LAN. */
final class SmartRadioHints {
    static final long MAX_AGE_US=30_000_000L;
    static final class Candidate {
        final String bssid;
        final int dbm;
        final long seen;
        Candidate(String radio,int level,long timestamp){bssid=radio;dbm=level;seen=timestamp;}
    }
    private final String ssid,radio;
    private final int band;
    private final long now,earliest;
    private final Map<String,Candidate> targets=new HashMap<>();
    SmartRadioHints(String name,String sender,int frequency,long nowUs,long sinceUs){
        ssid=name;radio=sender;band=frequency;now=nowUs;
        earliest=Math.max(sinceUs,nowUs-MAX_AGE_US);
    }
    void add(String name,String target,int mhz,int level,long seen){
        if(level < -127 || level>0 || seen<=0 || seen<earliest || seen>now || SmartPolicy.band(mhz)!=SmartPolicy.Band.HOME ||
                !SmartPolicy.crossBand(band) || !SmartPolicy.matches(ssid,radio,name,target,true,band))return;
        String key=target.toLowerCase(Locale.ROOT);
        Candidate old=targets.get(key);
        if(old==null || old.seen<seen || old.seen==seen && old.dbm<level)
            targets.put(key,new Candidate(key,level,seen));
    }
    List<Candidate> sorted(){
        List<Candidate> list=new ArrayList<>(targets.values());
        list.sort(Comparator.comparingInt((Candidate c)->c.dbm).reversed().thenComparing(c->c.bssid));
        return list;
    }
    String suggestion(boolean edited,boolean empty){
        return !edited && empty && !targets.isEmpty()?sorted().get(0).bssid:null;
    }
}
