"""Pure permission policy and static source only. No Activity, network, credentials or wizard."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SRC = Path(__file__).resolve().parents[1]/'src/local/lumatess/preview'

def source(name):
    return (SRC/(name+'.java')).read_text(encoding='utf-8')


class Rejoin(unittest.TestCase):
    def test_same_radio_bounded_single_permission(self):
        self.assertTrue('static final class Rejoin' in source('ApNetworkCheck'), 'missing bounded AP rejoin policy')
        self.assertIn('long reportUntil(',source('ApNetworkCheck'),'no bounded same-address cycle')
        with tempfile.TemporaryDirectory(dir=os.environ.get('TMPDIR')) as d:
            fixture = Path(d)/'PermissionCheck.java'
            fixture.write_text(r'''package local.lumatess.preview;
import static local.lumatess.preview.ApNetworkCheck.*;
class PermissionCheck {
    static final String R="62:01:94:aa:bb:cc";
    static Rejoin gate(){ return new Rejoin(R,100); }
    public static void main(String[] args){
        Rejoin g=gate();
        for(String other:new String[]{null,"", "62:01:94:aa:bb:cd", "60:01:94:aa:bb:cc", "02:00:00:00:00:00", "ff:ff:ff:ff:ff:ff"}){
            assert !g.matches(other,99);
            assert !new Rejoin(other,100).matches(R,99);
        }
        assert !new Rejoin("02:00:00:00:00:00",100).matches("02:00:00:00:00:00",1);
        assert !g.matches(R,100) && !g.claim(R,100);
        assert g.matches(R,99) && g.matches(R.toUpperCase(java.util.Locale.ROOT),99);
        assert !g.claim("62:01:94:aa:bb:cd",99);
        assert g.claim(R,99);assert !g.claim(R,99) && !g.matches(R,99);
        assert g.authorized(R,99) && !g.authorized(R,100) && !g.authorized("62:01:94:aa:bb:cd",99);
        g.revoke();assert !g.authorized(R,99) && !g.claim(R,99);
        g=gate();g.revoke();assert !g.matches(R,99) && !g.authorized(R,99);
        assert !gate().authorized(R,99);
        byte[] submitted={(byte)192,(byte)168,1,7}, current=submitted.clone();
        Rejoin visit=new Rejoin(R,15000);
        assert visit.reportUntil(R,submitted,current,100,16000)==-1; // no claim
        assert visit.claim(R,100);
        assert visit.reportUntil(R,submitted,current,100,16000)==11100;
        assert visit.reportUntil(R,submitted,current,6000,16000)==15000;
        assert visit.reportUntil(R,submitted,current,6000,6001)==6001;
        assert visit.reportUntil(R,submitted,current,6000,6000)==-1;
        assert visit.reportUntil(R,submitted,current,15000,16000)==-1;
        assert visit.reportUntil(R,null,current,100,16000)==-1;
        assert visit.reportUntil(R,submitted,new byte[3],100,16000)==-1;
        assert visit.reportUntil("62:01:94:aa:bb:cd",submitted,current,100,16000)==-1;
        current[3]++;assert visit.reportUntil(R,submitted,current,100,16000)==0;
        visit.revoke();assert visit.reportUntil(R,submitted,current,100,16000)==-1;
    }
}
''',encoding='utf8')
            subprocess.run(['javac','--release','8','-Xlint:-options','-encoding','UTF-8','-d',d,
                            SRC/'ApNetworkCheck.java',SRC/'ApLinkProof.java',SRC/'TittleStatus.java',fixture],check=True)
            subprocess.run(['java','-ea','-cp',d,'local.lumatess.preview.PermissionCheck'],check=True)

    def test_hidden_ssid_after_ack_can_only_offer_a_fresh_check(self):
        # Exercise the decision only. Never call send(), finishOnly(), an Activity or a network.
        with tempfile.TemporaryDirectory(dir=os.environ.get('TMPDIR')) as d:
            fixture=Path(d)/'HiddenName.java'
            fixture.write_text(r'''package local.lumatess.preview;
import static local.lumatess.preview.ApNetworkCheck.*;
class HiddenName {
    static final String radio="62:01:94:aa:bb:cc";
    static void set(ApProvision job,String key,Object value)throws Exception{
        java.lang.reflect.Field f=ApProvision.class.getDeclaredField(key);
        f.setAccessible(true);f.set(job,value);
    }
    static ApProvision fixture()throws Exception{
        ApProvision job=new ApProvision(new ApProvision.Link(){
            public String radio(){return HiddenName.radio;}
            public byte[] source(){throw new AssertionError();}
            public void verify(){throw new AssertionError();}
            public java.net.Socket connect(){throw new AssertionError();}
            public ApProvision.Reports listen(){throw new AssertionError();}
        },()->10L);
        for(String key:new String[]{"submitted","wroteDetails","credentialAck","readerStopped"})set(job,key,true);
        set(job,"reason",Reason.SSID_HIDDEN);set(job,"purpleUntil",100L);
        set(job,"rejoin",new Rejoin(radio,100L));return job;
    }
    public static void main(String[] args)throws Exception{
        // A first report after Finish cannot create a target. Only exact duplicates survive.
        byte[] frame={112,8,65,0,96,1,2,3,4,5,10,1,2,3,13,10};
        ApProvision.Report first=ApProvision.Report.parse(frame,frame.length);
        assert first!=null;
        java.lang.reflect.Method accept=ApProvision.class.getDeclaredMethod("acceptRejoinReport",ApProvision.Report.class);
        accept.setAccessible(true);
        ApProvision sealed=fixture();set(sealed,"recovering",true);set(sealed,"finishAttempted",true);
        assert !(Boolean)accept.invoke(sealed,first):"first report after Finish must veto recovery";
        assert sealed.homeReport()==null;
        ApProvision pinned=fixture();set(pinned,"recovering",true);set(pinned,"peerReport",first);
        set(pinned,"reported",true);set(pinned,"freshReport",true);set(pinned,"finishAttempted",true);
        assert (Boolean)accept.invoke(pinned,first);
        frame[2]=66;
        assert !(Boolean)accept.invoke(pinned,ApProvision.Report.parse(frame,frame.length));
        ApProvision job=fixture();
        assert job.canRejoin():"SSID_HIDDEN after DETAILS_ACK must permit rechecking the original hotspot";
        assert !job.awaitingPurple() && !job.mayHandoff("finish-acknowledged");
        assert job.matchesRejoin(radio) && !job.matchesRejoin(null) && !job.matchesRejoin("62:01:94:aa:bb:cd");
        for(String key:new String[]{"wroteDetails","credentialAck","readerStopped"}){
            job=fixture();set(job,key,false);assert !job.canRejoin():key;
        }
        for(String key:new String[]{"unexpectedAck","finishAttempted","cancelled","recovering","reported"}){
            job=fixture();set(job,key,true);assert !job.canRejoin():key;
        }
        job=fixture();set(job,"pendingReports",1);assert !job.canRejoin();
        job=fixture();set(job,"purpleUntil",10L);assert !job.canRejoin();
        job=fixture();set(job,"rejoin",new Rejoin(radio,10L));assert !job.canRejoin();
        for(Reason r:new Reason[]{Reason.VPN,Reason.BLOCKED,Reason.LOCATION_ACCESS,Reason.MULTIPLE_WIFI,Reason.BSSID_HIDDEN}){
            job=fixture();set(job,"reason",r);assert !job.canRejoin():r;
        }
    }
}
''',encoding='utf8')
            subprocess.run(['javac','--release','8','-Xlint:-options','-encoding','UTF-8','-d',d,
                            '-sourcepath',SRC.parents[2],fixture],check=True)
            subprocess.run(['java','-ea','-cp',d,'local.lumatess.preview.HiddenName'],check=True)


    def test_listener_loss_before_accept_is_not_a_partial_report(self):
        # Run the real listener, wait loop and rejoin gates with inert Android FDs.
        # No network, credentials, setup sender, wizard or Android runtime.
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            def stub(path, text):
                out = root / path
                out.parent.mkdir(parents=True,exist_ok=True)
                out.write_text(text,encoding='utf8')
            stub('android/net/Network.java','''package android.net;
public class Network { public void bindSocket(java.io.FileDescriptor fd)throws java.io.IOException{} }''')
            stub('android/system/OsConstants.java','''package android.system;
public class OsConstants {
    public static final int AF_INET=2, SOCK_STREAM=1, O_NONBLOCK=2048,
      POLLIN=1, POLLERR=8, POLLHUP=16, POLLNVAL=32, EAGAIN=11, EINVAL=22,
      ENETDOWN=100, ENETUNREACH=101, ECONNABORTED=103, ENODEV=19, SOL_SOCKET=1, SO_REUSEADDR=2, EADDRINUSE=98, EADDRNOTAVAIL=99;
}''')
            stub('android/system/StructPollfd.java','''package android.system;
public class StructPollfd {public java.io.FileDescriptor fd; public short events,revents;}''')
            stub('android/system/ErrnoException.java','''package android.system;
public class ErrnoException extends Exception {public final int errno; ErrnoException(int n){errno=n;}}''')
            stub('android/system/Os.java','''package android.system;
import java.io.FileDescriptor;
import java.net.*;
import static android.system.OsConstants.*;
public class Os {
    public static String mode;
    public static InetAddress local;
    public static int accepted,closed,opens; static FileDescriptor reuse;
    public static Runnable afterByte;
    public static FileDescriptor socket(int a,int b,int c){opens++;return new FileDescriptor();}
    public static void setsockoptInt(FileDescriptor fd,int level,int opt,int val)throws ErrnoException{
        assert level==SOL_SOCKET && opt==SO_REUSEADDR && val==1;reuse=fd;
    }
    public static void bind(FileDescriptor fd,InetAddress ip,int port)throws ErrnoException,SocketException{
        if(mode.equals("wrapped") && opens==1){
            SocketException problem=new SocketException("private");problem.initCause(new ErrnoException(EADDRNOTAVAIL));throw problem;
        }
        local=ip;assert port==9999;
        if(mode.equals("stale") && fd!=reuse)throw new ErrnoException(EADDRINUSE);
        if(mode.equals("denied"))throw new ErrnoException(13);
        if(mode.equals("busy") || opens==1 && (mode.equals("temp") || mode.equals("expired") || mode.equals("blur") || mode.equals("changed")))throw new ErrnoException(EADDRINUSE);
        if(mode.startsWith("peerRetry") && opens==1)throw new ErrnoException(EADDRINUSE);
        if(mode.equals("missing") && opens==1)throw new ErrnoException(EADDRNOTAVAIL);
    }
    public static void listen(FileDescriptor fd,int n)throws ErrnoException{if(mode.equals("listenFail"))throw new ErrnoException(EADDRINUSE);}
    public static void close(FileDescriptor fd)throws ErrnoException{closed++;}
    public static int poll(StructPollfd[] f,int ms)throws ErrnoException{
        if(mode.equals("temp")||mode.equals("stale")||mode.equals("missing")||mode.equals("wrapped"))throw new ErrnoException(ENETDOWN);
        if(mode.equals("down"))throw new ErrnoException(ENETDOWN);
        if(mode.equals("pollUnknown"))throw new ErrnoException(EINVAL);
        f[0].revents=(short)(mode.equals("hangup")?POLLHUP:mode.equals("error")?POLLERR:
            mode.equals("invalid")?POLLNVAL:mode.equals("mixedStopped")?POLLIN|POLLHUP|POLLERR:
            mode.startsWith("mixed")?POLLIN|POLLHUP:POLLIN);
        return 1;
    }
    public static FileDescriptor accept(FileDescriptor fd,InetSocketAddress peer)throws ErrnoException{
        if(mode.equals("acceptDown") || mode.equals("mixed"))throw new ErrnoException(ENETDOWN);
        if(mode.equals("abort"))throw new ErrnoException(ECONNABORTED);
        if(mode.equals("empty") || mode.equals("mixedEmpty"))throw new ErrnoException(EAGAIN);
        if(mode.equals("failed"))throw new ErrnoException(999);
        if(mode.endsWith("Stopped"))throw new ErrnoException(EINVAL);
        if(!mode.startsWith("peer") && !mode.equals("mixedPeer"))throw new AssertionError(mode);
        accepted++;return new FileDescriptor();
    }
    public static SocketAddress getsockname(FileDescriptor fd)throws ErrnoException{
        if(mode.equals("peerError"))throw new ErrnoException(ENETDOWN);
        return new InetSocketAddress(local,9999);
    }
    public static int recvfrom(FileDescriptor fd,byte[] b,int off,int len,int flags,InetSocketAddress from)throws ErrnoException{
        if(mode.startsWith("peerRetry")){
            if(off!=0)throw new ErrnoException(EAGAIN);
            byte[] frame={112,8,65,0,98,1,2,3,4,5,10,0,0,30,13,10};
            if(mode.equals("peerRetryConflict"))frame[13]++;
            System.arraycopy(frame,0,b,0,frame.length);return frame.length;
        }
        b[off]=112;afterByte.run();return 1;
    }
}''')
            stub('Loss.java',r'''package local.lumatess.preview;
import java.io.*;
import java.net.*;
import java.lang.reflect.*;
import android.system.Os;
import static local.lumatess.preview.ApNetworkCheck.*;
class Loss {
    static final String radio="62:01:94:aa:bb:cc";
    static final byte[] address={(byte)192,(byte)168,1,2};
    static void set(ApProvision job,String key,Object value)throws Exception{
        Field f=ApProvision.class.getDeclaredField(key);f.setAccessible(true);f.set(job,value);
    }
    static Method method(String name,Class<?>...types)throws Exception{
        Method m=ApProvision.class.getDeclaredMethod(name,types);m.setAccessible(true);return m;
    }
    static class Link implements ApProvision.Link {
        long now=1000;
        Reason reason=Reason.NO_WIFI;
        public String radio(){return radio;}
        public byte[] source(){return address;}
        public Socket connect(){throw new AssertionError("No writes");}
        public ApProvision.Reports listen()throws IOException{throw new AssertionError();}
        public void verify()throws IOException{if(reason!=null)throw new Failure(reason);}
        public ApProvision.Monitor monitor(){return ()->{if(now>1000)verify();now+=600;};}
    }
    static Link original;
    static ApProvision loss(String mode,boolean ack,Reason reason)throws Exception{
        Link link=new Link();link.reason=reason;original=link;
        ApProvision job=new ApProvision(link,()->link.now);
        for(String name:new String[]{"submitted","wroteDetails","readerStopped"})set(job,name,true);
        set(job,"credentialAck",ack);set(job,"submittedSource",address);
        Os.mode=mode;Os.accepted=Os.closed=0;Os.afterByte=()->link.now+=600;
        // The fake accept leaves peer initialized to the wildcard sentinel.
        InetAddress target=mode.equals("peerWrong")?InetAddress.getByAddress(address):new InetSocketAddress(0).getAddress();
        try(ApReportListener reports=new ApReportListener(new android.net.Network(),InetAddress.getByAddress(address),target)){
            method("awaitReport",ApProvision.Reports.class,Runnable.class,long.class).invoke(job,reports,
                (Runnable)()->{throw new AssertionError();},46000L);
            throw new AssertionError(mode);
        }catch(InvocationTargetException e){
            if(reason!=null)assert ((Failure)e.getCause()).reason==reason;
            method("note",Exception.class).invoke(job,e.getCause());
        }
        assert Os.closed==1+Os.accepted;
        assert !job.mayCheckHome("credentials-unconfirmed") && !job.mayHandoff("finish-acknowledged");
        return job;
    }
    static void checkPrompt(String mode,Reason reason,boolean addressChanged)throws Exception{
        ApProvision job=loss(mode,true,reason);
        assert job.canRejoin():mode+" / "+reason+" should allow fresh verification";
        long before=job.rejoinRemainingMs();
        boolean[] shown={false};
        Link fresh=new Link(){
            public byte[] source(){return addressChanged?new byte[]{(byte)192,(byte)168,1,3}:address;}
            public ApProvision.Monitor monitor(){return ()->{};}
            public ApProvision.Reports listen(){
                assert !addressChanged;
                return new ApProvision.Reports(){
                    public ApProvision.Reader next(int wait){original.now+=wait;return null;}
                    public void close(){}
                };
            }
        };
        fresh.reason=null;
        // Advance the original job clock, not the replacement link's clock.
        assert !job.matchesRejoin("62:01:94:aa:bb:ce");
        String result=job.finishOnly(fresh,()->true,reported->{
            assert !reported && !shown[0];shown[0]=true;
            assert !job.confirmRejoin(true):"wrong prompt must not release Finish";
            assert job.rejoinRemainingMs()==before-(addressChanged?0:11000);
            job.cancel();
        });
        assert shown[0] && result.equals("finish-not-sent");
        assert !job.canRejoin() && !job.confirmRejoin(false);
        assert job.finishOnly(fresh,()->true,r->{throw new AssertionError();}).equals("finish-not-sent");
    }
    static void checkPhase(String mode,String... expected)throws Exception{
        ApProvision job=loss(mode,true,Reason.SSID_HIDDEN);
        StringBuilder suffix=new StringBuilder();
        for(String label:expected)suffix.append(label).append("|");
        suffix.append("WIFI_BLOCKED SSID_HIDDEN");
        String log=SetupLog.snapshot().replaceAll("[0-9]+ AP ","").replace("\n","|");
        assert log.endsWith(suffix.toString()):mode;
        assert !job.confirmRejoin(false);
    }
    static void requireFreshProof()throws Exception{
        for(String fault:new String[]{"differentRadio","differentRoute","lostFocus","expired","cancelled"}){
            ApProvision job=loss("mixedStopped",true,Reason.SSID_HIDDEN);
            Link link=new Link(){
                public String radio(){return fault.equals("differentRadio")?"62:01:94:aa:bb:ce":radio;}
                public ApProvision.Monitor monitor(){return ()->{};}
            };
            link.reason=fault.equals("differentRoute")?Reason.ROUTE:null;
            if(fault.equals("expired"))original.now+=job.rejoinRemainingMs();
            if(fault.equals("cancelled"))job.cancel();
            String outcome=job.finishOnly(link,()->!fault.equals("lostFocus"),b->{throw new AssertionError(fault);});
            assert outcome.equals("finish-not-sent") && !job.confirmRejoin(false):fault;
        }
    }
    // A callback can arrive in the very poll where the focused owner
    // confirms purple. The first tap cannot answer the replacement question.
    static void lateReportNeedsNewConsent()throws Exception{
        ApProvision job=loss("mixedEmpty",true,Reason.SSID_HIDDEN);
        java.util.List<Boolean> prompts=new java.util.ArrayList<>();
        Link fresh=new Link(){
            public ApProvision.Monitor monitor(){return ()->{};}
            public ApProvision.Reports listen(){
                return new ApProvision.Reports(){
                    boolean delivered;
                    public ApProvision.Reader next(int wait){
                        original.now+=wait;
                        if(prompts.isEmpty() || delivered)return null;
                        delivered=true;
                        assert job.confirmRejoin(false);
                        return new ApProvision.Reader(){
                            public int read(byte[] b,int at,int ms){
                                if(at!=0)return 0;
                                byte[] frame={112,8,65,0,96,1,2,3,4,5,10,1,2,3,13,10};
                                System.arraycopy(frame,0,b,0,frame.length);return frame.length;
                            }
                            public void close(){}
                        };
                    }
                    public void close(){}
                };
            }
        };
        fresh.reason=null;
        String result=job.finishOnly(fresh,()->true,reported->{
            prompts.add(reported);
            if(reported){assert !job.confirmRejoin(false);job.cancel();}
        });
        assert prompts.equals(java.util.Arrays.asList(false,true)):prompts;
        assert result.equals("finish-not-sent") && !job.canRejoin();
    }
    // Pixel: the original valid report was drained before the link changed.
    // An actual listener re-open is still mandatory before asking for consent.
    static void reopen(String fault,int attempts,boolean armed,String marker)throws Exception{
        Link old=new Link();ApProvision job=new ApProvision(old,()->old.now);
        for(String k:new String[]{"submitted","wroteDetails","readerStopped","credentialAck","reported","checkedReport"})set(job,k,true);
        byte[] bytes={112,8,65,0,98,1,2,3,4,5,10,0,0,30,13,10};
        ApProvision.Report report=ApProvision.Report.parse(bytes,bytes.length);assert report!=null;
        set(job,"peerReport",report);set(job,"submittedSource",address);set(job,"reason",Reason.CHANGED);
        set(job,"purpleUntil",120000L);set(job,"rejoin",new Rejoin(radio,120000L));
        Os.mode=fault;Os.opens=Os.closed=Os.accepted=0;int[] checks={0};boolean[] shown={false};
        Link fresh=new Link(){
            public ApProvision.Monitor monitor(){return ()->{checks[0]++;};}
            public ApProvision.Reports listen()throws IOException{
                if(Os.opens!=0)assert checks[0]>=2 && Os.closed==1;
                if(fault.equals("expired"))old.now=120000;
                return new ApReportListener(new android.net.Network(),InetAddress.getByAddress(address),new InetSocketAddress(0).getAddress());
            }
            public void verify()throws IOException{if(Os.opens>0 && fault.equals("changed"))throw new Failure(Reason.CHANGED);}
        };
        String result=job.finishOnly(fresh,()->!fault.equals("blur")||Os.opens==0,b->{assert b && !job.confirmRejoin(false);shown[0]=true;job.cancel();});
        String log=SetupLog.snapshot();log=log.substring(log.lastIndexOf("AP REJOIN_VERIFIED"));
        assert Os.opens==attempts:fault+" attempts="+Os.opens+" "+log;
        assert Os.closed==Os.opens+Os.accepted && log.contains(marker):fault+" "+log;
        assert log.contains("REPORT_REARMED")==armed && shown[0]==fault.equals("peerRetry"):fault+" "+log;
        assert result.equals("finish-not-sent") && !job.canRejoin() && !job.confirmRejoin(false);
        assert !log.contains("FINISH_CONNECT") && !log.contains("FINISH_WRITTEN");
    }
    public static void main(String[] args)throws Exception{
        reopen("wrapped",2,true,"REPORT_OPEN_BIND|99");
        reopen("temp",2,true,"REPORT_OPEN_RETRY");reopen("stale",1,true,"REPORT_REARMED");
        reopen("missing",2,true,"REPORT_OPEN_BIND|99");reopen("busy",2,false,"REPORT_OPEN_BIND|98");
        reopen("denied",1,false,"REPORT_OPEN_BIND|13");
        reopen("listenFail",1,false,"REPORT_OPEN_LISTEN|98");
        reopen("peerRetry",2,true,"REPORT_RECEIVED");
        reopen("peerRetryConflict",2,true,"REPORT_CONFLICT");
        for(String stop:new String[]{"expired","changed","blur"})reopen(stop,1,false,"REPORT_OPEN_BIND|98");
        checkPhase("mixedStopped","REPORT_POLL_MIXED","REPORT_ACCEPT_STOPPED","REPORT_LISTENER_LOST");
        checkPhase("empty","REPORT_ACCEPT_EMPTY","REPORT_LISTENER_LOST");
        checkPhase("pollUnknown","REPORT_POLL_FAILED","REPORT_LISTENER_UNCERTAIN");
        checkPhase("abort","REPORT_ACCEPT_ABORTED","REPORT_LISTENER_UNCERTAIN");
        checkPhase("failed","REPORT_ACCEPT_FAILED","REPORT_LISTENER_UNCERTAIN");
        checkPhase("peerWrong","REPORT_ENDPOINT_REJECTED","REPORT_LISTENER_UNCERTAIN");
        checkPhase("peerPartial","REPORT_PEER_OPEN");
        requireFreshProof();
        lateReportNeedsNewConsent();
        checkPrompt("hangup",Reason.NO_WIFI,true);checkPrompt("hangup",Reason.NO_WIFI,false);
        for(String mode:new String[]{"hangup","down","acceptDown"}){
            checkPrompt(mode,Reason.SSID_HIDDEN,false);
            assert !loss(mode,false,Reason.SSID_HIDDEN).canRejoin();
        }
        for(String mode:new String[]{"hangup","error","down","acceptDown"}){
            ApProvision job=loss(mode,true,Reason.NO_WIFI);
            assert job.canRejoin():mode+" before any accepted peer should allow a fresh check";
            assert job.matchesRejoin(radio) && !job.matchesRejoin("62:01:94:aa:bb:ce");
            assert !job.confirmRejoin(false);
            job.cancel();assert !job.canRejoin();
            assert !loss(mode,false,Reason.NO_WIFI).canRejoin();
            assert !loss(mode,true,null).canRejoin();
            assert !loss(mode,true,Reason.VPN).canRejoin();
        }
        // RC15 returned before trying a nonblocking accept on mixed readiness.
        // Now require explicit pre-accept evidence before considering the prompt.
        for(String mode:new String[]{"acceptStopped","mixed","mixedStopped","mixedEmpty","empty"}){
            checkPrompt(mode,Reason.SSID_HIDDEN,false);
            assert Os.accepted==0;
            assert !loss(mode,false,Reason.SSID_HIDDEN).canRejoin();
            assert !loss(mode,true,null).canRejoin();
            assert !loss(mode,true,Reason.VPN).canRejoin();
        }
        for(String mode:new String[]{"abort","invalid","pollUnknown","failed"}){
            ApProvision uncertain=loss(mode,true,Reason.SSID_HIDDEN);
            assert uncertain.canCheckHotspot() && !uncertain.canRejoin():mode;
            assert !(Boolean)method("finishAllowed").invoke(uncertain):mode;
            assert uncertain.matchesRejoin(radio):"check the radio without enabling Finish: "+mode;
            assert !uncertain.matchesRejoin("62:01:94:aa:bb:ce");
            assert !uncertain.confirmRejoin(false);
            assert uncertain.finishOnly(new Link(),()->true,b->{throw new AssertionError();}).equals("finish-not-sent");
            uncertain.logRejoinRefusal();
            assert SetupLog.snapshot().endsWith("AP REJOIN_REPORT_UNCERTAIN"):mode;
            uncertain.cancel();assert !uncertain.canCheckHotspot();
            assert !loss(mode,false,Reason.SSID_HIDDEN).matchesRejoin(radio);
            assert !loss(mode,true,Reason.VPN).matchesRejoin(radio);
        }
        for(Reason reason:new Reason[]{Reason.NO_WIFI,Reason.SSID_HIDDEN})
        for(String mode:new String[]{"peerWrong","peerError","mixedPeer","peerPartial"}){
            ApProvision blocked=loss(mode,true,reason);
            assert Os.accepted==1 && !blocked.canRejoin() && !blocked.matchesRejoin(radio):mode;
            blocked.logRejoinRefusal();
            assert SetupLog.snapshot().endsWith("AP REJOIN_REPORT_PENDING"):mode;
        }
        for(String field:new String[]{"cancelled","unexpectedAck","recovering","finishAttempted"}){
            ApProvision refused=loss("down",true,Reason.NO_WIFI);
            set(refused,field,true);assert !refused.canRejoin():field;
        }
        ApProvision expired=loss("down",true,Reason.NO_WIFI);
        original.now+=expired.rejoinRemainingMs();assert !expired.canRejoin();
        ApProvision unfocused=loss("error",true,Reason.NO_WIFI);
        assert unfocused.finishOnly(new Link(),()->false,b->{throw new AssertionError();}).equals("finish-not-sent");
        ApProvision unproven=loss("down",true,null);
        unproven.logRejoinRefusal();
        assert SetupLog.snapshot().endsWith("AP REJOIN_LINK_UNPROVEN");
        ApProvision noAck=loss("down",false,Reason.NO_WIFI);
        noAck.logRejoinRefusal();
        assert SetupLog.snapshot().endsWith("AP REJOIN_NO_ACK");
        ApProvision cleanup=loss("error",true,Reason.NO_WIFI);
        method("note",Exception.class).invoke(cleanup,new IOException("listener close failed"));
        assert !cleanup.canRejoin();cleanup.logRejoinRefusal();
        assert SetupLog.snapshot().endsWith("AP REJOIN_CLEANUP_FAILED");
        assert !SetupLog.snapshot().contains("listener close failed");
    }
}''')
            subprocess.run(['javac','--release','8','-Xlint:-options','-encoding','UTF-8','-d',folder,
                '-sourcepath',os.pathsep.join([folder,str(SRC.parents[2])]),root/'Loss.java'],check=True)
            subprocess.run(['java','-ea','-cp',folder,'local.lumatess.preview.Loss'],check=True,timeout=10)

    def test_interrupted_link_can_be_rechecked_without_leaving_setup(self):
        ui = source('ApSetupActivity')
        panel = ui.split('private void reconnect(')[1].split('private void endRejoin(')[0]
        self.assertRegex(panel,r'(?m)^\s*button\("Check again",this::checkRejoin\);')
        self.assertIn('Your Wi-Fi details won’t be sent again.',panel.split('title("Reconnect to Tittle-AP")')[1])
        self.assertIn('run.logRejoinRefusal();completed.log()',ui)
        self.assertLess(ui.index('run.logRejoinRefusal()'),ui.index('result(outcome,run)'))

    def test_hidden_name_screen_offers_read_only_recheck(self):
        ui=source('ApSetupActivity')
        panel=ui.split('private void reconnect(')[1].split('private void endRejoin(')[0]
        self.assertIn('run.ssidHidden()',panel)
        self.assertIn('button("Check again",this::checkRejoin)',panel)
        self.assertNotIn('run.finishOnly(',panel)
        self.assertNotIn('run.send(',panel)

    def test_wait_monitors_accept_and_partial_frames_without_touching_the_network(self):
        job = source('ApProvision')
        link = source('ApWifiLink')
        self.assertIn('try(Monitor monitor=link.monitor())', job.split('private boolean awaitReport(')[1][:370])
        self.assertEqual(job.count('checkWaitLink(monitor);'),3)
        self.assertTrue('catch(ApNetworkCheck.Failure lost){throw lost;}' in job)
        self.assertIn('new ApWifiLink(obs,cancelled)',link.split('public ApProvision.Monitor monitor()')[-1])
        self.assertTrue('obs.close()' in link and 'network.equals(now.network)' in link and 'radio.equals(now.radio)' in link)
        self.assertNotIn('requestNetwork(',link)

    def test_recovery_only_dispatch_is_shared_and_spent_before_write(self):
        job = source('ApProvision')
        self.assertTrue('boolean canRejoin()' in job,'missing recoverable link-loss boundary')
        gate = job.split('boolean canRejoin()')[1].split('String finishOnly(')[0]
        for evidence in ('wroteDetails','readerStopped','unexpectedAck','finishAttempted','cancelled','purpleUntil','reason'):
            self.assertIn(evidence,gate)
        recovery=job.split('String finishOnly(')[1].split('private String sendFinish(')[0]
        self.assertIn('canRejoin()',recovery)
        self.assertNotRegex(recovery,r'password|[.]send[(]|[.]getBytes[(]')
        self.assertIn('submittedSource=link.source().clone()',job)
        self.assertIn('.put(submittedSource)',job)
        self.assertIn('rejoin.claim(',recovery)
        self.assertIn('link.verify()',recovery)
        self.assertIn('rejoin.reportUntil(',recovery)
        self.assertLess(recovery.index('REPORT_ADDRESS_CHANGED'),recovery.index('rearmListener(monitor)'))
        self.assertLess(recovery.index('rearmListener(monitor)'),recovery.index('REPORT_REARMED'))
        self.assertIn('try(Reports server=',recovery)
        self.assertIn('awaitRejoinConsent(server,monitor',recovery)
        self.assertIn('sendFinish(server)',recovery)
        self.assertNotIn('sendFinish(null)',recovery)
        self.assertIn('REPORT_CYCLE_EXPIRED',job)
        self.assertIn('REJOIN_EXPIRED',recovery)
        self.assertRegex(source('ApSetupActivity'),
            r'if\(!focused && rejoinActive && job!=null\)\{\s*AP.record\(REJOIN_FOCUS_LOST\);\s*job.cancel\(\);')
        self.assertIn('reportShown!=freshReport',job)
        self.assertIn('rejoinConfirmed && foreground.getAsBoolean()',job)
        self.assertIn('peerReport!=null && !peerReport.samePeer(next)',job)
        self.assertIn('if(!alreadyReported)offered=false',job)
        self.assertIn('acceptRejoinReport(',job)
        wait=job.split('private boolean awaitRejoinConsent(')[1].split('String finishOnly(')[0]
        for token in ['monitor','server.next(', 'readFrame(', 'acceptRejoinReport(', 'rejoinConfirmed', 'finishAllowed()']:
            self.assertIn(token,wait)
        dispatch=job.split('private String sendFinish(')[1].split('private boolean uniqueCallback(')[0]
        self.assertLess(dispatch.index('write(s,FIN,null)'),dispatch.index('FINISH_WRITTEN'))
        self.assertLess(dispatch.index('FINISH_WRITTEN'),dispatch.index('ack(s,finishAckMs)'))
        self.assertEqual(job.count('write(s,FIN,null)'),1)
        self.assertEqual(job.count('write(s,packet,server)'),1)
        wire=job.split('private void write(')[1].split('private boolean ack(')[0]
        self.assertLess(wire.index('link.verify()'),wire.index('finishAttempted=true'))
        self.assertLess(wire.index('finishAttempted=true'),wire.index('getOutputStream().write'))
        self.assertIn('finishAttempted||',wire)
        self.assertIn('finishAllowed()',wire)

    def test_verified_check_only_stops_before_any_finish_worker(self):
        ui=source('ApSetupActivity')
        self.assertIn('if(run.canCheckHotspot())',ui)
        panel=ui.split('private void reconnect(')[1].split('private void rejoinQuestion(')[0]
        self.assertIn('Checking Wi-Fi alone can’t finish this setup.',panel)
        after_check=panel.split('if(!run.matchesRejoin(fresh.radio))')[1]
        gate=after_check.split('if(!run.canRejoin()){')[1].split('job=run;')[0]
        self.assertIn('REJOIN_CHECK_ONLY',gate)
        self.assertIn('run.logRejoinRefusal()',gate)
        self.assertIn('rejoinRun=null',gate)
        self.assertIn('return;',gate)
        self.assertNotIn('finishOnly(',gate)
        self.assertLess(after_check.index('REJOIN_CHECK_ONLY'),after_check.index('run.finishOnly('))

    def test_reconnect_is_read_only_until_new_focused_consent(self):
        ui=source('ApSetupActivity')
        self.assertTrue('title("Reconnect to Tittle-AP")' in ui, 'no reconnect screen')
        self.assertIn('new ApProvision(link,SystemClock::elapsedRealtime)',ui)
        self.assertIn('if(run.canCheckHotspot())',ui)
        self.assertEqual(ui.count('.send('),1)
        self.assertEqual(ui.count('.finishOnly('),1)
        panel=ui.split('private void reconnect(')[1].split('private void result(')[0]
        self.assertNotRegex(panel,r'getText|password|[.]send[(]|[.]purple[(]|form[(]|returnHome[(]')
        for text in ('button("Open Wi-Fi settings"','button("Cancel"','ApWifiLink.check(',
                     'matchesRejoin(', 'stale(gen)', 'hasWindowFocus()', 'button("Yes, finish setup"',
                     'button("Not yet"','rejoinRun!=run', 'REJOIN_EXPIRED', 'handler.removeCallbacks('):
            self.assertIn(text,panel)
        self.assertIn('button("Finish setup"',panel)
        self.assertIn('run.confirmRejoin(',panel)
        self.assertIn('focusEpoch!=focus',panel)
        self.assertIn('job!=run',panel)
        self.assertNotIn('run.confirmRejoin(',panel.split('private void rejoinQuestion(')[0])
        self.assertLess(panel.index('matchesRejoin('),panel.index('.finishOnly('))
        resume=ui.split('void onResume()')[1].split('@Override')[0]
        self.assertIn('checkRejoin()',resume)
        self.assertNotRegex(resume,r'finishOnly|[.]purple[(]|[.]send[(]')
        save=ui.split('void onSaveInstanceState(')[1].split('private void openSettings(')[0]
        self.assertNotRegex(save,r'rejoinRun|hotspot|homeHint|[.]radio|deadline')
        self.assertIn('rejoinRun.cancel()',ui)
        self.assertIn('onDestroy()',ui)
        self.assertIn('onWindowFocusChanged(',ui)

    def test_prewrite_disconnect_has_a_fresh_check_not_a_second_connection(self):
        job=source('ApProvision')
        dispatch=job.split('private String sendFinish(')[1].split('private boolean uniqueCallback(')[0]
        self.assertEqual(dispatch.count('link.connect()'),1)
        self.assertTrue('catch(IOException transport)' in dispatch,'a disappearing socket can precede the monitor')
        self.assertIn('!finishAttempted',dispatch.split('catch(IOException transport)')[1])
        self.assertIn('link.verify()',dispatch.split('catch(IOException transport)')[1])
        self.assertIn('!recovering',dispatch.split('catch(IOException transport)')[1])
        self.assertIn('run.rejoinRemainingMs()',source('ApSetupActivity'))
        self.assertIn('!stale(gen)&&focusEpoch==focus',source('ApSetupActivity'))
