package local.lumatess.preview;

import java.io.IOException;
import java.util.*;
import java.util.concurrent.TimeUnit;

/** In-memory transport only. Capability time is independent of socket deadlines. */
public final class IdleModeTest {
    static final String IP=CachedModesTest.IP, MAC=CachedModesTest.MAC;
    static final long TTL=TimeUnit.MINUTES.toNanos(30);
    static void check(boolean ok,String why){if(!ok)throw new AssertionError(why);}
    static class Fixture extends CachedModesTest.Link {
        long now=123; int opens,identities; String mac=MAC,token;
        final CachedModes.Intent pending=new CachedModes.Intent(17);
        String ip=IP;boolean sameSource=true,timeout,closedStatus,miss,throwAfterWrite;int uploads;
        Runnable atIdentity=()->{},afterUpload=()->{};
        boolean renewing;
        @Override int statusLimitMs(){return renewing?3500:2500;}
        public void requireRenewalLan()throws IOException{renewing=true;requireLan();if(!sameSource)throw new IOException("Source changed");}
        final CachedModes modes=new CachedModes(CachedModesTest::asset,20000,()->now);
        Fixture()throws IOException{issue(MAC);}
        void issue(String pin)throws IOException{token=modes.issue(modes.beginProbe(),IP,TittleStatus.parse(status),pin);}
        public CachedModes.Session open(long end){opens++;return this;}
        public String identity(CachedModes.Session session,TittleStatus.Reply status,long end,CachedModes.Guard current)throws IOException{
            identities++;atIdentity.run();current.check();
            if(mac==null)throw new java.net.SocketTimeoutException("private identity error");
            return mac;
        }
        public byte[] exchange(byte[] p,long end,CachedModes.Guard guard)throws IOException{
            byte[] ack=super.exchange(p,end,guard);
            if(p[0]!=0x60 && throwAfterWrite)throw new IllegalStateException("Platform closed");
            if(p[0]==0x60 && timeout)throw new ModeSocket.NoReply();
            if(p[0]==0x60 && closedStatus)throw new java.io.EOFException();
            if(p[0]==0x24){uploads++;afterUpload.run();return new byte[]{p[3],p[4],0x24,0,13,10};}
            return miss && p[0]!=0x60?TittlePackets.NEED_DATA:ack;
        }
        CachedModes.Result start(String slug,boolean cacheOnly,boolean renew)throws IOException{
            renewing=false;
            byte[] cmd=CachedModes.clockFace(slug)?CachedModes.clock(slug,44,2028,2,29,23,58,59):CachedModes.music(slug,44,53);
            return modes.start(ip,token,slug,cmd,this,cacheOnly,null,renew,pending);
        }
    }
    interface Call {void run()throws IOException;}
    static CachedModes.Failure denied(Call op,String code,boolean attempted)throws IOException{
        try{op.run();throw new AssertionError("Expected "+code);}
        catch(CachedModes.Failure e){
            check(code.equals(e.code),"expected "+code+", got "+e.code);
            check(e.writeAttempted==attempted,"incorrect write receipt: "+e.getMessage());
            check(e.getMessage().contains("Tittle not verified")==code.equals("idle_unverified"),"misleading idle message");
            if(attempted || !code.equals("idle_unverified"))check(e.idleReason==null,"idle detail leaked to another result");
            return e;
        }
    }
    static void failures(String slug)throws Exception{
        for(String fault:new String[]{"timeout","closed-status","partial","wrong-name","firmware","changed-mac","missing-mac","identity-error","missing-pin","invalid-pin","wifi","same-network-new-source","cancel-status","cancel-before-write","forget","replaced"}){
            Fixture f=new Fixture();String[] newer={null};
            if(fault.equals("missing-pin"))f.issue("");if(fault.equals("invalid-pin")){f.mac="00:00:00:00:00:00";f.issue(f.mac);}
            f.now+=TTL;
            switch(fault){
                case "timeout": f.timeout=true;break;
                case "closed-status": f.closedStatus=true;break;
                case "partial": f.status=Arrays.copyOf(f.status,8);break;
                case "wrong-name": f.status[6]='B';break;
                case "firmware": f.status[2]++;break;
                case "changed-mac": f.mac="02:00:00:00:00:04";break;
                case "missing-mac": f.mac="";break;
                case "identity-error": f.mac=null;break;
                case "wifi": f.afterStatus=()->f.onLan=false;break;
                case "same-network-new-source": f.atIdentity=()->f.sameSource=false;break;
                case "cancel-status": f.afterStatus=()->f.pending.cancel(17);break;
                case "cancel-before-write": f.beforeCommandWrite=()->f.pending.cancel(17);break;
                case "forget": f.afterStatus=()->f.modes.forget(IP);break;
                case "replaced": f.atIdentity=()->{try{newer[0]=f.modes.issue(f.modes.beginProbe(),IP,TittleStatus.parse(f.status),MAC);}catch(IOException e){throw new AssertionError(e);}};break;
            }
            CachedModes.Failure rejected=denied(()->f.start(slug,false,true),"idle_unverified",false);
            String expected=null;
            switch(fault){
                case "timeout": expected="STATUS_TIMEOUT";break;
                case "closed-status": case "partial": case "firmware": expected="STATUS_UNVERIFIED";break;
                case "wrong-name": case "changed-mac": expected="IDENTITY_MISMATCH";break;
                case "missing-pin": case "invalid-pin": expected="MISSING_PIN";break;
                case "missing-mac": case "identity-error": expected="IDENTITY_UNAVAILABLE";break;
            }
            String observed=rejected.idleReason==null?null:rejected.idleReason.name();
            check(Objects.equals(expected,observed),fault+": expected "+expected+", got "+observed);
            check(f.opens==1 && f.packets.equals(Collections.singletonList("6001000d0a")),fault+": actuation or retry");
            denied(()->f.start(slug,false,true),"selection_required",false);
            if(newer[0]!=null){f.token=newer[0];check(f.start(slug,false,false).modeAckVerified,"old failure revoked newly selected peer");}
        }
    }
    static void cancelHeldStatus()throws Exception{
        java.util.concurrent.CountDownLatch reading=new java.util.concurrent.CountDownLatch(1),closed=new java.util.concurrent.CountDownLatch(1);
        Fixture f=new Fixture(){
            public byte[] exchange(byte[] p,long end,CachedModes.Guard guard)throws IOException{
                guard.check();check(p[0]==0x60,"cancelled start actuated");reading.countDown();
                try{check(closed.await(2,TimeUnit.SECONDS),"cancelMode left the pending native read open");}
                catch(InterruptedException e){throw new IOException(e);}
                throw new IOException("Session closed");
            }
            public void close(){closed.countDown();}
        };
        f.now+=TTL;
        java.util.concurrent.FutureTask<Void> work=new java.util.concurrent.FutureTask<>(()->{
            denied(()->f.start("glow",false,true),"idle_unverified",false);return null;
        });
        Thread t=new Thread(work);t.setDaemon(true);t.start();check(reading.await(2,TimeUnit.SECONDS),"no status preflight");
        f.pending.cancel(16);check(closed.getCount()==1,"wrong request closed socket");
        f.pending.cancel(17);work.get(3,TimeUnit.SECONDS);
    }
    static void policy(String slug)throws Exception{
        Fixture f=new Fixture();f.now+=TTL;
        denied(()->f.start(slug,true,true),"invalid_request",false);
        denied(()->f.start(slug,true,false),"mode_expired",false);
        denied(()->f.start(slug,false,false),"mode_expired",false);
        String good=f.token;f.token="stale";denied(()->f.start(slug,false,true),"selection_required",false);
        f.token=good;f.ip="10.87.0.3";denied(()->f.start(slug,false,true),"selection_required",false);f.ip=IP;
        check(f.opens==0 && f.packets.isEmpty(),"forbidden preflight");
        f.pending.cancel(99);check(f.start(slug,false,true).modeAckVerified,"wrong request cancelled");
        denied(()->f.modes.requireSelection(IP,good),"selection_changed",false); // Weather keeps original lease
        f.now+=TTL-1;check(f.start(slug,true,false).modeAckVerified && f.identities==1,"unexpired reapply unexpectedly renewed");
        f.now++;denied(()->f.start(slug,false,false),"mode_expired",false);
        f.modes.forget(IP);denied(()->f.start(slug,false,true),"selection_required",false);
    }
    static void outcomes(String slug)throws Exception{
        Fixture lost=new Fixture();lost.now+=TTL;lost.lost=true;
        denied(()->lost.start(slug,false,true),"mode_ack_unverified",true);check(lost.packets.size()==2,"retried ambiguous selection");
        Fixture systemFailure=new Fixture();systemFailure.now+=TTL;systemFailure.throwAfterWrite=true;
        denied(()->systemFailure.start(slug,false,true),"mode_ack_unverified",true);
        check("unknown".equals(systemFailure.pending.outcome()),"platform error misreported non-actuation");
        Fixture cancelled=new Fixture();cancelled.now+=TTL;cancelled.afterCommand=()->cancelled.pending.cancel(17);
        denied(()->cancelled.start(slug,false,true),"mode_cancelled",true);check(cancelled.packets.size()==2,"retried cancelled selection");
        Fixture transfer=new Fixture();transfer.now+=TTL;transfer.miss=true;transfer.afterUpload=()->transfer.now+=TTL;
        denied(()->transfer.start(slug,false,true),"selection_changed",true);
        check(transfer.opens==1 && transfer.uploads==1 && transfer.packets.size()==3,"expired during upload: additional write");
        Fixture filled=new Fixture();filled.now+=TTL;filled.miss=true;
        CachedModes.Result result=filled.start(slug,false,true);
        check(result.uploadAckVerified && result.uploadPackets==filled.uploads && filled.opens==1 && filled.packets.size()==2+filled.uploads,"repeat selection or upload");
    }
    static void physicalRename()throws Exception{
        Fixture f=new Fixture();f.status=CachedModesTest.status(2,10);
        long attempt=f.modes.beginProbe();
        f.token=f.modes.issue(attempt,IP,TittleStatus.parse(f.status),MAC);
        check(!f.modes.matchesRename(attempt,IP,"02:00:00:00:00:ff"),"conflicting identity pin accepted");
        check(f.modes.matchesRename(attempt,IP,MAC),"matching identity pin refused");
        f.now+=TTL-1;f.status[6]='R';f.modes.renamed(attempt,IP,"R");
        f.modes.renamed(attempt-1,IP,"stale");f.now++;
        check(f.start("digital",false,true).modeAckVerified && f.identities==1,"renamed pin or lease expiry lost");
        f.issue("");check(!f.modes.matchesRename(attempt,IP,MAC),"stale attempt accepted");
    }
    public static void main(String[] args)throws Exception{
        for(String slug:new String[]{"digital","glow"}){
            failures(slug);policy(slug);outcomes(slug);
            Fixture fresh=new Fixture();
            check(fresh.start(slug,false,true).modeAckVerified && fresh.identities==0,"renewed an unexpired tap");
            Fixture f=new Fixture();f.now+=TTL;
            check(f.start(slug,false,true).modeAckVerified,"no ACK");
            check(f.opens==1 && f.identities==1 && f.packets.size()==2 && f.packets.get(0).equals("6001000d0a"),"not one status + one command on one socket");
        }
        // New Music collection remains firmware-gated even after an explicit idle tap.
        Fixture terrain=new Fixture();terrain.now+=TTL;
        denied(()->terrain.start("sound-terrain",false,true),"unsupported_firmware",false);
        check(terrain.opens==0 && terrain.identities==0,"unsupported Sound Terrain probed or actuated");
        terrain.status=CachedModesTest.status(2,10);terrain.issue(MAC);terrain.now+=TTL;
        check(terrain.start("sound-terrain",false,true).modeAckVerified && terrain.identities==1 &&
            terrain.packets.equals(Arrays.asList("6001000d0a","4100006d352c352200000000000d0a")),"idle Sound Terrain packet or count");
        physicalRename();
        cancelHeldStatus();
        for(Object bad:new Object[]{"true",false,0,new Object()}){
            try{CachedModes.renewOption(bad,false);throw new AssertionError("invalid opt-in");}catch(CachedModes.Failure expected){}
        }
        check(!CachedModes.renewOption(null,false) && CachedModes.renewOption(true,false),"omitted/true opt-in");
        CachedModes.Intent pending=new CachedModes.Intent(17);
        pending.cancel(16);pending.check();pending.cancel(17);
        try{pending.check();throw new AssertionError("matching cancel ignored");}catch(CachedModes.Failure expected){}
        System.out.println("PASS: explicit Clock and Music idle verification");
    }
}
