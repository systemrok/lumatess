"""Offline clock policy and static Android wiring. No Activity, Wi-Fi or setup run."""
from pathlib import Path
import subprocess, tempfile, unittest

SRC = Path(__file__).resolve().parents[1]/'src/local/lumatess/preview'

def source(name):
    return (SRC/(name+'.java')).read_text(encoding='utf8')

class SelectionTests(unittest.TestCase):
    def test_pacing_and_one_retry_share_a_nonrenewable_clock(self):
        self.assertTrue((SRC/'SelectionWindow.java').is_file(), 'missing paced selection budget')
        with tempfile.TemporaryDirectory() as d:
            case=Path(d)/'SelectionClock.java'
            case.write_text(r'''package local.lumatess.preview;
import java.io.*;
import java.net.SocketTimeoutException;
class SelectionClock {
    static final long MS=1000000L;
    static long now;
    static SelectionWindow window(int remaining){
        now=100*MS;
        return new SelectionWindow(now+remaining*MS,()->now,n->now+=n);
    }
    public static void main(String[] args)throws Exception {
        // The first action may not monopolize the 10s budget as in RC10.
        SelectionWindow w=window(10000);
        long end=w.begin(()->false);
        assert now==600*MS && end==4600*MS;
        now=end;assert w.retryAfterSilence(()->false);
        assert now==5100*MS && w.end()==10100*MS;
        assert !w.retryAfterSilence(()->false);
        try{w.begin(()->false);throw new AssertionError();}catch(IllegalStateException expected){}
        w=window(7500);assert w.begin(()->false)==7600*MS;
        assert !w.retryAfterSilence(()->false);
        w=window(10000);w.begin(()->false);now=9000*MS;
        assert !w.retryAfterSilence(()->false);
        w=window(500);try{w.begin(()->false);throw new AssertionError();}catch(SocketTimeoutException expected){}
        w=window(10000);try{w.begin(()->now>=200*MS);throw new AssertionError();}catch(IOException expected){}
        assert now<600*MS;
        w=window(10000);now=w.begin(()->false);
        try{w.retryAfterSilence(()->now>=4750*MS);throw new AssertionError();}catch(IOException expected){}
        assert !w.retryAfterSilence(()->false);
        w=window(10000);now+=9600*MS;
        try{w.begin(()->false);throw new AssertionError();}catch(SocketTimeoutException expected){}
        System.out.println("PASS: first/retry pacing, no third attempt, shortened lifetime, queue delay, cancellation");
    }
}''', encoding='utf8')
            subprocess.run(['javac','--release','8','-Xlint:-options','-encoding','UTF-8','-d',d,
                            SRC/'SelectionWindow.java',case],check=True)
            subprocess.run(['java','-ea','-cp',d,'local.lumatess.preview.SelectionClock'],check=True)

    def test_retry_is_inside_the_single_read_claim_only(self):
        local=source('LocalStudio')
        probe=local.split('if(op.equals("probe")){',1)[1].split('CurrentMode.Snapshot snapshot=',1)[0]
        self.assertIn('setup==null?null:new SelectionWindow(setupEnd)',probe)
        steps=['window.begin(', 'probeGuard.check()', 'for(;;)', 'try(Socket socket=new Socket(',
               'setup.track(socket)', 'connectBound(socket,cm,active,ip,statusEnd)',
               'session.exchange(TittlePackets.status(),statusEnd,readGuard)',
               'inventoryMac=neighbor(cm,active,ip)', 'setup.probe(', 'break;',
               'catch(ModeSocket.NoReply silence)', 'window==null', 'probeGuard.check()',
               'window.retryAfterSilence(', 'probeGuard.check()', 'statusEnd=window.end()']
        offset=0
        for step in steps:
            offset=probe.index(step,offset)+len(step)
        self.assertEqual(local.count('window.retryAfterSilence('),1)
        self.assertEqual(local.count('setup.authorize('),1)
        retry=probe.split('catch(ModeSocket.NoReply silence)')[1]
        self.assertIn('silence.getSuppressed().length!=0',retry)
        retry='\n'.join(line.split('//')[0] for line in retry.splitlines())
        self.assertNotRegex(retry,r'(?i)lamp|\.light\(|deadline\(|\.authorize\(|\.publish\(')
        self.assertNotIn('SelectionWindow',source('ApProvision')+source('SmartProvision'))
        before=source('SetupCompletion').split('String probe(')[1].split('fresh=identity(')[0]
        for check in ('device.name.equals(status.name)','device.firmware.equals(status.firmware)',
                      'device.mac.equalsIgnoreCase(neighbor)','SELECT_IDENTITY_MISMATCH'):
            self.assertIn(check,before)

    def test_no_partial_reply_or_pre_read_timeout_is_retryable(self):
        socket=source('ModeSocket')
        self.assertIn('timeout.bytesTransferred',socket)
        read=socket.split('int count;',1)[1].split('// Only the exact',1)[0]
        self.assertLess(read.index('remaining(end)'),read.index('reading=true;count=in.read'))
        self.assertIn('n==0 && reading && timeout.bytesTransferred==0',read)
        self.assertIn('!silence.emptyRead',source('LocalStudio'))
        self.assertLess(read.index('timeout.bytesTransferred'),read.index('if(n==0)throw new NoReply()'))
        self.assertIn('throw timeout;',read)

    def test_neighbor_and_route_delays_do_not_get_blame_shifted_to_device_info(self):
        probe=source('LocalStudio').split('SelectionWindow window=')[1].split('catch(ModeSocket.NoReply')[0]
        after=probe.split('inventoryMac=neighbor(cm,active,ip);')[1].split('setup.probe(')[0]
        self.assertIn('TittleStatus.remaining(statusEnd);',after)
        gate=source('SetupCompletion')
        route=gate.split('CachedModes.Guard routeGuard')[1].split('};')[0]
        self.assertLess(route.index('route.check()'),route.index('TittleStatus.remaining('))
        self.assertLess(route.index('TittleStatus.remaining('),route.index('timeoutPhase=previous'))

    def test_read_slice_does_not_shorten_final_checks_or_expire_retry_guard(self):
        probe=source('LocalStudio').split('CachedModes.Guard checkProbeRoute=')[1].split('out.put("setupVerified"')[0]
        self.assertIn('final CachedModes.Guard probeGuard=',probe)
        self.assertIn('setup.routeGuard(checkProbeRoute,setupEnd)',probe)
        self.assertIn('setup.routeGuard(checkProbeRoute,statusEnd)',probe)
        self.assertIn('setup.probe(session,ip,status,inventoryMac,statusEnd,readGuard)',probe)
        self.assertIn('probeGuard.check()',probe.split('catch(ModeSocket.NoReply silence)')[1])

    def test_real_reader_classifies_only_empty_timeout_as_silence(self):
        # In-memory streams only. The Socket never connects or binds to any network.
        import os
        sdk=Path(os.environ.get('ANDROID_HOME') or os.environ.get('ANDROID_SDK_ROOT') or
                 Path.home()/'AppData/Local/Android/Sdk')/'platforms/android-35/android.jar'
        with tempfile.TemporaryDirectory() as d:
            case=Path(d)/'ReadBoundary.java'
            case.write_text(r'''package local.lumatess.preview;
import java.io.*;
import java.net.*;
class ReadBoundary {
    static class Memory extends Socket {
        final String mode;
        Memory(String mode){this.mode=mode;}
        public InetAddress getInetAddress(){return InetAddress.getLoopbackAddress();}
        public int getPort(){return 9999;}
        public OutputStream getOutputStream(){return new ByteArrayOutputStream();}
        public void setSoTimeout(int ms) throws SocketException {
            if(mode.equals("option"))throw new SocketException();
        }
        public InputStream getInputStream(){return new InputStream(){
            int reads;
            public int read(){throw new AssertionError();}
            public int read(byte[] b,int pos,int n)throws IOException {
                if(mode.equals("partial") && reads++==0){b[pos]=1;return 1;}
                if(mode.equals("eof"))return -1;
                SocketTimeoutException t=new SocketTimeoutException();
                if(mode.equals("interrupted"))t.bytesTransferred=1;
                throw t;
            }
        };}
    }
    public static void main(String[] args)throws Exception {
        for(boolean info:new boolean[]{false,true})for(String mode:new String[]{"silent","partial","interrupted","eof","option","guard"}){
            try(Memory memory=new Memory(mode)){
                ModeSocket s=new ModeSocket(memory);
                long end=System.nanoTime()+2000000000L;
                CachedModes.Guard g=()->{if(mode.equals("guard"))throw new SocketTimeoutException();};
                try{
                    if(info)s.deviceInfo((Inet4Address)InetAddress.getByAddress(new byte[]{127,0,0,1}),18,end,g);
                    else s.exchange(TittlePackets.status(),end,g);
                    throw new AssertionError();
                }catch(IOException e){
                    boolean retry=e instanceof ModeSocket.NoReply && ((ModeSocket.NoReply)e).emptyRead;
                    assert retry==mode.equals("silent"):mode;
                    if(mode.equals("partial"))assert e instanceof SocketTimeoutException && !(e instanceof ModeSocket.NoReply);
                    if(mode.equals("eof"))assert e instanceof EOFException;
                }
            }
        }
        System.out.println("PASS: memory-only status and device info; empty vs partial, transferred, EOF, option and guard");
    }
}''',encoding='utf8')
            subprocess.run(['javac','--release','8','-Xlint:-options','-encoding','UTF-8','-cp',str(sdk),
                            '-sourcepath',str(SRC.parents[2]),'-d',d,case],check=True)
            subprocess.run(['java','-ea','-Djava.net.preferIPv4Stack=true','-cp',d,
                            'local.lumatess.preview.ReadBoundary'],check=True)