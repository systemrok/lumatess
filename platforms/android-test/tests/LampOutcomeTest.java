package local.lumatess.preview;

import java.io.*;
import java.net.Socket;
import java.util.*;
import java.util.concurrent.TimeUnit;

/** An entirely in-memory TCP stream with failures on either side of the light write. */
public final class LampOutcomeTest {
    static void scenario(String fault,String expected,int expectedWrites)throws Exception {
        List<String> phases=new ArrayList<>();phases.add("not-sent");int[] writes={0};
        boolean[] checked={false};
        Socket socket=new Socket(){
            private final InputStream input=new ByteArrayInputStream(new byte[0]){
                @Override public int available(){return checked[0] && fault.equals("late-input")?4:0;}
            };
            public InputStream getInputStream(){return input;}
            public OutputStream getOutputStream(){return new OutputStream(){public void write(int b){}
                public void write(byte[] b)throws IOException{writes[0]++;if(fault.equals("write"))throw new IOException();}
            };}
            public void setSoTimeout(int ms){}
        };
        try(ModeSocket session=new ModeSocket(socket,phases::add)){
            try { session.exchange(fault.equals("status")?TittlePackets.status():TittlePackets.light(0,0,0,0),
                    System.nanoTime()+TimeUnit.SECONDS.toNanos(2),()->{checked[0]=true;if(fault.equals("guard"))throw new IOException();});
                throw new AssertionError("accepted missing reply");
            }catch(IOException expectedFailure){ }
        }
        TittleStatusTest.check(writes[0]==expectedWrites && phases.get(phases.size()-1).equals(expected),fault+": "+phases);
    }
    public static void main(String[] args)throws Exception {
        scenario("late-input","not-sent",0);scenario("status","not-sent",1);scenario("guard","not-sent",0);scenario("write","unknown",1);scenario("eof","sent-unverified",1);
        System.out.println("PASS: status is not a light write; refusal, ambiguous write and completed write/EOF remain distinct");
    }
}
