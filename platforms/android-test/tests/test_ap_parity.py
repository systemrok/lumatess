"""AP policy values and source ordering only. Never start a worker, Activity or socket."""
from pathlib import Path
import subprocess
import tempfile
import unittest

SRC = Path(__file__).resolve().parents[1] / 'src/local/lumatess/preview'


def source(name):
    return (SRC / (name + '.java')).read_text(encoding='utf-8')


class Parity(unittest.TestCase):
    def policy(self, body):
        with tempfile.TemporaryDirectory() as folder:
            fixture = Path(folder) / 'Policy.java'
            fixture.write_text('package local.lumatess.preview;\nclass Policy {\n'
                               'public static void main(String[] args) throws Exception {\n'
                               + body + '\n}}\n', encoding='utf-8')
            subprocess.run(['javac', '--release', '8', '-Xlint:-options', '-encoding', 'UTF-8',
                            '-sourcepath', SRC.parents[2], '-d', folder, fixture], check=True)
            subprocess.run(['java', '-ea', '-cp', folder, 'local.lumatess.preview.Policy'], check=True)

    def test_input_limits_shared_without_normalization(self):
        job, ui = source('ApProvision'), source('ApSetupActivity')
        first=ui.split('button("Continue"',1)[1].split('stageDraft(',1)[0]
        self.assertIn('!ApProvision.validSsid(ssid)',first)
        self.assertIn('!ApProvision.validPassword(secret.getText().toString())',first)
        tap=ui.split('button("Connect"')[1].split('run.send(')[0]
        for token in ['validSsid(ssid)', 'validPassword(pass']:
            self.assertIn('!' + token, job.split('String send(')[1][:350])
            self.assertIn('!ApProvision.' + token, tap)
        self.assertNotIn('.trim()', first+tap)
        self.assertLess(tap.index('new ApProvision('), tap.index('draftPassword()'))
        self.assertLess(job.index('link.verify();',job.index('String send(')),job.index('link.listen()',job.index('String send(')))

    def test_input_policy(self):
        self.policy(r'''
            for (String name : new String[]{null,""," ","\t","\u00a0\u3000","\ufeff","Tittle-AP","\ud800"})
                assert !ApProvision.validSsid(name);
            assert ApProvision.validSsid(" λ ");
            for (int n=0;n<=65;n++) {
                String value = new String(new char[n]).replace('\0','x');
                assert ApProvision.validSsid(value) == (n>=1 && n<=32);
                assert ApProvision.validPassword(value) == (n==0 || n>=8 && n<=63);
                assert ApProvision.validSsid(value+"λ") == (n<=30);
                assert ApProvision.validPassword(value+"λ") == (n>=6 && n<=61);
            }
            assert ApProvision.validPassword("        ");
            assert !ApProvision.validPassword(null);
            for (String bad : new String[]{"\0","\n","\r","\ud800"}) {
                String value = new String(new char[8]).replace('\0','x') + bad;
                assert !ApProvision.validSsid(value) && !ApProvision.validPassword(value);
            }
        ''')

    def test_fixed_clocks_cross_rejoin_and_home_return(self):
        job, ui = source('ApProvision'), source('ApSetupActivity')
        self.assertIn('static final class Budget', job[:3000])
        self.policy(r'''
            ApProvision.Budget b = new ApProvision.Budget(100);
            assert b.operation == 300100;
            assert b.returnBy(1000)==121000 && b.returnBy(200000)==121000;
            assert new ApProvision.Budget(100).returnBy(200000)==300100;
            b.finish(1000);
            assert b.finishBy==71000;
            b.finish(3000);
            assert b.finishBy==71000;
            assert b.ackBy(1000,5000)==6000 && b.ackBy(70999,5000)==71000;
            b = new ApProvision.Budget(0);
            b.finish(299000);
            assert b.finishBy==300000 && b.ackBy(299000,5000)==300000;
        ''')

    def test_phase_clocks_wiring(self):
        job, ui = source('ApProvision'), source('ApSetupActivity')
        self.assertIn('45000,75000,30000,5000', job)
        self.assertIn('budget.finish(', job.split('void purple()')[1].split('static boolean validSsid')[0])
        self.assertIn('budget.finish(', job.split('String finishOnly(')[1].split('String sendFinish(')[0])
        self.assertIn('budget.ackBy(', job)
        self.assertIn('budget.finishBy', job.split('boolean finishAllowed()')[1].split('String finishOnly(')[0])
        self.assertIn('budget.returnBy(', ui)
        self.assertEqual(ui.count('homeDeadline='), 1)
        self.assertIn('!watchingLights', ui.split('private void returnHome()')[1][:200])
        self.assertIn('if(stopped(gen))',ui.split('private void findHome()')[1].split('new Thread(')[0])
        self.assertIn('budget.operation', job.split('boolean mayHandoff(')[1][:260])
        self.assertIn('Math.min(2500,', source('ApWifiLink'))

    def test_duplicates_require_complete_identical_attempt_peer(self):
        job = source('ApProvision')
        self.assertIn('boolean samePeer(', job.split('static final class Report {')[1][:650])
        self.policy(r'''
            byte[] data={112,8,76,0,2,17,34,51,68,85,10,0,1,2,13,10};
            ApProvision.Report first=ApProvision.Report.parse(data,data.length);
            assert first.samePeer(ApProvision.Report.parse(data.clone(),data.length));
            assert !first.samePeer(null);
            for(int at:new int[]{2,9,13}) {
                byte[] changed=data.clone();changed[at]++;
                ApProvision.Report other=ApProvision.Report.parse(changed,changed.length);
                assert other!=null && !first.samePeer(other);
            }
            for(int n=0;n<data.length;n++)assert !first.samePeer(ApProvision.Report.parse(data,n));
            for(int at:new int[]{0,1,3,15}) {
                byte[] bad=data.clone();bad[at]++;
                assert ApProvision.Report.parse(bad,bad.length)==null;
            }
            byte[] extra=java.util.Arrays.copyOf(data,data.length+1);
            assert ApProvision.Report.parse(extra,extra.length)==null;
        ''')

    def test_uncertain_callbacks_veto_before_and_after_ack(self):
        job = source('ApProvision')
        drain = job.split('private boolean uniqueCallback(')[1].split('String send(')[0]
        self.assertIn('pendingReports!=0', drain)
        self.assertLess(drain.index('pendingReports++'),drain.index('server.next('))
        self.assertIn('peerReport.samePeer(', drain)
        self.assertIn('budget.finishBy',drain)
        self.assertIn('REPORT_FLOOD',drain)
        self.assertIn('pendingReports==0', job.split('boolean mayHandoff(')[1][:360])
        wire = job.split('private void write(')[1].split('private boolean ack(')[0]
        self.assertIn('if(finishAttempted||!finishAllowed())',wire)
        finish = job.split('private String sendFinish(')[1].split('private boolean uniqueCallback(')[0]
        connected=finish.split('try(Socket s=link.connect())')[1]
        self.assertLess(connected.index('link.verify()'),connected.index('uniqueCallback('))
        self.assertLess(connected.index('uniqueCallback('),connected.index('write(s,FIN,null)'))
        self.assertIn('uniqueCallback(server)',finish.split('ack(s,finishAckMs)')[1])
        listener=source('ApReportListener')
        self.assertNotIn('ECONNABORTED)return null',listener)
        self.assertNotIn('getsockname(accepted)))return null',listener)

    def test_report_is_direct_only_and_failure_cannot_fall_through(self):
        ui = source('ApSetupActivity')
        home = ui.split('private void findHome()')[1].split('onWindowFocusChanged')[0]
        self.assertIn('if(report!=null){',home[:2100])
        direct, recovery = home.split('if(report!=null){',1)[1].split('}else',1)
        self.assertIn('SetupCompletion.identify(wifi,report.address,report.mac,report.name,',direct)
        self.assertNotRegex(direct,r'discover|catch|match\(hotspot|neighbor')
        self.assertIn('wifi.verify()',home.split('pin=wifi;candidate=fresh')[0])
        self.assertIn('!stillHome(obs,net)',home.split('pin=wifi;candidate=fresh')[0])
        self.assertEqual(recovery.count('WifiDiscovery.discoverForRecovery('),1)
        self.assertNotIn('WifiDiscovery.discover(',home)
        self.assertNotIn('OriginalIdentity.kernel(',home)
        self.assertIn('SetupCompletion.PROBE_MS',home)
        self.assertIn('Settings → Discover',home)
        adapter=source('WifiDiscovery')
        self.assertIn('expectedLocal,details,versions,null)',adapter)  # ordinary Discover
        self.assertIn('home.local.getHostAddress(),rows,null,home)',adapter)
        self.assertNotIn('ApHomeMatch.broadcast(',adapter)
        self.assertLess(adapter.index('home.prefix!=io.prefix'),adapter.index('DiscoveryScan.run('))

    def test_wide_lan_no_report_requires_a_unique_live_pair(self):
        # Synthetic callbacks on a /16: an unrelated peer first, then the
        # matching Tittle on a different /24. No Android or kernel table.
        self.policy(r'''
            java.net.InetAddress local=TittleStatus.privateIP("10.88.0.50");
            assert DiscoveryScan.broadcastAddress(local,16).getHostAddress().equals("10.88.255.255");
            class Link extends DiscoveryScan.Transport {
                long now;
                int sends, replies, closes;
                boolean conflict;
                public void close(){closes++;}
                void prepare(){} void verify(){}
                void pause(int ms){now+=ms;}
                boolean direct(java.net.InetAddress ip){return true;}
                void broadcast(byte[] request){
                    assert now>=600 && java.util.Arrays.equals(request,DiscoveryScan.request(local));
                    sends++;
                }
                DiscoveryScan.Callback next(int wait) throws java.io.IOException {
                    now+=wait;
                    if(replies==sends)return null;
                    int n=++replies;
                    int suffix=n==1?97:n==3 && conflict?140:139;
                    java.net.InetAddress peer=TittleStatus.privateIP("10.88.1."+suffix);
                    byte[] info={0x70,4,'D',0,0x60,1,2,3,4,(byte)(n==1?6:5),10,88,1,(byte)suffix,13,10};
                    return new DiscoveryScan.Callback(peer){
                        public void close(){}
                        int read(byte[] b,int offset,int ms){
                            if(offset!=0)return -1;
                            System.arraycopy(info,0,b,0,info.length);return info.length;
                        }
                    };
                }
            }
            for(boolean conflict:new boolean[]{false,true}){
                Link io=new Link();io.conflict=conflict;
                ApHomeMatch rows=new ApHomeMatch();
                java.util.List<String> found=DiscoveryScan.run(io,local,16,()->false,()->io.now,5000,rows,true);
                assert io.sends==3 && io.closes==1 && io.now==5000;
                String address=rows.match("62:01:02:03:04:05");
                if(conflict)assert address==null && rows.conflicted();
                else assert "10.88.1.139".equals(address) && found.contains(address);
            }
        ''')

    def test_busy_write_cannot_outlive_phase_or_renew_on_retry(self):
        job=source('ApProvision')
        wire=job.split('private void write(')[1].split('private boolean ack(')[0]
        self.assertIn('timer.schedule(',wire)
        self.assertIn('s.close()',wire)
        self.assertLess(wire.index('timer.schedule('),wire.index('finishAttempted=true'))
        self.assertIn('finishAcknowledged',job.split('boolean mayHandoff(')[1][:300])
        self.assertIn('long promptAt=end(reportMs)',job.split('wroteDetails=true')[1].split('firstReply.start()')[0])

    def test_active_expiry_and_lost_proof_offer_manual_discovery(self):
        ui=source('ApSetupActivity')
        self.assertIn('armExpiry(budget.operation)',ui)
        self.assertIn('armExpiry(homeDeadline)',ui)
        self.assertIn('handler.removeCallbacks(expireHome)',ui.split('void onDestroy()')[1])
        self.assertIn('Settings → Discover',ui.split('private void expiredHome()')[1].split('private void returnHome()')[0])
        self.assertIn('Settings → Discover',ui.split('previousBlock=e.reason;')[1].split('},"android-ap-handoff"')[0])
        job=source('ApProvision')
        self.assertIn('pendingReports==0', job.split('AP.record(REPORT_WAIT)')[1].split('AP.record(REPORT_TIMEOUT)')[0])
        self.assertIn('peerReport!=null && !reported',job.split('boolean canRejoin()')[1].split('boolean matchesRejoin')[0])


if __name__ == '__main__':
    unittest.main()
