package local.lumatess.preview;

import java.util.ArrayDeque;

/** Process memory only. The pre-setup WebView, the form and the return WebView
 * have different lifetimes. Keep no Activity, operation, peer or authority here. */
enum SetupLog {
    SMART, AP;
    enum Event {
        ENTRY_OPEN, ENTRY_CANCELLED, WIFI_BLOCKED, WIFI_OBSERVED, ENTRY_RESTORED, SETTINGS_OPEN,
        SETTINGS_UNAVAILABLE, PERMISSION_REQUESTED, PERMISSION_GRANTED, PERMISSION_DENIED, WIFI_CHECK,
        WIFI_MANUAL_REQUIRED, WIFI_CHECK_INTERRUPTED, INPUT_RADIO_INVALID, INPUT_NETWORK_INVALID,
        INPUT_SECRET_INVALID, CONNECT_REQUESTED, CONNECT_BLOCKED, SEND_BUSY, SEND_REUSED, SEND_CANCELLED,
        SEND_TIMEOUT, SEND_FAILED, SEND_RECHECK, BROADCAST_BIND, BROADCAST_START, REPORT_RECEIVED,
        REPORT_EARLY, REPORT_CONFLICT, REPORT_FLOOD, VERIFY_FIRST, VERIFY_RECONNECT, VERIFY_SECOND, VERIFY_MISMATCH,
        SMART_REPLY_HEADER, SMART_REPLY_NAME, SMART_REPLY_SEPARATOR, SMART_REPLY_MAC, SMART_REPLY_IP, SMART_REPLY_TERMINATOR,
        VERIFY_UNSUPPORTED, FINISH_CHECK, FINISH_REPLY_MISMATCH, RECEIPT_UNCONFIRMED, RECEIPT_COMPLETE,
        RECEIPT_NOT_SENT, RECEIPT_NO_REPORT, RECEIPT_REPORTED, RECEIPT_MULTIPLE,
        RECEIPT_VERIFIED_NOT_SENT, HANDOFF_UNAVAILABLE, LISTENER_OPEN, DETAILS_CONNECT, DETAILS_CHECK,
        DETAILS_WRITTEN, DETAILS_NOT_SENT, DETAILS_PARTIAL, DETAILS_ACK, DETAILS_NO_REPLY,
        DETAILS_UNEXPECTED, DETAILS_TIMEOUT, REPORT_WAIT, REPORT_TIMEOUT, REPORT_NONE, PURPLE_PROMPT,
        PURPLE_CONFIRMED, PURPLE_WAIT, FINISH_CONNECT, FINISH_TIMEOUT, FINISH_REPLY_EOF, FINISH_REPLY_PARTIAL, FINISH_READ_LOST, FINISH_NOT_SENT,
        FINISH_ACKNOWLEDGED, FINISH_UNCONFIRMED, HOME_CONTINUE, HOME_CHECK, HOME_TIMEOUT, HOME_BLOCKED,
        HOME_NO_REPORT, HOME_RECOVERY_OFFERED, HOME_RECOVERY_REQUESTED, HOME_RECOVERY_VERIFIED, HOME_DISCOVERY,
        HOME_SCAN, HOME_NO_RESPONSES, HOME_INVALID_REPLIES, HOME_NO_PAIR, HOME_CONFLICT, HOME_INVALID_ROW, HOME_ROUTE_FILTERED, HOME_SCAN_LIMIT, HOME_SCAN_ERROR, HOME_IDENTITY_FAILED,
        HOME_NOT_UNIQUE, HOME_IDENTITY, HOME_VERIFIED, HOME_CANCELLED,
        HOME_CHANGED, HOME_FAILED, SEND_PENDING_INPUT, SEND_CANCEL_REQUESTED, RECEIPT_UNKNOWN,
        HANDOFF_PUBLISHED, HANDOFF_NETWORK_UNPROVEN, HANDOFF_NETWORK_CHANGED, HANDOFF_IDENTITY_MISMATCH,
        HANDOFF_PROVEN, HANDOFF_PROOF_FAILED, HANDOFF_TIMEOUT, HANDOFF_CANCELLED, HANDOFF_STALE,
        SELECT_CHECK, LAMP_CHECK, SAVE_CHECK, SAVE_FAILED, SAVE_VERIFIED, SELECT_FAILED, SELECT_VERIFIED,
        LAMP_NOT_SENT, LAMP_UNCONFIRMED, LAMP_ACKNOWLEDGED, LAMP_NATIVE_ACK, ENTRY_BLOCKED,
        SELECT_TIMEOUT, LAMP_TIMEOUT, SELECT_REJECTED, LAMP_REJECTED, HANDOFF_REVOKED,
        HANDOFF_NETWORK_CHECK, HANDOFF_NETWORK_VERIFIED, HANDOFF_IDENTITY_CHECK,
        SELECT_NETWORK_CHECK, SELECT_NETWORK_VERIFIED, SELECT_IDENTITY_CHECK, SELECT_IDENTITY_VERIFIED,
        SELECT_IDENTITY_MISMATCH, SELECT_NETWORK_RECHECK, SELECT_NETWORK_FAILED,
        SELECT_SETTLE, SELECT_CONNECT, SELECT_STATUS_READ, SELECT_NEIGHBOR_CHECK, SELECT_DEVICE_INFO_READ, SELECT_RETRY,
        SELECT_SETTLE_TIMEOUT, SELECT_CONNECT_TIMEOUT, SELECT_STATUS_TIMEOUT, SELECT_NEIGHBOR_TIMEOUT, SELECT_DEVICE_INFO_TIMEOUT, SELECT_ROUTE_TIMEOUT,
        LAMP_NETWORK_CHECK, LAMP_NETWORK_VERIFIED, LAMP_IDENTITY_CHECK, LAMP_IDENTITY_VERIFIED,
        LAMP_IDENTITY_MISMATCH, LAMP_NETWORK_RECHECK, LAMP_NETWORK_FAILED,
        REPORT_POLL_FAILED, REPORT_POLL_MIXED, REPORT_ACCEPT_EMPTY,
        REPORT_ACCEPT_STOPPED, REPORT_ACCEPT_ABORTED, REPORT_ACCEPT_FAILED,
        REPORT_ENDPOINT_REJECTED, REJOIN_CHECK_ONLY, REJOIN_REPORT_UNCERTAIN,
        REPORT_LISTENER_LOST, REPORT_LISTENER_UNCERTAIN, REPORT_PEER_OPEN, REJOIN_NO_ACK,
        REJOIN_BAD_ACK, REJOIN_READER_ACTIVE, REJOIN_REPORT_PENDING, REJOIN_REPORT_UNCHECKED,
        REJOIN_NO_WINDOW, REJOIN_RADIO_INVALID, REJOIN_LINK_UNPROVEN, REJOIN_CLEANUP_FAILED,
        REJOIN_NOT_WRITTEN, REJOIN_SPENT, REJOIN_FOCUS_LOST, REJOIN_VISIT_ENDED,
        REPORT_OPEN_SOCKET, REPORT_OPEN_NETWORK, REPORT_OPEN_OPTION, REPORT_OPEN_BIND, REPORT_OPEN_LISTEN, REPORT_OPEN_RETRY,
        AP_NETWORK_LOST, AP_LINK_LOST, REJOIN_CHECK, REJOIN_BLOCKED, REJOIN_VERIFIED, REJOIN_EXPIRED, REJOIN_CANCELLED, FINISH_REQUESTED, REPORT_REARMED, REPORT_ADDRESS_CHANGED, REPORT_CYCLE_EXPIRED, FINISH_WRITTEN, FINISH_REPLY_STARTED, RECOVERY_LAMP_REQUESTED, RECOVERY_LAMP_SKIPPED
    }
    private static final int LIMIT=128;
    private static final ArrayDeque<String> rows=new ArrayDeque<>(LIMIT);
    private static boolean omitted;

    void listenerError(Event stage,int errno){
        if(this!=AP)return;
        try{append(stage,"|"+(errno>0 && errno<=4095?errno:0));}catch(RuntimeException ignored){}
    }
    void scan(int sent,int replies,int rejected){
        if(this!=AP || sent<0 || sent>3 || replies<0 || replies>32 || rejected<0 || rejected>replies)return;
        try{append(Event.HOME_SCAN,"|"+sent+"|"+replies+"|"+rejected);}catch(RuntimeException ignored){}
    }
    void record(Event event){blocked(event,null);}
    void blocked(Event event,ApNetworkCheck.Reason reason){
        try{append(event,reason==null?"":" "+reason.name());}
        catch(RuntimeException ignored){} // Diagnostics never gate a setup step.
    }
    // Only the observed association, never the editable network fields.
    void observed(String name,String radio){observation(name,radio,"");}
    void observed(String name,String radio,int frequency){
        observation(name,radio,"|"+(frequency>0 && frequency<=99999?frequency:0));
    }
    private void observation(String name,String radio,String band){
        try{
            String safe=name!=null && name.length()<=32?name.replaceAll("[\\p{C}\\p{Z}|]+"," "):"";
            if(!SmartEncoding.ssidText(safe))safe="";
            append(Event.WIFI_OBSERVED,"|"+safe+"|"+(SmartEncoding.radio(radio)?radio:"")+band);
        }catch(RuntimeException ignored){}
    }
    private void append(Event event,String suffix){
        synchronized(rows){
            String row=System.currentTimeMillis()+" "+name()+" "+event.name()+suffix;
            if(rows.size()==LIMIT){rows.removeFirst();omitted=true;}
            rows.addLast(row);
        }
    }

    // Separate from setup event text: only projected network summaries survive a WebView.
    static final class Diagnostics {
        private static final String SESSION=java.util.UUID.randomUUID().toString().substring(0,8);
        static String session(int view,boolean foreground){
            return SESSION+" WebView "+view+(foreground?" foreground":" background");
        }
        // Both URLs are fixed native constants. Recheck at execution, after the WebView queue.
        static String script(String main,String returned,String json){
            return "if(location.href==='"+main+"'+location.hash || location.href==='"+returned+"'+location.hash){"+
                "window.lumatessDiagnostics="+json+";window.dispatchEvent(new Event('lumatess-diagnostics'));}";
        }
        static String clean(String text){
            String value=text==null?"":text.replaceAll("[\\p{C}\\p{Z}|]+"," ").trim();
            int end=Math.min(140,value.length());
            if(end>0 && Character.isHighSurrogate(value.charAt(end-1)))end--;
            return value.substring(0,end);
        }
        enum Transport { none, wifi, cellular, ethernet, vpn, bluetooth, other }
        static final class Link {
            Transport transport;
            Boolean validated,vpn,enabled,connected,wifiValidated;
            int frequency=-1,rssi=-127,prefix=-1;
            private String flag(Boolean state){return state==null?"?":state?"yes":"no";}
            private int channel(){
                int f=frequency;
                if(f==2484)return 14;
                if(f==5935)return 2;
                if(f>=2412 && f<=2472 && (f-2407)%5==0)return (f-2407)/5;
                if(f>=5160 && f<=5885 && f%5==0)return (f-5000)/5;
                if(f>=5955 && f<=7115 && f%5==0)return (f-5950)/5;
                if(f>=58320 && f<=69120 && (f-56160)%2160==0)return (f-56160)/2160;
                return -1;
            }
            String text(){return summary(true);}
            private String summary(boolean signal){
                boolean linked=Boolean.TRUE.equals(connected);
                String summary="default="+(transport==null?"?":transport.name())+" validated="+flag(validated)+
                    " VPN="+flag(vpn)+" Wi-Fi enabled="+flag(enabled)+" connected="+flag(connected)+
                    " validated="+flag(linked?wifiValidated:null);
                if(!linked)return summary;
                int ch=channel();
                if(frequency>0 && frequency<=99999)summary+=" "+frequency+" MHz"+(ch>0?" ch"+ch:"");
                if(signal && rssi>-127 && rssi<0)summary+=" "+rssi+" dBm";
                if(prefix>=0 && prefix<=32)summary+=" prefix=/"+prefix;
                return summary;
            }
        }
        static final class Change {
            final String time,value;
            Change(long when,String value){
                time=new java.text.SimpleDateFormat("HH:mm:ss.SSS",java.util.Locale.US).format(new java.util.Date(when));
                this.value=value;
            }
        }
        private final ArrayDeque<Change> changes=new ArrayDeque<>();
        private String previous;
        synchronized void observe(Link link,long when){
            // Keep the observed RSSI with a transition; never fill the ring with signal jitter.
            String state=link.summary(false);
            if(state.equals(previous))return;
            if(previous!=null){
                if(changes.size()==32)changes.removeFirst();
                changes.addLast(new Change(when,clean(link.text())));
            }
            previous=state;
        }
        synchronized ArrayDeque<Change> history(){return new ArrayDeque<>(changes);}
    }

    static String snapshot(){
        synchronized(rows){return (omitted?"OMITTED\n":"")+String.join("\n",rows);}
    }
}