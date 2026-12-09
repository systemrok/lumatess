package local.lumatess.preview;

/** The normal-control peer has valid status, but Android cannot read its MAC. */
public final class ControlTargetTest {
    static final byte[] STATUS=TittleStatusTest.LONG;
    // Zero actuator packets for a stale selection, invalid status or a confirmed conflict;
    // at most one for a malformed/absent ACK. Both accepted ACK shapes follow status on this session.
    static void exercise(int scenario)throws Exception {
        final int[] writes={0},reads={0};
        CachedModes selections=new CachedModes((unused,max)->{throw new AssertionError("no asset access");});
        long generation=selections.beginProbe();selections.issue(generation,"10.88.0.97",TittleStatus.parse(STATUS));
        CachedModes.Guard current=()->{if(!selections.currentAttempt(generation))throw new java.io.IOException("selection changed");};
        CachedModes.Session session=new CachedModes.Session(){
            public void close(){}
            public byte[] exchange(byte[] packet,long end,CachedModes.Guard guard)throws java.io.IOException {
                guard.check();
                if(java.util.Arrays.equals(packet,TittlePackets.status())){
                    reads[0]++;if(scenario==2)selections.forget("10.88.0.97");
                    return scenario==3?new byte[0]:STATUS;
                }
                if(packet[0]!=0x10)throw new AssertionError("unexpected command");writes[0]++;
                if(scenario==4)return new byte[]{0,0,0x20,0,13,10};
                if(scenario==5)throw new java.io.EOFException();
                return scenario==1?new byte[]{0,0,0x10,0,13,10}:new byte[]{0,0,13,10};
            }
        };
        try {
            ControlTarget.light(session,TittlePackets.light(1,2,3,100),current,
                fresh->ControlTarget.verify(TittleStatus.parse(STATUS),fresh,"",A,scenario==6?B:""));
            if(scenario>1)throw new AssertionError("unexpected success "+scenario);
        }catch(java.io.IOException refused){
            if(scenario<2)throw refused;
            if(scenario==5)TittleStatusTest.check(refused.getMessage()!=null && refused.getMessage().contains("No retry"),"ambiguous ACK does not claim nothing was sent");
        }
        TittleStatusTest.check(reads[0]==1 && writes[0]==((scenario==2 || scenario==3 || scenario==6)?0:1),"writes "+scenario);
    }
    static void loopback()throws Exception {
        byte[] command=TittlePackets.light(0,0,0,0);
        try(java.net.ServerSocket server=new java.net.ServerSocket(0,1,java.net.InetAddress.getLoopbackAddress())){
            server.setSoTimeout(2000);
            java.util.concurrent.FutureTask<Void> peer=new java.util.concurrent.FutureTask<>(()->{
                try(java.net.Socket socket=server.accept()){
                    socket.setSoTimeout(2000);java.io.DataInputStream in=new java.io.DataInputStream(socket.getInputStream());
                    byte[] got=new byte[5];in.readFully(got);TittleStatusTest.check(java.util.Arrays.equals(got,TittlePackets.status()),"fresh status first");
                    socket.getOutputStream().write(STATUS);got=new byte[command.length];in.readFully(got);
                    TittleStatusTest.check(java.util.Arrays.equals(got,command),"one exact off command");
                    socket.getOutputStream().write(new byte[]{0,0,13,10});TittleStatusTest.check(in.read()==-1,"no retry");
                }return null;
            });
            Thread thread=new Thread(peer);thread.setDaemon(true);thread.start();
            try(ModeSocket session=new ModeSocket(new java.net.Socket(server.getInetAddress(),server.getLocalPort()))){
                ControlTarget.light(session,command,()->{},fresh->ControlTarget.verify(TittleStatus.parse(STATUS),fresh,"",A,""));
            }
            peer.get(3,java.util.concurrent.TimeUnit.SECONDS);
        }
    }
    static final String A="02:00:00:00:00:91", B="02:00:00:00:00:92";
    public static void main(String[] args)throws Exception {
        TittleStatus.Reply status=TittleStatus.parse(STATUS);
        ControlTarget.verify(status,status,"",A,"");
        ControlTarget.verify(status,status,A,A,"");
        ControlTarget.verify(status,status,A,B,""); // Inconsistent history is not a fresh observation.
        TittleStatusTest.refused(()->ControlTarget.verify(status,status,"",A,B));
        TittleStatusTest.refused(()->ControlTarget.verify(status,status,A,"",B));
        byte[] changed=STATUS.clone();changed[2]++;
        try{ControlTarget.verify(status,TittleStatus.parse(changed),"","","");throw new AssertionError("changed status accepted");}
        catch(java.io.IOException refusal){TittleStatusTest.check(refusal.getMessage().contains("status changed"),"status change is not a MAC mismatch");}
        for(int scenario=0;scenario<7;scenario++)exercise(scenario);
        loopback();
        System.out.println("PASS: fresh status + exact/short light ACK, missing MAC, conflict, stale selection, malformed ACK and no retry; one loopback connection");
    }
}
