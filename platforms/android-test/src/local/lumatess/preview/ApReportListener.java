package local.lumatess.preview;

import android.net.Network;
import android.system.*;
import static android.system.OsConstants.*;
import java.io.*;
import java.net.*;

/** Bind the listening descriptor to the same Android Network as both outbound connections. */
final class ApReportListener implements ApProvision.Reports {
    final FileDescriptor fd;
    final InetAddress local,target;
    ApReportListener(Network net,InetAddress local,InetAddress target)throws IOException {
        this.local=local;this.target=target;FileDescriptor opened=null;
        try{opened=Os.socket(AF_INET,SOCK_STREAM|O_NONBLOCK,0);net.bindSocket(opened);Os.bind(opened,local,9999);Os.listen(opened,4);fd=opened;opened=null;}
        catch(ErrnoException e){throw new IOException("Cannot open AP report listener.");}finally{closeFd(opened);}
    }
    private static void closeFd(FileDescriptor fd)throws IOException {if(fd!=null)try{Os.close(fd);}catch(ErrnoException e){throw new IOException("AP socket close failed.");}}
    private static boolean ready(FileDescriptor fd,int ms)throws ErrnoException {StructPollfd p=new StructPollfd();p.fd=fd;p.events=(short)POLLIN;return Os.poll(new StructPollfd[]{p},ms)>0;}
    public ApProvision.Reader next(int ms)throws IOException {
        FileDescriptor accepted=null;
        try{if(!ready(fd,ms))return null;InetSocketAddress peer=new InetSocketAddress(0);accepted=Os.accept(fd,peer);
            if(!target.equals(peer.getAddress())||!new InetSocketAddress(local,9999).equals(Os.getsockname(accepted)))return null;
            final FileDescriptor s=accepted;accepted=null;
            return new ApProvision.Reader(){public int read(byte[] b,int at,int timeout)throws IOException {
                try{if(!ready(s,timeout))return 0;int n=Os.recvfrom(s,b,at,b.length-at,0x40,null);return n==0?-1:n;}
                catch(ErrnoException e){return e.errno==EAGAIN||e.errno==EINTR?0:-1;}
            }public void close()throws IOException{closeFd(s);}};
        }catch(ErrnoException e){if(e.errno==EAGAIN||e.errno==EINTR||e.errno==ECONNABORTED)return null;throw new IOException("AP callback unavailable.");}finally{closeFd(accepted);}
    }
    public void close()throws IOException {closeFd(fd);}
}
