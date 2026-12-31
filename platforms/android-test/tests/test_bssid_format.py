"""Pure edit operations and static wiring only. No Android UI or setup session."""
import subprocess
import tempfile
import unittest
from pathlib import Path

SRC = Path(__file__).resolve().parents[1] / 'src/local/lumatess/preview'


class BssidFormatTest(unittest.TestCase):
    def test_only_the_manual_radio_field_is_formatted(self):
        ui = (SRC/'SmartSetupActivity.java').read_text(encoding='utf8')
        self.assertIn('radio.addTextChangedListener(entry)',ui)
        self.assertEqual(ui.count('addTextChangedListener('),1)
        self.assertIn('Enter the 2.4 GHz BSSID',ui)
        self.assertIn('BssidFormat.edit(',ui)
        self.assertIn('radio.setSelection(',ui)
        self.assertIn('if(changing)return;',ui)
        self.assertIn('finally{changing=false;}',ui)
        self.assertLess(ui.index('if(rejectedRadioEdit'),ui.index('submitted=true'))
        self.assertIn('if(!SmartEncoding.radio(bssid))',ui)
        self.assertIn('SmartPolicy.matches(wifi.ssid,wifi.radio,ssid,bssid,manual,wifi.frequency)',ui)
        self.assertIn('button("Connect",',ui)
        self.assertNotRegex((SRC/'BssidFormat.java').read_text('utf8'),r'SetupLog|android\.|java\.net|password')

    def test_edits(self):
        formatter = SRC/'BssidFormat.java'
        self.assertTrue(formatter.is_file(), 'Missing BSSID entry formatter')
        with tempfile.TemporaryDirectory() as temp:
            fixture = Path(temp)/'BssidEdits.java'
            fixture.write_text(r"""package local.lumatess.preview;
class BssidEdits {
    static void check(String before,int start,int end,String insert,int cursor,String want,int caret){
        BssidFormat result=BssidFormat.edit(before,start,end,insert,cursor);
        assert result!=null && want.equals(result.text) && result.caret==caret : want+" @ "+caret;
    }
    public static void main(String[] args){
        String address="AA:BB:CC:DD:EE:FF";
        for(String paste:new String[]{"aabbccddeeff","AA:bb:cc:DD:ee:ff","aa-bb-cc-dd-ee-ff","  AA BB CC DD EE FF  "})
            check("",0,0,paste,0,address,17);
        String text="";
        for(char c:"aabbccddeeff".toCharArray()){
            int n=text.length();
            BssidFormat next=BssidFormat.edit(text,n,n,String.valueOf(c),n);
            text=next.text;
            assert address.startsWith(text) && next.caret==text.length() && !text.endsWith(":");
        }
        assert text.equals(address) && SmartEncoding.radio(text);
        check("AA",2,2,":",2,"AA",2);
        check("AA:BB:CC",3,5,"ef",5,"AA:EF:CC",5);
        check("AA:BC",3,3,"f",3,"AA:FB:C",4);
        check("AA:BB",2,3,"",3,"AB:B",1); // Backspace next to a colon
        check("AA:BB",2,3,"",2,"AA:B",2); // Forward delete
        check("AA:BB",2,3,"",-1,"AA:BB",2); // Selecting just a separator
        check(address,0,17,"",-1,"",0);
        check(address,0,17,"001122334455",-1,"00:11:22:33:44:55",17);
        for(String bad:new String[]{"aabbccddeeff0","12:34:56:78:90:xy","AABBCCDD\nEEFF","ＡＢＣＤ","AA:GG:BB:CC:DD:EE:FF"})
            assert BssidFormat.edit("",0,0,bad,0)==null;
        assert BssidFormat.edit(address,17,17,"0",17)==null;
        assert !SmartEncoding.radio("AA:BB:CC");
        assert !SmartEncoding.radio("00:00:00:00:00:00");
        assert !SmartEncoding.radio("01:00:00:00:00:01");
    }
}""", encoding='utf8')
            subprocess.run(['javac','--release','8','-Xlint:-options','-encoding','UTF-8','-d',temp,
                            formatter,SRC/'SmartEncoding.java',fixture],check=True)
            subprocess.run(['java','-ea','-cp',temp,'local.lumatess.preview.BssidEdits'],check=True)


if __name__ == '__main__':
    unittest.main()
