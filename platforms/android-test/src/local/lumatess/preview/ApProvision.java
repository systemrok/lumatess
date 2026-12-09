package local.lumatess.preview;

import java.io.*;
import java.net.*;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.concurrent.TimeUnit;

/** One explicit submission. Transport owns OS validation and fixed endpoints; no retries. */
final class ApProvision {
    interface Link {
        byte[] source(); void verify() throws IOException; Socket connect() throws IOException;
        Reports listen() throws IOException;
    }
    interface Reports extends Closeable { Reader next(int timeout) throws IOException; }
    interface Reader extends Closeable { int read(byte[] data,int offset,int timeout) throws IOException; }
    private final Link link;
    private final int reportMs, purpleMs, credentialAckMs, finishAckMs;
    private volatile boolean credentialAck, unexpectedAck;
    private boolean reported, wroteDetails;
    private String prewrite="The setup Wi-Fi could not be verified.";
    boolean mayHandoff(String outcome){return "finish-acknowledged".equals(outcome)&&(reported||yes);}
    String firstReplyStatus(){return credentialAck?"Wi-Fi details acknowledged.":unexpectedAck?"Unexpected credential reply; setup stopped.":"No matching credential reply.";}
    String receipt(String outcome){
        if(!submitted)return "Wi-Fi details were not sent. "+prewrite+" Check the phone is still connected to Tittle-AP.";
        String details=(wroteDetails?"":"Credential write attempted; delivery unconfirmed. ")+firstReplyStatus();
        String join=reported?"Device reported a home Wi-Fi address.":"No valid home Wi-Fi report received."+(yes?" You confirmed blinking purple.":" Home Wi-Fi join is unconfirmed.");
        String finish;
        if("finish-acknowledged".equals(outcome))finish="AP finish acknowledged. Wait for purple to go out before rejoining home Wi-Fi.";
        else if(finishAttempted)finish="AP finish attempted without a matching reply. Do not repeat it. If purple goes out, rejoin home Wi-Fi and use Settings → Discover.";
        else if(reported||yes)finish="AP finish was not sent. Keep the phone on Tittle-AP and check the setup connection. No setup command will be retried.";
        else finish="AP finish was not sent. If still blinking blue, do not confirm purple. Check the exact 2.4 GHz home Wi-Fi name and password before starting a new setup attempt. Nothing will be retried.";
        return (cancelled?"Wait cancelled. ":"")+details+" "+join+" "+finish;
    }
    private volatile boolean cancelled, waiting, yes;
    private boolean used, submitted, finishAttempted;
    private volatile ApNetworkCheck.Reason reason;
    String linkIssue(){return reason==null?null:reason.message;}
    private void note(Exception e){if(e instanceof ApNetworkCheck.Failure)reason=((ApNetworkCheck.Failure)e).reason;}
    private static final byte[] ACK={0,0,13,10}, FIN={112,9,13,10};
    // Retail uses 30 s for the first socket and 5 s for FIN. The two-minute
    // join window is our bounded policy, independent of either response.
    ApProvision(Link link){this(link,45000,75000,30000,5000);}
    ApProvision(Link link,int reportMs,int purpleMs,int ackMs){this(link,reportMs,purpleMs,ackMs,ackMs);}
    ApProvision(Link link,int reportMs,int purpleMs,int credentialAckMs,int finishAckMs){this.link=link;this.reportMs=reportMs;this.purpleMs=purpleMs;this.credentialAckMs=credentialAckMs;this.finishAckMs=finishAckMs;}
    synchronized void cancel(){cancelled=true;}
    boolean awaitingPurple(){return waiting&&active(purpleUntil);}
    synchronized void purple(){if(awaitingPurple())yes=true;}
    static boolean valid(String value,int max,boolean empty){return value!=null && (empty||!value.isEmpty()) && value.indexOf(0)<0 && value.indexOf('\r')<0 && value.indexOf('\n')<0 && StandardCharsets.UTF_8.newEncoder().canEncode(value) && value.getBytes(StandardCharsets.UTF_8).length<=max;}
    private static long end(int ms){return System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(ms);}
    private static int remaining(long deadline)throws IOException {long n=deadline-System.nanoTime();if(n<=0)throw new SocketTimeoutException();return (int)Math.max(1,TimeUnit.NANOSECONDS.toMillis(n));}
    private void write(Socket s,byte[] data,Reports beforeSubmission)throws IOException {
        link.verify();
        if(beforeSubmission!=null){
            // A queued callback cannot belong to details we have not written. Do not reuse it.
            try(Reader early=beforeSubmission.next(1)){
                if(early!=null){prewrite="The device contacted the phone before this submission began.";throw new IOException();}
            }catch(SocketTimeoutException empty){}
        }
        synchronized(this){if(cancelled||s.getInputStream().available()!=0)throw new IOException();
        if(beforeSubmission==null)finishAttempted=true;else submitted=true;
        s.getOutputStream().write(data);
        }
    }
    private boolean ack(Socket s,int ms)throws IOException {
        long until=end(ms);InputStream in=s.getInputStream();
        for(byte b:ACK){s.setSoTimeout(remaining(until));int next=in.read();if(next<0)return false;if(next!=(b&255))throw new ProtocolException();}
        if(in.available()!=0)throw new ProtocolException();return true;
    }
    private static boolean report(byte[] data,int n){
        if(n<16||data[0]!=112||data[1]!=8||data[n-2]!=13||data[n-1]!=10)return false;
        int z=2;while(z<n&&data[z]!=0)z++;if(z==2||n!=z+13)return false;
        try {String name=StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(data,2,z-2)).toString();if(name.trim().isEmpty()||name.matches("(?s).*[\\p{Cc}\\p{Cf}\\u2028\\u2029].*"))return false;}catch(Exception e){return false;}
        if((data[z+1]&1)!=0)return false;
        boolean tail=false;for(int i=z+2;i<=z+6;i++)tail|=data[i]!=0;
        if(!tail&&(data[z+1]==0||data[z+1]==2))return false;
        int a=data[z+7]&255,b=data[z+8]&255;
        return (a==10 || a==172&&b>=16&&b<=31 || a==192&&b==168) && !(a==192&&b==168&&data[z+9]==1&&data[z+10]==1);
    }
    private volatile long purpleUntil;
    private boolean active(long until){return !cancelled&&!unexpectedAck&&!yes&&System.nanoTime()<until;}
    private void maybePrompt(long promptAt,Runnable prompt){
        if(!waiting&&System.nanoTime()>=promptAt&&active(purpleUntil)){waiting=true;prompt.run();}
    }
    private boolean awaitReport(Reports server,Runnable prompt)throws IOException {
        long promptAt=end(reportMs);purpleUntil=promptAt+TimeUnit.MILLISECONDS.toNanos(purpleMs);
        // The prompt changes the UI, not the lifetime of a partially received frame.
        while(active(purpleUntil)){
            maybePrompt(promptAt,prompt);
            Reader next;
            try{next=server.next(Math.min(100,remaining(purpleUntil)));}catch(SocketTimeoutException tick){continue;}
            if(next==null)continue;
            try(Reader peer=next){
                long until=Math.min(purpleUntil,end(5000));byte[] b=new byte[1024];int n=0;
                while(n<b.length&&active(until)){
                    maybePrompt(promptAt,prompt);
                    int k;try{k=peer.read(b,n,Math.min(100,remaining(until)));}catch(SocketTimeoutException tick){continue;}
                    if(k<0)break;n+=k;if(k>0&&active(until)&&report(b,n))return true;
                }
            }catch(IOException ignored){/* One disconnected callback is not the end of the join window. */}
        }
        return false;
    }
    String send(String ssid,String password,Runnable prompt){
        synchronized(this){if(used||cancelled||!valid(ssid,32,false)||!valid(password,64,true))return "not-sent";used=true;}
        try {
            link.verify();prewrite="The report listener could not open.";try(Reports server=link.listen()){
                prewrite="The phone could not connect to the device on Tittle-AP.";try(Socket s=link.connect()){
                    prewrite="The final check before sending did not pass.";
                    byte[] n=ssid.getBytes(StandardCharsets.UTF_8),p=password.getBytes(StandardCharsets.UTF_8);
                    byte[] packet=ByteBuffer.allocate(n.length+p.length+10).put((byte)112).put((byte)7).put(n).put((byte)0).put(p).put((byte)0).put(link.source()).put((byte)13).put((byte)10).array();
                    try{write(s,packet,server);wroteDetails=true;}finally{Arrays.fill(p,(byte)0);Arrays.fill(packet,(byte)0);}
                    // Retail queues the report listener independently of the first reply reader.
                    // EOF, a lost ACK, or a slow join must not discard a valid report.
                    Thread firstReply=new Thread(()->{
                        try{credentialAck=ack(s,credentialAckMs);}catch(ProtocolException invalid){unexpectedAck=true;}catch(IOException missing){}
                        finally{try{s.close();}catch(IOException ignored){}}
                    },"android-ap-credential-reply");
                    firstReply.start();
                    try{
                        reported=awaitReport(server,prompt);
                    }finally{
                        waiting=false;
                        // Release the credential connection before opening FIN. Closing unblocks the reader.
                        try{s.close();}finally{firstReply.join(1000);}
                        if(firstReply.isAlive())throw new IOException();
                    }
                }catch(IOException e){note(e);return submitted?"credentials-unconfirmed":"not-sent";}
                if(unexpectedAck||!credentialAck&&!reported&&!yes)return "credentials-unconfirmed";
                if(cancelled||!reported&&!yes)return "finish-not-sent";
                link.verify();try(Socket s=link.connect()){write(s,FIN,null);return ack(s,finishAckMs)?"finish-acknowledged":"finish-unconfirmed";}
            }
        }catch(Exception e){note(e);return finishAttempted?"finish-unconfirmed":submitted?"finish-not-sent":"not-sent";}finally{waiting=false;}
    }
}
