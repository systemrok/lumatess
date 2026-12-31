"""Pure data parity with the desktop encoder. No UI, device, network or credentials."""
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SRC = ROOT / 'platforms/android-test/src/local/lumatess/preview'

class SmartEncoding(unittest.TestCase):
    def test_reference_digest(self):
        self.assertTrue((SRC / 'SmartEncoding.java').is_file(), 'Missing native Smart encoder')
        desktop = r"""
        import {createHash} from 'node:crypto';
        import {encodeEsptouch} from './app/src/studio-esptouch.js';
        const hash = createHash('sha256');
        for(const [ssid,password] of [['a',''],['λ🌊','x'.repeat(8)],['z'.repeat(32),'y'.repeat(63)],['λ'.repeat(16),'π'.repeat(4)]]){
          const {marker,data,guide}=encodeEsptouch({ssid,password,bssid:'02:00:00:00:00:ac',localIp:'192.0.2.42'});
          for(const n of [marker,...guide,...data])hash.update(Buffer.from([n>>8,n&255]));
        }
        console.log(hash.digest('hex'));
        """
        want = subprocess.check_output(['node','--input-type=module','-e',desktop],cwd=ROOT,text=True).strip()
        with tempfile.TemporaryDirectory() as tmp:
            driver = Path(tmp)/'EncodingDigest.java'
            driver.write_text(r"""package local.lumatess.preview;
import java.security.MessageDigest;
import java.util.*;
class EncodingDigest {
    static String repeat(String s,int n){return String.join("",Collections.nCopies(n,s));}
    public static void main(String[] args)throws Exception{
        MessageDigest hash=MessageDigest.getInstance("SHA-256");
        String radio="02:00:00:00:00:ac";
        for(String[] row:new String[][]{{"a",""},{"λ🌊",repeat("x",8)},{repeat("z",32),repeat("y",63)},{repeat("λ",16),repeat("π",4)}}){
            SmartEncoding e=new SmartEncoding(row[0],radio,row[1],new byte[]{(byte)192,0,2,42});
            for(int[] group:new int[][]{{e.marker},SmartEncoding.GUIDE,e.data})
                for(int n:group){hash.update((byte)(n>>8));hash.update((byte)n);}
            e.close();for(int n:e.data)if(n!=0)throw new AssertionError();
        }
        for(String bad:new String[]{"",repeat("λ",17),"\ud800","a\0","Tittle-AP","a\rb"})
            if(SmartEncoding.valid(bad,radio,""))throw new AssertionError();
        for(String bad:new String[]{"02:00:00:00:00:00","00:00:00:00:00:00","ff:ff:ff:ff:ff:ff","01:00:00:00:00:01","invalid"})
            if(SmartEncoding.valid("a",bad,""))throw new AssertionError();
        for(String bad:new String[]{"tiny",repeat("x",64),"\ud800","a\n12345678"})
            if(SmartEncoding.valid("a",radio,bad))throw new AssertionError();
        for(byte b:hash.digest())System.out.printf("%02x",b&255);
    }
}""",encoding='utf-8')
            subprocess.run(['javac','--release','8','-Xlint:-options','-encoding','UTF-8','-d',tmp,
                            SRC/'SmartEncoding.java',driver],check=True)
            actual = subprocess.check_output(['java','-cp',tmp,'local.lumatess.preview.EncodingDigest'],text=True)
            self.assertEqual(actual,want)

if __name__ == '__main__':
    unittest.main()
