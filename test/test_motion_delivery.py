"""Shipping WebPs are derivatives, not the approved pixel masters."""
from pathlib import Path
import hashlib, json, unittest
from PIL import Image, ImageChops, ImageStat

ROOT=Path(__file__).resolve().parents[1]
MASTERS=ROOT/'test/fixtures/preview-masters'

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def media():
    for folder in ('factory-pack','originals'):
        base=ROOT/'app/resources'/folder
        for row in json.loads((base/'manifest.json').read_bytes())['animations']:
            if row.get('motionSha256'):
                path=row['motion'] if folder=='factory-pack' else row['slug']+'/motion.webp'
                yield base/path,row['motionSha256']
    for name,pin in json.loads((ROOT/'tools/preset-previews.json').read_bytes()).items():
        if name.endswith('.webp'):
            yield ROOT/'app/public/preset-previews'/name,pin

class MotionDelivery(unittest.TestCase):
    def test_download_budget_and_inventory(self):
        rows=dict(media())
        self.assertEqual(len(rows),163)
        for path,pin in rows.items():
            self.assertEqual(digest(path),pin,path)
        self.assertLess(sum(p.stat().st_size for p in rows),75_000_000)

    def test_originals_and_distribution(self):
        masters={}
        for path,pin in media():
            key=path.relative_to(ROOT).as_posix()
            master=MASTERS/key
            masters[key]=digest(master)
            self.assertLessEqual(path.stat().st_size,master.stat().st_size,key)
            if pin==masters[key]:
                continue
            with self.subTest(asset=key), Image.open(master) as source, Image.open(path) as packed:
                self.assertEqual(packed.format,'WEBP')
                self.assertEqual(packed.size,source.size)
                self.assertEqual(packed.n_frames,source.n_frames)
                for field in ('loop','background'):
                    self.assertEqual(packed.info.get(field),source.info.get(field))
                for i in range(source.n_frames):
                    source.seek(i);packed.seek(i)
                    a,b=source.convert('RGBA'),packed.convert('RGBA')
                    self.assertEqual(source.info['duration'],packed.info['duration'],i)
                    self.assertEqual(a.getchannel('A').tobytes(),b.getchannel('A').tobytes(),i)
                    # Bound each frame, not an average that could hide a broken hold.
                    diff=ImageChops.difference(a.convert('RGB'),b.convert('RGB'))
                    self.assertLessEqual(max(ImageStat.Stat(diff).rms),7.0,i)
        encoded=json.dumps(masters,sort_keys=True,separators=(',',':')).encode()
        self.assertEqual(hashlib.sha256(encoded).hexdigest(),
                         '0f7c2911a1ae78f713414afb15d45d9e24e3fc20f247655a134c9658249a8b9f')
