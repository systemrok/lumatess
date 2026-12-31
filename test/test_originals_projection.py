"""Decoded-pixel and timing contract. Run with Python + Pillow, no research files needed.
Fixture: canonical RGB pages rendered with the 04 Dark-room bloom treatment; timing
is pinned separately from the predecessor WebPs. One digest per logical phase,
including repeated holds, makes the test independent of encoder compression.
"""
import hashlib
import json
from pathlib import Path
import unittest
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
PACK = ROOT / 'app/resources/originals'
# Master pixels stay exact. test_motion_delivery checks delivery against them.
MASTERS = ROOT / 'test/fixtures/preview-masters/app/resources/originals'
EXPECTED = json.loads((ROOT/'test/fixtures/originals-projection.json').read_bytes())
sha = lambda b: hashlib.sha256(b).hexdigest()

class Originals(unittest.TestCase):
    def test_every_poster_and_complete_loop_matches_dark_room_bloom(self):
        self.assertEqual(list(EXPECTED), [row['slug'] for row in json.loads((PACK/'manifest.json').read_bytes())['animations']])
        for slug, e in EXPECTED.items():
            with self.subTest(slug=slug):
                folder = PACK/slug
                self.assertEqual(sha((folder/'animation.bin').read_bytes()), e['nativeSha256'])
                with Image.open(MASTERS/slug/'motion.webp') as im:
                    self.assertEqual(im.info['loop'], e['loop'])
                    self.assertEqual(im.n_frames, e['frames'])
                    durations, phases = [], hashlib.sha256()
                    poster_frame = None
                    phase = 0
                    for i in range(im.n_frames):
                        im.seek(i); im.load(); delay = im.info['duration']
                        self.assertGreater(delay, 0); self.assertEqual(delay % e['tickMs'], 0)
                        durations.append(delay)
                        self.assertEqual(im.size, (256,224)); self.assertEqual(im.convert('RGBA').getchannel('A').getextrema(), (255,255))
                        pixel_digest = hashlib.sha256(im.convert('RGB').tobytes()).digest()
                        count = delay // e['tickMs']
                        if phase <= e['posterPhase'] < phase + count:
                            poster_frame = pixel_digest.hex()
                        phases.update(pixel_digest * count)
                        phase += count
                    self.assertEqual(sum(durations), e['totalMs'])
                    self.assertEqual(sum(durations), e['phases']*e['tickMs'])
                    self.assertEqual(sha(b''.join(d.to_bytes(4,'big') for d in durations)), e['holdsSha256'])
                    self.assertEqual(phases.hexdigest(), e['phasePixels'])
                with Image.open(folder/'poster.webp') as im:
                    self.assertEqual((im.n_frames, im.size), (1, (256,224)))
                    self.assertEqual(im.convert('RGBA').getchannel('A').getextrema(), (255,255))
                    self.assertEqual(sha(im.convert('RGB').tobytes()), e['posterPixels'])
                    self.assertEqual(e['posterPixels'], poster_frame)

if __name__ == '__main__': unittest.main()
