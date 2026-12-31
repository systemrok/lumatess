package local.lumatess.preview;

import static local.lumatess.preview.SetupLog.AP;
import static local.lumatess.preview.SetupLog.Event.*;

import java.io.*;
import java.net.*;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/** One explicit submission. Transport owns OS validation and fixed endpoints; no retries. */
final class ApProvision {
    interface Link {
        byte[] source(); void verify() throws IOException; Socket connect() throws IOException;
        Reports listen() throws IOException;
        default String radio(){return null;}
        default void limit(java.util.function.IntSupplier remaining){}
        default Monitor monitor()throws IOException {return this::verify;}
    }
    interface Monitor extends Closeable {
        void check()throws IOException;
        default void close(){}
    }
    interface Reports extends Closeable { Reader next(int timeout) throws IOException; }
    interface Reader extends Closeable { int read(byte[] data,int offset,int timeout) throws IOException; }
    // Transport evidence only: the listener failed before accepting a peer.
    static final class ListenerLost extends IOException {}
    static final class TemporaryBindFailure extends IOException {}
    // An ambiguous pre-accept error permits at most a Wi-Fi check. It is
    // neither a counted peer nor proof that the report queue was empty.
    static final class ListenerUncertain extends IOException {}
    private boolean listenerLost, listenerUncertain, cleanupFailed;
    private Link link;
    private byte[] submittedSource;
    private boolean readerStopped,checkedReport,recovering;
    private ApNetworkCheck.Rejoin rejoin;
    private java.util.function.BooleanSupplier foreground;
    // One elapsed-realtime origin, including time spent in Android settings.
    static final class Budget {
        final long operation;
        volatile long finishBy;
        private long homeBy;
        Budget(long connect){operation=connect+300000;finishBy=homeBy=operation;}
        synchronized void finish(long now){finishBy=Math.min(finishBy,now+70000);}
        long ackBy(long now,int ms){return Math.min(finishBy,now+ms);}
        synchronized long returnBy(long now){return homeBy=Math.min(homeBy,now+120000);}
    }
    final Budget budget;
    private final java.util.function.LongSupplier clock;
    private long now(){return clock.getAsLong();}
    private int availableMs(){return cancelled?0:(int)Math.max(0,budget.finishBy-now());}
    private final int reportMs, purpleMs, credentialAckMs, finishAckMs;
    private volatile boolean credentialAck, unexpectedAck;
    private boolean reported, wroteDetails;
    // Only a valid frame discharges its own callback, even across rejoin.
    private volatile int pendingReports; // worker-owned; also checked by the UI confirmation
    private int duplicateCount;
    private boolean finishAcknowledged,missingFinishReply;
    // Read-only recovery is not an acknowledgement. Only loss before the first
    // reply byte after a complete write can offer a new, explicit home check.
    boolean mayCheckHome(String outcome){
        if(!"finish-unconfirmed".equals(outcome) || !finishAttempted || !missingFinishReply ||
           finishAcknowledged || cancelled || now()>=budget.operation || !submitted || !wroteDetails ||
           !readerStopped || !credentialAck || unexpectedAck || listenerUncertain || pendingReports!=0)return false;
        if(reported)return checkedReport && peerReport!=null;
        return yes && peerReport==null && (recovering || checkedReport);
    }
    Report homeReport(){return peerReport;}
    private String prewrite="The setup Wi-Fi could not be verified.";
    boolean mayHandoff(String outcome){return pendingReports==0&&!listenerUncertain&&now()<budget.operation&&!cancelled&&finishAcknowledged&&finishAttempted&&"finish-acknowledged".equals(outcome)&&(reported||yes);}
    /** Display evidence only. Neither the session nor any identifiers survive recreation. */
    static final class Receipt {
        enum Details {
            UNKNOWN(""), NOT_SENT("Wi-Fi details were not sent."),
            PARTIAL("Credential write attempted; delivery unconfirmed. No matching credential reply."),
            ACK("Wi-Fi details acknowledged."), UNEXPECTED("Unexpected credential reply; setup stopped."),
            NO_REPLY("No matching credential reply.");
            final String message;
            Details(String message){this.message=message;}
        }
        enum Join { NONE, REPORTED, PURPLE }
        enum Finish { NOT_SENT, UNCONFIRMED, ACKNOWLEDGED }
        static final Receipt UNKNOWN=new Receipt(Details.UNKNOWN,Join.NONE,Finish.NOT_SENT,false);
        private final Details details;
        private final Join join;
        private final Finish finish;
        private final boolean cancelled;
        private Receipt(Details details,Join join,Finish finish,boolean cancelled){
            this.details=details;this.join=join;this.finish=finish;this.cancelled=cancelled;
        }
        String code(){return details.name()+":"+join.name()+":"+finish.name()+":"+(cancelled?"1":"0");}
        static Receipt restore(String code){
            if(code==null)return UNKNOWN;
            String[] fields=code.split(":",-1);
            if(fields.length!=4||!("0".equals(fields[3])||"1".equals(fields[3])))return UNKNOWN;
            try{
                Details details=Details.valueOf(fields[0]);
                Join join=Join.valueOf(fields[1]);
                Finish finish=Finish.valueOf(fields[2]);
                if(details==Details.UNKNOWN)return UNKNOWN;
                if((details==Details.NOT_SENT||details==Details.PARTIAL)&&join!=Join.NONE)return UNKNOWN;
                if(finish!=Finish.NOT_SENT&&(join==Join.NONE||details==Details.UNEXPECTED))return UNKNOWN;
                return new Receipt(details,join,finish,"1".equals(fields[3]));
            }catch(IllegalArgumentException invalid){return UNKNOWN;}
        }
        void log(){
            if(cancelled)AP.record(SEND_CANCELLED);
            switch(details){
                case UNKNOWN:AP.record(RECEIPT_UNKNOWN);return;
                case NOT_SENT:AP.record(DETAILS_NOT_SENT);break;
                case PARTIAL:AP.record(DETAILS_PARTIAL);break;
                case NO_REPLY:AP.record(DETAILS_NO_REPLY);break;
                default:break; // ACK or a bad reply was recorded by the reader.
            }
            if(join==Join.NONE)AP.record(REPORT_NONE);
            AP.record(finish==Finish.ACKNOWLEDGED?FINISH_ACKNOWLEDGED:
                      finish==Finish.UNCONFIRMED?FINISH_UNCONFIRMED:FINISH_NOT_SENT);
        }
        String guidance(String prewrite){
            if(this==UNKNOWN)return "The saved state does not confirm the result. A later result may have been shown. Details may have been sent. No commands will be repeated.";
            if(details==Details.NOT_SENT)return details.message+(prewrite==null?"":" "+prewrite)+" Check that you’re still connected to Tittle-AP.";
            String joined=join==Join.REPORTED?"Device reported a home Wi-Fi address.":"No valid home Wi-Fi report received."+(join==Join.PURPLE?" You confirmed the purple waterfall animation.":" Home Wi-Fi join is unconfirmed.");
            String end;
            if(finish==Finish.ACKNOWLEDGED)end="AP finish acknowledged. If you’re still on Tittle-AP, wait until the purple waterfall animation ends on your Tittle before returning to your Wi-Fi.";
            else if(finish==Finish.UNCONFIRMED)end="AP finish attempted without a matching reply. Do not repeat it. If the purple waterfall animation ends on your Tittle, reconnect to your Wi-Fi and use Settings → Discover.";
            else if(join!=Join.NONE)end="AP finish was not sent. Stay connected to Tittle-AP and check the setup connection. No setup command will be retried.";
            else end="AP finish was not sent. If you still see the blue waterfall animation, do not confirm purple. Check the exact 2.4 GHz home Wi-Fi name and password before starting a new setup attempt. Nothing will be retried.";
            return (cancelled?"Wait cancelled. ":"")+details.message+" "+joined+" "+end;
        }
    }
    private Receipt.Details firstReply(){return credentialAck?Receipt.Details.ACK:unexpectedAck?Receipt.Details.UNEXPECTED:Receipt.Details.NO_REPLY;}
    Receipt terminal(String outcome){
        Receipt.Details details=!submitted?Receipt.Details.NOT_SENT:!wroteDetails?Receipt.Details.PARTIAL:firstReply();
        Receipt.Join join=reported?Receipt.Join.REPORTED:yes?Receipt.Join.PURPLE:Receipt.Join.NONE;
        Receipt.Finish finish=finishAttempted&&"finish-acknowledged".equals(outcome)?Receipt.Finish.ACKNOWLEDGED:
            finishAttempted?Receipt.Finish.UNCONFIRMED:Receipt.Finish.NOT_SENT;
        return new Receipt(details,join,finish,cancelled);
    }
    String receipt(String outcome){
        String message=terminal(outcome).guidance(prewrite);
        if(pendingReports!=0 && !finishAttempted)
            return message+" An incomplete or conflicting address report stopped verification. Reconnect to your home Wi-Fi and use Settings → Discover before trying again.";
        return message;
    }
    private volatile boolean cancelled, waiting, yes;
    private boolean used, submitted, finishAttempted;
    private volatile ApNetworkCheck.Reason reason;
    String linkIssue(){return reason==null?null:reason.message;}
    private void note(Exception e){
        // A second exception while unwinding the report wait (or a suppressed
        // close error) must not leave an earlier recoverable reason in force.
        if(reason!=null || e.getSuppressed().length!=0)cleanupFailed=true;
        if(e instanceof ApNetworkCheck.Failure){
            reason=((ApNetworkCheck.Failure)e).reason;AP.blocked(WIFI_BLOCKED,reason);
        }else if(e instanceof SocketTimeoutException)AP.record(finishAttempted?FINISH_TIMEOUT:SEND_TIMEOUT);
        else if(e instanceof ProtocolException && finishAttempted)AP.record(FINISH_REPLY_MISMATCH);
        else if(!cancelled)AP.record(SEND_FAILED);
    }
    private static final byte[] ACK={0,0,13,10}, FIN={112,9,13,10};
    // Retail uses 30 s for the first socket and 5 s for FIN. The two-minute
    // join window is our bounded policy, independent of either response.
    ApProvision(Link link){this(link,()->TimeUnit.NANOSECONDS.toMillis(System.nanoTime()));}
    ApProvision(Link link,java.util.function.LongSupplier clock){this(link,45000,75000,30000,5000,clock);}
    ApProvision(Link link,int reportMs,int purpleMs,int ackMs){this(link,reportMs,purpleMs,ackMs,ackMs);}
    ApProvision(Link link,int reportMs,int purpleMs,int credentialAckMs,int finishAckMs){
        this(link,reportMs,purpleMs,credentialAckMs,finishAckMs,()->TimeUnit.NANOSECONDS.toMillis(System.nanoTime()));
    }
    private ApProvision(Link link,int reportMs,int purpleMs,int credentialAckMs,int finishAckMs,java.util.function.LongSupplier clock){
        this.clock=clock;budget=new Budget(now());this.link=link;this.reportMs=reportMs;this.purpleMs=purpleMs;
        this.credentialAckMs=credentialAckMs;this.finishAckMs=finishAckMs;
    }
    private volatile Socket activeSocket;
    void cancel(){
        final boolean first;
        synchronized(this){first=!cancelled;cancelled=true;if(rejoin!=null)rejoin.revoke();}
        Socket socket=activeSocket;
        if(socket!=null)try{socket.close();}catch(IOException ignored){}
        if(first)AP.record(SEND_CANCEL_REQUESTED);
    }
    boolean awaitingPurple(){return waiting&&active(purpleUntil);}
    synchronized void purple(){if(awaitingPurple()){budget.finish(now());yes=true;AP.record(PURPLE_CONFIRMED);}}
    static boolean validSsid(String value){
        return SmartEncoding.ssidText(value) && !"Tittle-AP".equals(value) &&
            value.codePoints().anyMatch(c->!Character.isWhitespace(c) && !Character.isSpaceChar(c) && c!=0xfeff);
    }
    static boolean validPassword(String value){
        if("".equals(value))return true;
        if(value==null || value.length()>63 || value.indexOf(0)>=0 || value.indexOf('\r')>=0 ||
           value.indexOf('\n')>=0 || !StandardCharsets.UTF_8.newEncoder().canEncode(value))return false;
        byte[] bytes=value.getBytes(StandardCharsets.UTF_8);
        try{return bytes.length>=8 && bytes.length<=63;}finally{Arrays.fill(bytes,(byte)0);}
    }
    private long end(int ms){return Math.min(budget.operation,now()+ms);}
    private int remaining(long deadline)throws IOException {
        long left=deadline-now();if(left<=0)throw new SocketTimeoutException();return (int)left;
    }
    private static final ScheduledThreadPoolExecutor timer=new ScheduledThreadPoolExecutor(1,r->{
        Thread thread=new Thread(r,"ap-write-cutoff");thread.setDaemon(true);return thread;
    });
    static {timer.setRemoveOnCancelPolicy(true);}
    private void write(Socket s,byte[] data,Reports beforeSubmission)throws IOException {
        activeSocket=s;
        if(availableMs()==0)throw new InterruptedIOException();
        if(beforeSubmission!=null){
            link.verify();
            // A queued callback cannot belong to details we have not written. Do not reuse it.
            try(Reader early=beforeSubmission.next(1)){
                if(early!=null){AP.record(REPORT_EARLY);prewrite="The device contacted the phone before this submission began.";throw new IOException();}
            }catch(SocketTimeoutException empty){}
        }
        // SO_TIMEOUT does not interrupt a stalled write. Close this socket only.
        ScheduledFuture<?> cutoff=timer.schedule(()->{
            try{s.close();}catch(IOException ignored){}
        },availableMs(),TimeUnit.MILLISECONDS);
        try{
            synchronized(this){
                if(cancelled||s.getInputStream().available()!=0){if(!cancelled)AP.record(SEND_PENDING_INPUT);throw new IOException();}
                if(beforeSubmission==null){
                    if(finishAttempted||!finishAllowed())throw new InterruptedIOException();
                    finishAttempted=true;
                }else {remaining(budget.operation);submitted=true;}
            }
            // Cancellation can close a blocked write without waiting for this monitor.
            s.getOutputStream().write(data);
        }finally{cutoff.cancel(false);}
    }
    private boolean ack(Socket s,int ms)throws IOException {
        long until=budget.ackBy(now(),ms);InputStream in=s.getInputStream();
        int count=0;
        for(byte b:ACK){
            s.setSoTimeout(remaining(until));
            int next;
            try{next=in.read();if(next<0 && finishAttempted)AP.record(FINISH_REPLY_EOF);}
            catch(IOException lost){
                if(!finishAttempted)throw lost;
                AP.record(lost instanceof SocketTimeoutException?FINISH_TIMEOUT:FINISH_READ_LOST);
                next=-1;
            }
            if(next<0){
                if(finishAttempted){
                    if(count==0)missingFinishReply=true;
                    else AP.record(FINISH_REPLY_PARTIAL);
                }
                return false;
            }
            if(count==0 && finishAttempted)AP.record(FINISH_REPLY_STARTED);
            if(next!=(b&255))throw new ProtocolException();
            count++;
        }
        if(in.available()!=0)throw new ProtocolException();remaining(until);return true;
    }
    // Live join evidence only. Never include it in saved state, logs or receipt codes.
    private Report peerReport;
    Report reportedPeer(String outcome){return !cancelled && reported && mayHandoff(outcome)?peerReport:null;}
    static final class Report {
        final String name,mac,address;
        private Report(String name,String mac,String address){this.name=name;this.mac=mac;this.address=address;}
        boolean samePeer(Report other){
            return other!=null && name.equals(other.name) && mac.equals(other.mac) && address.equals(other.address);
        }
        // The shared discovery map normally keeps only the latest name and drops
        // conflicting addresses. Preserve conflicting evidence for this handoff.
        private final class Observations extends java.util.HashMap<String,String[]> {
            boolean conflict;
            @Override public String[] put(String ip,String[] row){
                if(address.equals(ip) || mac.equals(row[1]))
                    conflict|=!address.equals(ip) || !mac.equals(row[1]) || !name.equals(row[0]);
                return super.put(ip,row);
            }
            @Override public String[] remove(Object ip){
                // Discovery drops the incoming MAC on a collision. We cannot
                // exclude a second occurrence of this peer at that address.
                conflict=true;return super.remove(ip);
            }
        }
        java.util.Map<String,String[]> observations(){return new Observations();}
        boolean unique(java.util.Map<String,String[]> rows){
            if(rows instanceof Observations && ((Observations)rows).conflict)return false;
            String[] row=rows.get(address);
            if(row==null || !name.equals(row[0]) || !mac.equals(row[1]))return false;
            int matches=0;
            for(String[] r:rows.values())if(mac.equals(r[1]))matches++;
            return matches==1;
        }
        static Report parse(byte[] data,int n){
            if(data==null||n<16||n>35||n>data.length||data[0]!=112||data[1]!=8||data[n-2]!=13||data[n-1]!=10)return null;
            int z=2;while(z<n&&data[z]!=0)z++;if(z==2||n!=z+13)return null;
            String name;try {name=StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(data,2,z-2)).toString();if(!name.codePoints().anyMatch(c->!Character.isWhitespace(c)&&!Character.isSpaceChar(c))||name.indexOf('\ufffd')>=0||name.matches("(?s).*[\\p{Cc}\\p{Cf}\\u2028\\u2029].*"))return null;}catch(Exception e){return null;}
            if((data[z+1]&1)!=0)return null;
            boolean tail=false;for(int i=z+2;i<=z+6;i++)tail|=data[i]!=0;
            if(!tail&&(data[z+1]==0||data[z+1]==2))return null;
            int a=data[z+7]&255,b=data[z+8]&255;
            if(!(a==10 || a==172&&b>=16&&b<=31 || a==192&&b==168) ||
                a==192&&b==168&&data[z+9]==1&&data[z+10]==1)return null;
            StringBuilder mac=new StringBuilder();
            for(int i=z+1;i<=z+6;i++){
                if(i>z+1)mac.append(':');
                mac.append(String.format(java.util.Locale.ROOT,"%02x",data[i]&255));
            }
            return new Report(name,mac.toString(),a+"."+b+"."+(data[z+9]&255)+"."+(data[z+10]&255));
        }
    }
    private volatile long purpleUntil;
    private boolean active(long until){return !cancelled&&!unexpectedAck&&!yes&&now()<until;}
    private void maybePrompt(long promptAt,Runnable prompt){
        if(!waiting&&now()>=promptAt&&active(purpleUntil)){waiting=true;prompt.run();}
    }
    private long nextLinkCheck;
    private void checkWaitLink(Monitor monitor)throws IOException {
        if(nextLinkCheck!=0 && now()<nextLinkCheck)return;
        monitor.check();nextLinkCheck=end(500);
    }
    private boolean awaitReport(Reports server,Runnable prompt,long promptAt)throws IOException {
        purpleUntil=Math.min(budget.operation,promptAt+purpleMs);
        rejoin=new ApNetworkCheck.Rejoin(link.radio(),purpleUntil);
        try(Monitor monitor=link.monitor()){
            boolean accepted=waitForPeer(server,prompt,monitor,promptAt);
            if(accepted)budget.finish(now());
            return accepted;
        }catch(ApNetworkCheck.Failure lost){throw lost;}
        catch(IOException listener){
            // A torn-down network can invalidate the bound listener before the next poll.
            link.verify();throw listener;
        }
    }
    private boolean waitForPeer(Reports server,Runnable prompt,Monitor monitor,long promptAt)throws IOException {
        // The prompt changes the UI, not the lifetime of a partially received frame.
        while(active(purpleUntil)){
            checkWaitLink(monitor);
            maybePrompt(promptAt,prompt);
            Reader next;
            try{next=server.next(Math.min(100,remaining(purpleUntil)));}
            catch(SocketTimeoutException tick){continue;}
            catch(ListenerLost lost){
                // awaitReport independently verifies loss of the pinned Wi-Fi.
                // Do not use this exception to bypass any later queue drain.
                listenerLost=true;AP.record(REPORT_LISTENER_LOST);throw lost;
            }
            catch(ListenerUncertain uncertain){
                listenerUncertain=true;AP.record(REPORT_LISTENER_UNCERTAIN);throw uncertain;
            }
            catch(IOException uncertain){pendingReports++;AP.record(REPORT_LISTENER_UNCERTAIN);throw uncertain;}
            if(next==null)continue;
            pendingReports++;
            AP.record(REPORT_PEER_OPEN);
            long until=Math.min(purpleUntil,end(5000));
            byte[] b=new byte[36];int n;
            try(Reader peer=next){n=readFrame(peer,b,until,monitor,promptAt,prompt);}
            catch(ApNetworkCheck.Failure lost){throw lost;}
            catch(IOException uncertain){n=-1;}
            if(active(until) && (peerReport=Report.parse(b,n))!=null){pendingReports--;return true;}
            AP.record(REPORT_CONFLICT);return false;
        }
        return false;
    }
    private int readFrame(Reader peer,byte[] b,long until,Monitor monitor,long promptAt,Runnable prompt)throws IOException {
        // One frame per connection. Binary MAC/IP bytes may contain CRLF;
        // frame length is determined by the NUL after the name, not CRLF.
        int n=0;
        while(n<b.length && !cancelled && now()<until){
            if(monitor!=null){
                checkWaitLink(monitor);
                if(recovering){
                    if(!foreground.getAsBoolean())return -1;
                }else{
                    maybePrompt(promptAt,prompt);
                    if(!active(until))return -1;
                }
            }
            int k;
            try{k=peer.read(b,n,Math.min(100,remaining(until)));}catch(SocketTimeoutException tick){continue;}
            if(k<0)return -1;
            if(k==0)continue;
            n+=k;
            int z=2;while(z<n && b[z]!=0)z++;
            if(z>22 || n>z+13)return -1;
            if(n==z+13){
                // The peer need not close first. Reject any queued extension.
                try{if(peer.read(b,n,1)>0)return -1;}catch(SocketTimeoutException quiet){}
                return now()<until && !cancelled?n:-1;
            }
        }
        return -1;
    }
    // This can only be offered after send() has unwound its listener and first
    // reply reader. Never resend Finish, even if its reply was lost.
    boolean ssidHidden(){return reason==ApNetworkCheck.Reason.SSID_HIDDEN;}
    synchronized boolean canCheckHotspot(){return checkRefusal()==null;}
    synchronized boolean canRejoin(){return rejoinRefusal()==null;}
    synchronized void logRejoinRefusal(){
        if(finishAttempted)return; // Finish has its own independent outcome.
        SetupLog.Event stop=rejoinRefusal();
        if(stop!=null)AP.record(stop);
    }
    private boolean rejoinReportSafe(){
        if(peerReport!=null && !reported)return false;
        if(pendingReports!=0 || reported && !checkedReport)return false;
        return true;
    }
    // Called under the job lock. No log entry, even an ACK, grants permission.
    private SetupLog.Event rejoinRefusal(){
        SetupLog.Event refusal=checkRefusal();
        if(refusal!=null)return refusal;
        return listenerUncertain?REJOIN_REPORT_UNCERTAIN:null;
    }
    private SetupLog.Event checkRefusal(){
        if(cancelled)return REJOIN_CANCELLED;
        if(finishAttempted || recovering)return REJOIN_SPENT;
        if(!wroteDetails)return REJOIN_NOT_WRITTEN;
        if(cleanupFailed)return REJOIN_CLEANUP_FAILED;
        if(!readerStopped)return REJOIN_READER_ACTIVE;
        if(unexpectedAck)return REJOIN_BAD_ACK;
        if(!rejoinReportSafe())return pendingReports!=0?REJOIN_REPORT_PENDING:REJOIN_REPORT_UNCHECKED;
        if(rejoin==null)return REJOIN_NO_WINDOW;
        long time=now();
        if(time>=purpleUntil || time>=budget.finishBy || time>=rejoin.deadline)return REJOIN_EXPIRED;
        if(!rejoin.matches(link.radio(),time))return REJOIN_RADIO_INVALID;
        boolean disconnected=reason==ApNetworkCheck.Reason.NO_WIFI || reason==ApNetworkCheck.Reason.CHANGED ||
                reason==ApNetworkCheck.Reason.WRONG_SSID;
        if(listenerLost || listenerUncertain || ssidHidden()){
            if(!credentialAck)return REJOIN_NO_ACK;
            return disconnected || ssidHidden()?null:REJOIN_LINK_UNPROVEN;
        }
        return disconnected || reason==ApNetworkCheck.Reason.PENDING || reason==ApNetworkCheck.Reason.SOURCE ||
                reason==ApNetworkCheck.Reason.GATEWAY || reason==ApNetworkCheck.Reason.ROUTE?null:REJOIN_LINK_UNPROVEN;
    }
    long rejoinRemainingMs(){return Math.max(0,Math.min(rejoin.deadline,budget.finishBy)-now());}
    boolean matchesRejoin(String radio){return canCheckHotspot() && rejoin.matches(radio,clock.getAsLong());}
    private boolean finishAllowed(){
        return !listenerUncertain && pendingReports==0 && !cancelled && now()<budget.finishBy && (!recovering || (rejoinConfirmed && foreground.getAsBoolean() && now()<purpleUntil &&
            rejoin.authorized(link.radio(),clock.getAsLong())));
    }
    // Rejoining restores observation, not write authority. Only the native
    // focused button for the current question may release this worker.
    private volatile boolean rejoinConfirmed;
    private boolean questionOpen,freshReport;
    synchronized boolean confirmRejoin(boolean reportShown){
        if(!recovering || listenerUncertain || pendingReports!=0 || !questionOpen || reportShown!=freshReport || rejoinConfirmed ||
           !foreground.getAsBoolean() || cancelled || now()>=budget.finishBy)return false;
        questionOpen=false;
        if(!freshReport){yes=true;AP.record(PURPLE_CONFIRMED);}
        AP.record(FINISH_REQUESTED);rejoinConfirmed=true;return true;
    }
    private synchronized boolean acceptRejoinReport(Report next){
        // Once the write is claimed, a callback may confirm but never introduce a peer.
        if(finishAttempted && peerReport==null)return false;
        if(next==null || peerReport!=null && !peerReport.samePeer(next))return false;
        if(!freshReport){
            // A first report may have arrived in the same poll as a purple
            // tap. Consent belonged to the old question, not this new peer.
            rejoinConfirmed=false;yes=false;
            peerReport=next;reported=freshReport=true;questionOpen=false;
            AP.record(REPORT_RECEIVED);
        }
        return true;
    }
    private boolean awaitRejoinConsent(Reports server,Monitor monitor,long cycle,
                                       java.util.function.Consumer<Boolean> prompt)throws IOException {
        boolean offered=false;
        while(!rejoinConfirmed && !cancelled && foreground.getAsBoolean() && now()<budget.finishBy){
            checkWaitLink(monitor);
            if(cancelled || !foreground.getAsBoolean() || now()>=budget.finishBy)break;
            if(!offered && (freshReport || now()>=cycle)){
                if(!freshReport && server!=null)AP.record(REPORT_CYCLE_EXPIRED);
                synchronized(this){questionOpen=true;}
                prompt.accept(freshReport);offered=true;
            }
            long until=offered?budget.finishBy:cycle;
            int tick=(int)Math.min(100,until-now());
            if(tick<=0)continue;
            if(server==null){
                try{Thread.sleep(tick);}catch(InterruptedException e){Thread.currentThread().interrupt();return false;}
                continue;
            }
            Reader next;
            try{next=server.next(tick);}catch(SocketTimeoutException quiet){continue;}
            if(next==null)continue;
            pendingReports++;
            boolean alreadyReported=freshReport;
            try(Reader peer=next){
                if(alreadyReported && ++duplicateCount>16){AP.record(REPORT_FLOOD);return false;}
                byte[] data=new byte[36];
                int n=readFrame(peer,data,Math.min(budget.finishBy,end(5000)),monitor,Long.MAX_VALUE,null);
                if(!acceptRejoinReport(Report.parse(data,n))){AP.record(REPORT_CONFLICT);return false;}
            }
            pendingReports--;
            if(!alreadyReported)offered=false; // replace a still-open purple question
        }
        if(!offered && !freshReport && server!=null && !cancelled && now()>=cycle)AP.record(REPORT_CYCLE_EXPIRED);
        return rejoinConfirmed && finishAllowed();
    }
    // Only the local bind may be retried. No listener has accepted a peer and
    // no credential or Finish write is part of this operation.
    private Reports rearmListener(Monitor monitor)throws IOException {
        try{return link.listen();}
        catch(TemporaryBindFailure first){
            if(!retryWindow(200))throw first;
            try{Thread.sleep(200);}catch(InterruptedException e){
                Thread.currentThread().interrupt();throw new InterruptedIOException();
            }
            if(!retryWindow(0))throw first;
            monitor.check();link.verify();
            if(!retryWindow(0) || !java.util.Arrays.equals(submittedSource,link.source()))throw first;
            AP.record(REPORT_OPEN_RETRY);
            return link.listen();
        }
    }
    private boolean retryWindow(int delay){
        return !cancelled && foreground.getAsBoolean() && !finishAttempted && rejoinReportSafe() &&
            rejoin.authorized(link.radio(),now()+delay) && availableMs()>delay;
    }
    String finishOnly(Link fresh,java.util.function.BooleanSupplier current,
                      java.util.function.Consumer<Boolean> prompt){
        synchronized(this){
            if(!canRejoin() || !current.getAsBoolean() || !rejoin.claim(fresh.radio(),clock.getAsLong()))return "finish-not-sent";
            recovering=true;foreground=current;link=fresh;reason=null;yes=false;nextLinkCheck=0;
            budget.finishBy=Math.min(budget.finishBy,purpleUntil);
        }
        link.limit(this::availableMs);
        try(Monitor monitor=link.monitor()){
            monitor.check();link.verify();
            if(!current.getAsBoolean() || availableMs()==0)return "finish-not-sent";
            AP.record(REJOIN_VERIFIED);
            byte[] source=link.source();
            long cycle=rejoin.reportUntil(link.radio(),submittedSource,source,now(),budget.finishBy);
            if(cycle<0)return "finish-not-sent";
            if(cycle==0)AP.record(REPORT_ADDRESS_CHANGED);
            try(Reports server=cycle==0?null:rearmListener(monitor)){
                if(server!=null){
                    // Start the one cycle at listener readiness, never at Settings return.
                    cycle=rejoin.reportUntil(link.radio(),submittedSource,source,now(),budget.finishBy);
                    if(cycle<=0 || !current.getAsBoolean())return "finish-not-sent";
                    AP.record(REPORT_REARMED);
                }
                if(!awaitRejoinConsent(server,monitor,cycle,prompt))return "finish-not-sent";
                budget.finish(now());
                return sendFinish(server);
            }
        }catch(Exception e){
            if(finishAcknowledged){pendingReports++;AP.record(REPORT_CONFLICT);return "finish-acknowledged";}
            if(finishAttempted)pendingReports++; // a failed drain/close cannot authorize home recovery
            note(e);return finishAttempted?"finish-unconfirmed":"finish-not-sent";
        }finally{
            synchronized(this){questionOpen=false;}
            if(!finishAttempted && !cancelled && now()>=budget.finishBy)AP.record(REJOIN_EXPIRED);
        }
    }
    private String sendFinish(Reports server)throws IOException {
        if(!finishAllowed())return "finish-not-sent";
        link.limit(this::availableMs);
        AP.record(FINISH_CONNECT);
        link.verify();
        if(!finishAllowed())return "finish-not-sent";
        try(Socket s=link.connect()){
            activeSocket=s;
            if(!finishAllowed())return "finish-not-sent";
            AP.record(FINISH_CHECK);
            link.verify();
            // Drain after the final OS check, not just before the connection.
            if(server!=null && !uniqueCallback(server))return "finish-not-sent";
            write(s,FIN,null);AP.record(FINISH_WRITTEN);
            if(server!=null)checkedReport=false; // Only a clean post-Finish drain can release this veto.
            finishAcknowledged=ack(s,finishAckMs);
            String outcome=finishAcknowledged?"finish-acknowledged":"finish-unconfirmed";
            // Recheck after the reply: a late callback or failed listener
            // blocks handoff but cannot undo an exact finish acknowledgement.
            if(server!=null){
                try{uniqueCallback(server);}
                catch(IOException unavailable){AP.record(REPORT_CONFLICT);}
            }
            return outcome;
        }catch(ApNetworkCheck.Failure lost){throw lost;}
        catch(IOException transport){
            // Socket creation can race network loss. Only a fresh link failure
            // before any write can offer recovery, never a TCP refusal alone.
            if(!finishAttempted && !recovering && availableMs()>0)link.verify();
            throw transport;
        }
    }
    private boolean uniqueCallback(Reports server)throws IOException {
        checkedReport=false;
        if(pendingReports!=0)return false;
        // Hold a veto until the entire bounded queue is proven clean. A partial
        // frame, read/close failure or later good frame cannot clear uncertainty.
        pendingReports++;
        // Before FIN check only the queued callbacks. After the reply wait
        // for late conflicts for at most one second, inside the same budget.
        long until=Math.min(budget.finishBy,end(finishAttempted?1000:500));
        while(!cancelled && now()<until){
            Reader extra;
            try{extra=server.next(finishAttempted?remaining(until):1);}
            catch(SocketTimeoutException quiet){extra=null;}
            if(extra!=null){
                try(Reader peer=extra){
                    if(++duplicateCount>16){AP.record(REPORT_FLOOD);return false;}
                    if(peerReport==null && !recovering)break;
                    byte[] b=new byte[36];
                    int n=readFrame(peer,b,until,null,0,null);
                    Report next=Report.parse(b,n);
                    if(recovering ? !acceptRejoinReport(next) : !peerReport.samePeer(next))break;
                }
                continue;
            }
            if(cancelled || now()>=budget.finishBy || (!finishAttempted && now()>=until))break;
            pendingReports--;checkedReport=true;return true;
        }
        AP.record(REPORT_CONFLICT);return false;
    }
    String send(String ssid,String password,Runnable prompt){
        synchronized(this){if(used||cancelled||!validSsid(ssid)||!validPassword(password))return "not-sent";used=true;}
        try {
            link.limit(this::availableMs);remaining(budget.operation);
            AP.record(SEND_RECHECK);
            link.verify();AP.record(LISTENER_OPEN);prewrite="The report listener could not open.";try(Reports server=link.listen()){
                AP.record(DETAILS_CONNECT);
                prewrite="The phone could not connect to the device on Tittle-AP.";try(Socket s=link.connect()){
                    AP.record(DETAILS_CHECK);
                    prewrite="The final check before sending did not pass.";
                    byte[] n=ssid.getBytes(StandardCharsets.UTF_8),p=password.getBytes(StandardCharsets.UTF_8);
                    submittedSource=link.source().clone();
                    byte[] packet=ByteBuffer.allocate(n.length+p.length+10).put((byte)112).put((byte)7).put(n).put((byte)0).put(p).put((byte)0).put(submittedSource).put((byte)13).put((byte)10).array();
                    try{write(s,packet,server);wroteDetails=true;}finally{Arrays.fill(p,(byte)0);Arrays.fill(packet,(byte)0);}
                    long promptAt=end(reportMs);
                    AP.record(DETAILS_WRITTEN);
                    // Retail queues the report listener independently of the first reply reader.
                    // EOF, a lost ACK, or a slow join must not discard a valid report.
                    Thread firstReply=new Thread(()->{
                        try{credentialAck=ack(s,credentialAckMs);if(credentialAck)AP.record(DETAILS_ACK);}
                        catch(ProtocolException invalid){unexpectedAck=true;AP.record(DETAILS_UNEXPECTED);}
                        catch(SocketTimeoutException timeout){AP.record(DETAILS_TIMEOUT);}
                        catch(IOException missing){}
                        finally{try{s.close();}catch(IOException ignored){}}
                    },"android-ap-credential-reply");
                    firstReply.start();
                    try{
                        AP.record(REPORT_WAIT);
                        reported=awaitReport(server,prompt,promptAt);
                        if(reported)AP.record(REPORT_RECEIVED);
                        else if(pendingReports==0&&!cancelled&&!yes&&!unexpectedAck)AP.record(REPORT_TIMEOUT);
                    }finally{
                        waiting=false;
                        // Release the credential connection before opening FIN. Closing unblocks the reader.
                        try{s.close();}finally{firstReply.join(1000);}
                        if(firstReply.isAlive())throw new IOException();
                        readerStopped=true;
                    }
                }catch(IOException e){note(e);return submitted?"credentials-unconfirmed":"not-sent";}
                if(unexpectedAck||!credentialAck&&!reported&&!yes)return "credentials-unconfirmed";
                if(cancelled||!reported&&!yes)return "finish-not-sent";
                if(!uniqueCallback(server))return "finish-not-sent";
                return sendFinish(server);
            }
        }catch(Exception e){
            if(finishAcknowledged){pendingReports++;AP.record(REPORT_CONFLICT);return "finish-acknowledged";}
            note(e);return finishAttempted?"finish-unconfirmed":submitted?"finish-not-sent":"not-sent";
        }finally{waiting=false;}
    }
}
