"""Only the immutable report parser and equality policy; no worker or transport."""
from pathlib import Path
import subprocess, tempfile, unittest

SRC=Path(__file__).resolve().parents[1]/'src/local/lumatess/preview'
class ReportPolicy(unittest.TestCase):
    def test_exact_attempt_peer(self):
        with tempfile.TemporaryDirectory() as tmp:
            test=Path(tmp)/'ReportValues.java'
            test.write_text("""package local.lumatess.preview;
import java.util.*;
class ReportValues {
    public static void main(String[] args){
        byte[] data={112,8,76,0,2,17,34,51,68,85,10,0,1,2,13,10};
        String ip="10.0.1.2",mac="02:11:22:33:44:55";
        ApProvision.Report peer=ApProvision.Report.parse(data,data.length);
        assert peer!=null && peer.name.equals("L") && peer.mac.equals(mac) && peer.address.equals(ip);
        assert ApProvision.Report.parse(data,data.length-1)==null;
        data[4]=1;
        assert ApProvision.Report.parse(data,data.length)==null;
        Map<String,String[]> repeated=peer.observations();
        repeated.put(ip,new String[]{"M",mac});repeated.put(ip,new String[]{"L",mac});
        assert !peer.unique(repeated);
        // Discovery drops both sides of a collision before publishing the later
        // MAC. The dropped MAC might be this peer at a second address.
        Map<String,String[]> collision=peer.observations();
        collision.put(ip,new String[]{"L",mac});
        collision.put("10.0.1.3",new String[]{"Other","02:11:22:33:44:56"});
        collision.remove("10.0.1.3");
        assert !peer.unique(collision) : "discarded conflict was treated as unique";
        byte[] oversized=new byte[36];
        Arrays.fill(oversized,(byte)76);System.arraycopy(data,0,oversized,0,2);
        System.arraycopy(data,3,oversized,23,13);oversized[24]=2;
        assert ApProvision.Report.parse(oversized,oversized.length)==null : "name exceeds device status capacity";
        Map<String,String[]> hits=new HashMap<>();
        assert !peer.unique(hits);
        hits.put(ip,new String[]{"L","02:11:22:33:44:56"});assert !peer.unique(hits);
        hits.put(ip,new String[]{"M",mac});assert !peer.unique(hits);
        hits.put(ip,new String[]{"L",mac});assert peer.unique(hits);
        hits.put("10.0.1.3",new String[]{"M",mac});assert !peer.unique(hits);
    }
}""",encoding='utf8')
            subprocess.run(['javac','--release','8','-Xlint:-options','-encoding','UTF-8','-d',tmp,
                            SRC/'SetupLog.java',SRC/'SmartEncoding.java',SRC/'ApProvision.java',SRC/'ApNetworkCheck.java',SRC/'ApLinkProof.java',SRC/'TittleStatus.java',test],check=True)
            subprocess.run(['java','-ea','-cp',tmp,'local.lumatess.preview.ReportValues'],check=True)

if __name__=='__main__':unittest.main()
