package local.lumatess.preview;

import android.net.Network;
import android.system.*;
import static android.system.OsConstants.*;
import static local.lumatess.preview.SetupLog.AP;
import static local.lumatess.preview.SetupLog.Event.*;
import java.io.*;
import java.net.*;

/** Bind the listening descriptor to the same Android Network as both outbound connections. */
final class ApReportListener implements ApProvision.Reports {
    final FileDescriptor fd;
    final InetAddress local,target;
    ApReportListener(Network net,InetAddress local,InetAddress target)throws IOException {
        this.local=local;this.target=target;FileDescriptor opened=null;
        SetupLog.Event stage=REPORT_OPEN_SOCKET;
        try{
            opened=Os.socket(AF_INET,SOCK_STREAM|O_NONBLOCK,0);
            stage=REPORT_OPEN_NETWORK;net.bindSocket(opened);
            // Both the original socket and the rearmed one must opt in before bind.
            // This allows reuse after an accepted connection closes, not port sharing.
            stage=REPORT_OPEN_OPTION;Os.setsockoptInt(opened,SOL_SOCKET,SO_REUSEADDR,1);
            stage=REPORT_OPEN_BIND;Os.bind(opened,local,9999);
            stage=REPORT_OPEN_LISTEN;Os.listen(opened,4);
            fd=opened;opened=null;
        }catch(ErrnoException e){
            throw openFailure(stage,e.errno);
        }catch(IOException e){
            Throwable cause=e.getCause();
            throw openFailure(stage,cause instanceof ErrnoException?((ErrnoException)cause).errno:0);
        }catch(RuntimeException e){
            AP.listenerError(stage,0);throw e;
        }finally{closeFd(opened);}
    }
    private static IOException openFailure(SetupLog.Event stage,int errno){
        AP.listenerError(stage,errno);
        if(stage==REPORT_OPEN_BIND && (errno==EADDRINUSE || errno==EADDRNOTAVAIL))
            return new ApProvision.TemporaryBindFailure();
        return new IOException("Cannot open AP report listener.");
    }
    private static void closeFd(FileDescriptor fd)throws IOException {if(fd!=null)try{Os.close(fd);}catch(ErrnoException e){throw new IOException("AP socket close failed.");}}
    private static boolean ready(FileDescriptor fd,int ms)throws ErrnoException {StructPollfd p=new StructPollfd();p.fd=fd;p.events=(short)POLLIN;return Os.poll(new StructPollfd[]{p},ms)>0;}
    private static boolean networkGone(int errno){
        return errno==ENETDOWN || errno==ENODEV || errno==ENETUNREACH;
    }
    private int pollListener(int ms)throws IOException {
        StructPollfd poll=new StructPollfd();poll.fd=fd;poll.events=(short)POLLIN;
        try{if(Os.poll(new StructPollfd[]{poll},ms)==0)return 0;}
        catch(ErrnoException e){
            AP.record(REPORT_POLL_FAILED);
            if(networkGone(e.errno))throw new ApProvision.ListenerLost();
            throw new ApProvision.ListenerUncertain();
        }
        int flags=poll.revents;
        if(flags==0 || (flags & ~(POLLIN|POLLHUP|POLLERR))!=0){
            AP.record(REPORT_POLL_FAILED);
            throw new ApProvision.ListenerUncertain();
        }
        if((flags & POLLIN)==0)throw new ApProvision.ListenerLost();
        if(flags!=POLLIN)AP.record(REPORT_POLL_MIXED);
        return flags;
    }
    // This socket was successfully put into listen mode and is nonblocking.
    // Resolve readable + hangup/error with one accept, never by assuming silence.
    private FileDescriptor acceptPeer(InetSocketAddress peer)throws IOException {
        try{return Os.accept(fd,peer);}
        catch(ErrnoException e){
            if(e.errno==EAGAIN || e.errno==EINVAL || networkGone(e.errno)){
                AP.record(e.errno==EAGAIN?REPORT_ACCEPT_EMPTY:REPORT_ACCEPT_STOPPED);
                throw new ApProvision.ListenerLost();
            }
            AP.record(e.errno==ECONNABORTED?REPORT_ACCEPT_ABORTED:REPORT_ACCEPT_FAILED);
            throw new ApProvision.ListenerUncertain();
        }
    }
    public ApProvision.Reader next(int ms)throws IOException {
        int flags=pollListener(ms);
        if(flags==0)return null;
        InetSocketAddress peer=new InetSocketAddress(0);
        FileDescriptor accepted=acceptPeer(peer);
        // Never propagate a pre-accept classification after receiving a descriptor.
        try{
            if(flags!=POLLIN || !target.equals(peer.getAddress()) ||
                    !new InetSocketAddress(local,9999).equals(Os.getsockname(accepted))){
                AP.record(REPORT_ENDPOINT_REJECTED);
                throw new IOException("Unverified AP callback.");
            }
            final FileDescriptor s=accepted;accepted=null;
            return new ApProvision.Reader(){public int read(byte[] b,int at,int timeout)throws IOException {
                try{if(!ready(s,timeout))return 0;int n=Os.recvfrom(s,b,at,b.length-at,0x40,null);return n==0?-1:n;}
                catch(ErrnoException e){if(e.errno==EAGAIN)return 0;throw new IOException("AP callback read failed.");}
            }public void close()throws IOException{closeFd(s);}};
        }catch(ErrnoException e){
            AP.record(REPORT_ENDPOINT_REJECTED);
            throw new IOException("AP callback unavailable.");
        }finally{closeFd(accepted);}
    }
    public void close()throws IOException {closeFd(fd);}
}
