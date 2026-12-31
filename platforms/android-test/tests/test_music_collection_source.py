"""Mounted source inputs only. No APK, assembler, device, or live server."""
import json, sys, tempfile, unittest
from pathlib import Path
from test_shared_shell import ANDROID, ShellFixture
sys.path.insert(0,str(ANDROID))
from build import stage_inputs


class MusicSource(ShellFixture):
    @classmethod
    def setUpClass(cls):
        tmp=tempfile.TemporaryDirectory(); cls.addClassCleanup(tmp.cleanup)
        cls.root=Path(tmp.name); stage_inputs(cls.root/'assets')
        cls.mapping=json.loads((cls.root/'assets/studio/media-map.json').read_bytes())
        cls.start_browser()

    def read_member(self,key):
        return (self.root/key).read_bytes()

    def test_standalone(self):self.check_music_collection(True)
    def test_hosted_https(self):self.check_music_collection(False)
    def test_hosted_pinned_http(self):self.check_music_collection(False,lan=True)

if __name__=='__main__':unittest.main()
