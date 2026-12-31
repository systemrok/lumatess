"""In-memory log only: no Activity, native bridge, setup session or transport."""
import subprocess, tempfile, unittest
from pathlib import Path

SRC = Path(__file__).resolve().parents[1] / 'src/local/lumatess/preview'

class SetupLogTest(unittest.TestCase):
    def test_native_ring(self):
        self.assertTrue((SRC/'SetupLog.java').exists(), 'Missing native setup log')
        self.assertIn('String radio,int frequency', (SRC/'SetupLog.java').read_text(encoding='utf8'))
        with tempfile.TemporaryDirectory() as tmp:
            fixture = Path(tmp)/'LogValues.java'
            fixture.write_text(r"""package local.lumatess.preview;
import static local.lumatess.preview.SetupLog.Event.*;
class LogValues {
    public static void main(String[] args) {
        SetupLog.SMART.record(ENTRY_OPEN);
        SetupLog.AP.blocked(WIFI_BLOCKED,ApNetworkCheck.Reason.VPN);
        SetupLog.AP.observed("Home|\n\r\t\u2028\u202eHi", "ac:12:34:56:78:90");
        for(String bad:new String[]{null,"02:00:00:00:00:00","00:00:00:00:00:00","ad:12:34:56:78:90","bad"})
            SetupLog.SMART.observed("Home",bad);
        String log=SetupLog.snapshot();
        String[] rows=log.split("\n");
        assert rows.length==8 && rows[0].matches("[0-9]+ SMART ENTRY_OPEN");
        assert rows[1].endsWith(" AP WIFI_BLOCKED VPN");
        assert rows[2].endsWith(" AP WIFI_OBSERVED|Home Hi|ac:12:34:56:78:90");
        for(int i=3;i<8;i++)assert rows[i].endsWith(" SMART WIFI_OBSERVED|Home|");
        assert log.equals(SetupLog.snapshot());
        SetupLog.SMART.observed("Home|\nGuest","ac:12:34:56:78:90",6135);
        assert SetupLog.snapshot().endsWith(" SMART WIFI_OBSERVED|Home Guest|ac:12:34:56:78:90|6135");
        SetupLog.SMART.observed("Home",null,-1);
        assert SetupLog.snapshot().endsWith(" SMART WIFI_OBSERVED|Home||0");
        SetupLog.AP.observed("123456789012345678901234567890123",null);
        assert !SetupLog.snapshot().contains("1234567890");
        for(int i=0;i<300;i++)SetupLog.AP.record(ENTRY_OPEN);
        SetupLog.SMART.record(ENTRY_CANCELLED);
        rows=SetupLog.snapshot().split("\n");
        assert rows.length==129 && rows[0].equals("OMITTED");
        assert rows[1].endsWith(" AP ENTRY_OPEN") && rows[128].endsWith(" SMART ENTRY_CANCELLED");
    }
}""",encoding='utf8')
            subprocess.run(['javac','--release','8','-Xlint:-options','-encoding','UTF-8','-d',tmp,
                            SRC/'SetupLog.java',SRC/'ApNetworkCheck.java',SRC/'ApLinkProof.java',
                            SRC/'SmartEncoding.java',SRC/'TittleStatus.java',fixture],check=True)
            subprocess.run(['java','-ea','-cp',tmp,'local.lumatess.preview.LogValues'],check=True)

if __name__=='__main__': unittest.main()
