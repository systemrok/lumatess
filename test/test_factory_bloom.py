"""Offline Factory preview regression checks; no capture corpus required."""
import hashlib
import json
from pathlib import Path
import unittest
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
PACK = ROOT / 'app/resources/factory-pack'


def digest(data):
    return hashlib.sha256(data).hexdigest()


def load_generator():
    import importlib.util
    spec = importlib.util.spec_from_file_location('factory_bloom', ROOT/'tools/factory_bloom.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class FactoryBloom(unittest.TestCase):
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
                with Image.open(PACK / row['motion']) as clip:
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
        self.assertEqual((unavailable, still_only, frames), ([4687], [3229, 3886, 3887], 6254))
        # Rendered independently from the source pages, using the reference optics.
        self.assertEqual(rollup.hexdigest(), '542b90bb6703db857ac60d3df53d449d23ad707ea5db00c60504461e74d10460')
        # Original catalog and source/timing contract, with only derived file hashes removed.
        for row in manifest['animations']:
            for key in ('posterSha256', 'motionSha256'):
                row.pop(key, None)
        def catalog_digest():
            return digest(json.dumps(manifest, sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode())
        self.assertEqual(catalog_digest(), 'bd5cc3443ec5e291b8083148a4a437847c2789f6491ff4f6a26a508f4aeada79')
        # Reversing only the approved wording changes must recover the original pin.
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
        self.assertEqual(catalog_digest(), '77728faec8010af8192a56137e1fab6769a7796293259993831909738bfcef52')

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
