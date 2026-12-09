package local.lumatess.preview;

/** Private, request-local selection diagnostic; never used as command authority. */
final class AnalogClockTrace {
    private final long origin=System.nanoTime();
    private final byte[] prefix=new byte[8]; // Longest selection reply plus the overlength sentinel.
    private int length;
    String firmware="unknown", phase="preflight", outcome="unverified";
    private long writeUs=-1,flushUs=-1,readUs=-1,firstByteUs=-1,lastByteUs=-1,endUs=-1;
    private long us(){return (System.nanoTime()-origin)/1000L;}
    void writing(){phase="write";writeUs=us();} // An attempted write may have sent only a prefix.
    void flushing(){phase="flush";flushUs=us();}
    void reading(){phase="read";readUs=us();} // Both write and flush returned.
    void received(byte[] buffer,int n){
        length=Math.min(n,prefix.length);
        System.arraycopy(buffer,0,prefix,0,length);
        if(length>0){lastByteUs=us();if(firstByteUs<0)firstByteUs=lastByteUs;}
    }
    void endExchange(){endUs=us();}
    // Fixed retention slots; keep the two field versions independently comparable.
    String slot(){return "2.5".equals(firmware)||"2.10".equals(firmware)?firmware:"other";}
    String summary(){
        StringBuilder hex=new StringBuilder();
        for(int i=0;i<length;i++){int b=prefix[i]&255;hex.append(Character.forDigit(b>>>4,16)).append(Character.forDigit(b&15,16));}
        return "firmware="+firmware+" phase="+phase+" outcome="+outcome+" reply="+hex+
            " writeUs="+writeUs+" flushUs="+flushUs+" readUs="+readUs+" firstByteUs="+firstByteUs+
            " lastByteUs="+lastByteUs+" exchangeEndUs="+endUs+" attemptUs="+us();
    }
}
