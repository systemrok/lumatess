"""Offline Factory preview regression checks; no capture corpus required."""
import hashlib
import json
from pathlib import Path
import unittest
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
PACK = ROOT / 'app/resources/factory-pack'
# Pixel-exact projection oracle. test_motion_delivery compares every shipped frame.
MASTERS = ROOT / 'test/fixtures/preview-masters/app/resources/factory-pack'


def digest(data):
    return hashlib.sha256(data).hexdigest()


def load_generator():
    import importlib.util
    spec = importlib.util.spec_from_file_location('factory_bloom', ROOT/'tools/factory_bloom.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class FactoryBloom(unittest.TestCase):
    def test_complete_first_batch_source_windows(self):
        rows = {r['id']: r for r in json.loads((PACK/'manifest.json').read_bytes())['animations']}
        # Six full catalog cycles. The three recorded RGB ranges respectively contain
        # the grow/fade cycle, the magenta heart's exit, and three launches through clear.
        cases = {94: (0, 68, 110), 95: (0, 72, 110), 96: (0, 68, 110),
                 101: (0, 76, 110), 103: (0, 68, 110), 104: (0, 84, 110),
                 2188: (9, 134, 11), 4694: (261, 660, 22), 2369: (648, 872, 75)}
        for id_, (start, stop, ms) in cases.items():
            with self.subTest(id=id_):
                r = rows[id_]
                pages = list(range(start, stop))
                self.assertEqual(r['samplePages'], pages)
                self.assertEqual(r['motionPages'], pages)
                self.assertEqual(r['motionFrameDurationsMs'], [ms]*len(pages))
                self.assertEqual(r['motionDurationMs'], ms*len(pages))
                if id_ < 200:
                    frames = json.loads((PACK/r['original']).read_bytes())
                    self.assertEqual(pages, [f['order'] for f in frames])

    def test_snow_motion_follows_a_complete_observed_descent(self):
        row = next(r for r in json.loads((PACK/'manifest.json').read_bytes())['animations'] if r['id'] == 3891)
        for key, pin in [('original', 'c2225b276097f73430f81352341c2d2363fa1e41ac0127038262ee90c66684bd'),
                         ('poster', 'ac88ca537d74ed9d24631790b409e0e239035d8bd474b8a2ebe0bcae0e9a65dc')]:
            self.assertEqual(digest((PACK/row[key]).read_bytes()), pin)
            self.assertEqual(row['sha256' if key == 'original' else 'posterSha256'], pin)
        # Firmware 2.10 snow-completion-r4/handoffs.gz: slot 8 at (x=5,z=5)
        # descends y=7..0, then fades on the floor at y=-1. One step per 99 pages.
        # Start at the unchanged poster; include both floor phases before looping.
        pages = list(range(390456, 391347))
        self.assertEqual(row['motionPages'], pages, 'Snow excerpt must include the descent, not just one step')
        self.assertEqual(row['samplePages'], pages)
        self.assertEqual(row['posterPage'], pages[0])
        self.assertEqual(row['windowSha256'], '7926e02b8cd1025c2dd04b44a8774aa23674663b413e5679fe581c0bea01548a')
        self.assertEqual(row['motionFrameDurationsMs'], [11]*len(pages))
        self.assertEqual(row['motionDurationMs'], 9801)
        self.assertEqual(digest((PACK/row['motion']).read_bytes()), row['motionSha256'])
        # Reference optics applied to every captured RGB page, independent of the WebP.
        sequence = hashlib.sha256()
        with Image.open(PACK/row['motion']) as clip:
            self.assertEqual(getattr(clip, 'n_frames', 1), len(pages))
            for i in range(len(pages)):
                clip.seek(i)
                sequence.update(hashlib.sha256(clip.convert('RGB').tobytes()).digest())
                self.assertEqual(clip.info['duration'], 11, pages[i])
        self.assertEqual(sequence.hexdigest(), '5baec7181e4606877906f03dc28adeb6ed539274280a9015eadca936c713d2df')

    def test_fireworks_poster_is_approved_bloom_and_matches_motion(self):
        row = next(r for r in json.loads((PACK / 'manifest.json').read_bytes())['animations'] if r['id'] == 2369)
        index = row['motionPages'].index(row['posterPage'])
        with Image.open(PACK / row['poster']) as poster, Image.open(PACK / row['motion']) as clip:
            self.assertEqual(poster.size, (256, 224))
            self.assertEqual(digest(poster.convert('RGB').tobytes()), '4f53d8c196dfeccaff9549de59c32d83ca8cab6b4edd86e11d042ba2cd07050b')
            clip.seek(index)
            self.assertEqual(clip.convert('RGB').tobytes(), poster.convert('RGB').tobytes())


    def test_full_pack_coverage_timing_and_poster_identity(self):
        manifest = json.loads((PACK / 'manifest.json').read_bytes())
        unavailable, still_only, frames = [], [], 0
        rollup = hashlib.sha256()
        for row in manifest['animations']:
            with self.subTest(id=row['id']):
                if 'poster' not in row:
                    unavailable.append(row['id'])
                    self.assertNotIn('motion', row)
                    continue
                with Image.open(PACK / row['poster']) as poster:
                    self.assertEqual((poster.size, poster.n_frames), ((256, 224), 1))
                    pixels = poster.convert('RGB').tobytes()
                if 'motion' not in row:
                    still_only.append(row['id'])
                    rollup.update(hashlib.sha256(hashlib.sha256(pixels).digest()).digest())
                    continue
                with Image.open(MASTERS / row['motion']) as clip:
                    self.assertEqual(clip.size, (256, 224))
                    self.assertEqual(clip.info['loop'], 0)
                    self.assertEqual(clip.n_frames, len(row['motionPages']))
                    self.assertEqual(clip.n_frames, len(row['motionFrameDurationsMs']))
                    poster_frame = row['motionPages'].index(row['posterPage'])
                    sequence = hashlib.sha256()
                    for i, ms in enumerate(row['motionFrameDurationsMs']):
                        clip.seek(i)
                        rgb = clip.convert('RGB').tobytes()
                        sequence.update(hashlib.sha256(rgb).digest())
                        self.assertEqual(clip.info['duration'], ms)
                        if i == poster_frame:
                            self.assertEqual(rgb, pixels)
                    rollup.update(sequence.digest())
                    frames += clip.n_frames
        self.assertEqual((unavailable, still_only, frames), ([4687], [3229, 3886, 3887], 7735))
        # Rendered independently from the source pages, using the reference optics.
        self.assertEqual(rollup.hexdigest(), '3dc75dd06bb730b8894519e547ad7ddb55b0c27486567a1c5072f58f2b3ec5c3')
        # Original catalog and source/timing contract, with only derived file hashes removed.
        for row in manifest['animations']:
            for key in ('posterSha256', 'motionSha256'):
                row.pop(key, None)
        def catalog_digest():
            return digest(json.dumps(manifest, sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode())
        self.assertEqual(catalog_digest(), 'e0d30c5998cf565cb29066e5bb7795f3f470d3ffaf1e451ba6fb81aeb85ac7da')
        # Reversing only the approved wording changes must recover the legacy-worded catalog pin.
        descriptions = titles = 0
        for row in manifest['animations']:
            description = row.get('previewDescription', '')
            if 'a Tittle' in description:
                descriptions += description.count('a Tittle')
                row['previewDescription'] = description.replace('a Tittle', 'a cube')
            if row['name'] == 'Color Tittle':
                titles += 1
                row['name'] = 'Color Cube'
        self.assertEqual((descriptions, titles), (116, 1))
        self.assertEqual(catalog_digest(), 'b8f09d32e25b9b85e75f037cd9e4715830b6342a7f675950c3cd7d443f3fd634')

    def test_generator_rejects_ambiguous_source_bytes(self):
        import tempfile
        import zlib
        bloom = load_generator()
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            raw = bytes(1536)
            window = folder/'99.rgb'
            window.write_bytes(raw)
            row = dict(id=99, windowSha256=digest(raw), sha256='a'*64, samplePages=[40], displayGain=1)
            ix = dict(id=99, sha256=digest(raw), originalSha256=row['sha256'], first=40, count=1)
            index = {99:(folder, ix)}
            arr, offset, gain = bloom.source(row, index, None)
            self.assertEqual((len(arr), offset, gain), (1, 40, 1))
            with self.assertRaisesRegex(ValueError, 'extent'):
                bloom.source(dict(row, samplePages=[41]), index, None)
            window.write_bytes(bytes([1])*1536)
            with self.assertRaisesRegex(ValueError, 'digest'):
                bloom.source(row, index, None)
            # A valid first zlib stream with trailing bytes is not the declared input.
            matrix = folder/'stream.z'
            decoded = raw*128
            matrix.write_bytes(zlib.compress(decoded) + b'trailing')
            with self.assertRaisesRegex(ValueError, 'stream'):
                bloom.source(dict(id=5305, frameSourceHash=digest(decoded), sourcePageRange=[0,127]), {}, matrix)

    def test_reference_projection_and_optical_response(self):
        import numpy as np
        bloom = load_generator()
        page = np.zeros((512, 3), dtype=np.uint8)
        page[[0, 63, 333, 511]] = [[255,12,3], [32,255,33], [80,2,200], [180,77,0]]
        native = bloom.paint(page)
        self.assertEqual(native.size, (381, 334))
        self.assertEqual(digest(native.tobytes()), 'd54f9addd086b8f107f682d49670250b32ecec9acab600cfe31f5c658a571a9b')


if __name__ == '__main__':
    unittest.main()
