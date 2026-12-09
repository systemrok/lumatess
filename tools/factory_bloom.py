"""Render Factory dark-room bloom previews offline. No device or network access.

Python 3, NumPy 2.5.4, Pillow 13.0.0/libwebp 1.6.0 were used for the release.
  python tools/factory_bloom.py --windows BASE SUPPLEMENT --matrix LOGICAL.Z --output STAGE

Each window directory supplies index.json (rows: id, first, count, sha256,
originalSha256) and <id>.rgb: 512 RGB8 triples per page, q=x+8*(7-y)+64*z.
Matrix Reloaded uses its separately hashed zlib-compressed full logical stream.
The source corpus is not bundled. Output is a derived-media overlay, never a
replacement pack: keep originals and NOTICE. --id renders one row for review.
"""
import argparse
from concurrent.futures import ProcessPoolExecutor
from functools import lru_cache
import hashlib
import io
import json
from pathlib import Path
import struct
import zlib

import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parents[1]
BACKGROUND = Path(__file__).with_name('factory-bloom-background.png')
SIZE = (256, 224)
PAGE_BYTES = 512 * 3


def require(ok, why):
    if not ok:
        raise ValueError(why)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def bounded(path, limit):
    with path.open('rb') as f:
        data = f.read(limit + 1)
    require(len(data) <= limit, f'{path.name}: input exceeds size limit')
    return data


def project(x, y, z):
    x, y, z = x - 3.5, y - 3.5, z - 3.5
    return 191 + x*23.7 + z*12.2, 155 - y*24.8 - z*7.4 + x*3.1


@lru_cache(maxsize=1)
def optics():
    data = BACKGROUND.read_bytes()
    require(sha(data) == '24ef0cfa65f7ec0c594b9a7e4d6b442b2369bf8f1eeaa88f5be32021a29f8597', 'wrong background raster')
    im = Image.open(io.BytesIO(data)).convert('RGB')
    lo, hi = -.66, 7.66
    d = ImageDraw.Draw(im)

    def vertex(x, y, z):
        return tuple(round(n) for n in project(x, y, z))

    def poly(vertices, fill, edge):
        d.polygon([vertex(*p) for p in vertices], fill, outline=edge)

    poly([(lo,lo,lo),(hi,lo,lo),(hi,hi,lo),(lo,hi,lo)], (9,12,17), (56,64,69))
    poly([(hi,lo,lo),(hi,lo,hi),(hi,hi,hi),(hi,hi,lo)], (13,18,22), (41,48,54))
    poly([(lo,hi,lo),(hi,hi,lo),(hi,hi,hi),(lo,hi,hi)], (18,22,25), (74,78,79))
    for z in [lo, hi]:
        for x in [lo, hi]:
            d.line([vertex(x,lo,z), vertex(x,hi,z)], fill=(46,48,51))
    for z in range(8):
        for y in range(8):
            d.line([vertex(0,y,z), vertex(7,y,z)], fill=(19,23,26))
    poly([(lo,lo,lo),(hi,lo,lo),(hi,lo-.5,lo),(lo,lo-.5,lo)], (86,80,72), (76,74,72))
    poly([(hi,lo,lo),(hi,lo,hi),(hi,lo-.5,hi),(hi,lo-.5,lo)], (58,55,52), (76,74,72))
    kernels = []
    for q in range(512):
        z = q//64
        u, v = project(q%8, 7-q//8%8, z)
        x, y = round(u), round(v)
        dy, dx = np.ogrid[y-5:y+6, x-5:x+6]
        g = np.exp(-((dx-u)**2/(2*1.38**2) + (dy-v)**2/(2*(1.38*.85)**2)))[...,None]
        kernels.append((np.s_[y-5:y+6,x-5:x+6], g, g**2, .65+.35*((7-z)/7)))
    return np.asarray(im, dtype=float), kernels


def paint(frame):
    base, kernels = optics()
    light, front = np.zeros_like(base), np.zeros_like(base)
    color = frame.astype(float)/255
    for t in np.flatnonzero(color.max(1)):
        region, g, g2, depth = kernels[t]
        c = color[t]**.78
        pk = max(c)
        c = c/pk
        amp = depth * pk
        light[region] += g*c*amp
        front[region] += g2*(c*.36+.64)*amp
    emitter = Image.fromarray(np.uint8(np.clip(light*80, 0, 255)))

    def blur(radius):
        return np.asarray(emitter.filter(ImageFilter.GaussianBlur(radius)), dtype=float)/80

    rad = light*200 + front*174 + (blur(2.3)*200 + blur(6)*760)
    rad += blur(11)*540
    return Image.fromarray(np.uint8(np.clip(base + 255*(1-np.exp(-rad/220)), 0, 255)))


def still(im):
    buf = io.BytesIO()
    im.save(buf, format='WEBP', lossless=True, method=3)
    return buf.getvalue()


def chunk(tag, data):
    return tag + struct.pack('<I', len(data)) + data + b'\0'*(len(data)%2)


def u24(n):
    return n.to_bytes(3, 'little')


class Clip:
    """Emit one lossless WebP rectangle per presentation, even identical holds.

    libwebp's automatic animation encoder may combine adjacent identical frames;
    the one-to-one page/hold contract here is stricter than playback equivalence.
    """
    def __init__(self):
        w, h = SIZE
        self.parts = [chunk(b'VP8X', b'\x02\0\0\0'+u24(w-1)+u24(h-1)), chunk(b'ANIM', bytes(6))]
        self.previous = None

    def add(self, im, ms):
        box = (0, 0, *SIZE) if self.previous is None else ImageChops.difference(self.previous, im).getbbox()
        x, y, x2, y2 = box or (0, 0, 1, 1)
        x, y = x & ~1, y & ~1  # WebP frame offsets are measured in pairs of pixels
        pixels = still(im.crop((x, y, x2, y2)))[12:]
        require(pixels[:4] == b'VP8L', 'expected lossless RGB frame')
        header = u24(x//2)+u24(y//2)+u24(x2-x-1)+u24(y2-y-1)+u24(ms)+b'\x02'
        self.parts.append(chunk(b'ANMF', header+pixels))
        self.previous = im

    def finish(self):
        return chunk(b'RIFF', b'WEBP'+b''.join(self.parts))


def source(row, index, matrix):
    id_ = row['id']
    if 'windowSha256' in row:
        folder, item = index[id_]
        first, count = item['first'], item['count']
        require(type(first) is int and first >= 0 and type(count) is int and 1 <= count <= 1024, f'{id_}: window extent')
        data = bounded(folder / f'{id_}.rgb', count * PAGE_BYTES)
        require(sha(data) == item['sha256'] == row['windowSha256'], f'{id_}: window digest')
        require(item['originalSha256'] == row['sha256'], f'{id_}: original binding')
        require(row['samplePages'] == list(range(first, first+count)) and len(data) == count*PAGE_BYTES, f'{id_}: window extent')
        gain = row['displayGain']
    else:
        require(id_ == 5305, f'{id_}: no authenticated preview input')
        require(row['sourcePageRange'] == [0,127], f'{id_}: stream extent')
        limit = 128 * PAGE_BYTES
        decoder = zlib.decompressobj()
        data = decoder.decompress(bounded(matrix, limit+1024), limit+1)
        require(len(data) == limit and decoder.eof and not decoder.unused_data and not decoder.unconsumed_tail, f'{id_}: invalid stream')
        require(sha(data) == row['frameSourceHash'], f'{id_}: logical stream digest')
        first, gain = 0, 6
    return np.frombuffer(data, np.uint8).reshape(-1,512,3), first, gain


def render(job):
    row, entry, matrix, out = job
    id_ = row['id']
    raw, first, gain = source(row, {id_:entry}, matrix)
    pages = row.get('motionPages', [row['posterPage']])
    moving = 'motion' in row
    holds = row.get('motionFrameDurationsMs', [])
    require(row['posterPage'] in pages and all(first <= p < first+len(raw) for p in pages), f'{id_}: page selection')
    if moving:
        require(len(holds) == len(pages) and all(type(n) is int and 0 < n < 2**24 for n in holds) and sum(holds) == row['motionDurationMs'], f'{id_}: timing')
    clip, expected = Clip(), []
    poster = None
    for i, page in enumerate(pages):
        adjusted = np.uint8(np.clip(np.rint(raw[page-first].astype(float)*gain), 0, 255))
        im = paint(adjusted).resize(SIZE, Image.Resampling.LANCZOS)
        expected.append(sha(im.tobytes()))
        if page == row['posterPage']:
            poster = still(im)
        if moving:
            clip.add(im, holds[i])
    result = {}
    for key, data, hashes in [('poster', poster, [expected[pages.index(row['posterPage'])]])] + ([('motion', clip.finish(), expected)] if moving else []):
        target = out / row[key]
        target.write_bytes(data)
        with Image.open(target) as decoded:
            require(decoded.size == SIZE and decoded.n_frames == len(hashes), f'{id_}: encoded extent')
            if key == 'motion':
                require(decoded.info['loop'] == 0, f'{id_}: loop')
            for i, digest in enumerate(hashes):
                decoded.seek(i)
                require(sha(decoded.convert('RGB').tobytes()) == digest, f'{id_}: encoded frame {i}')
                if key == 'motion':
                    require(decoded.info['duration'] == holds[i], f'{id_}: encoded hold {i}')
        result[key+'Sha256'] = sha(target.read_bytes())
    return id_, result


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--pack', type=Path, default=ROOT/'app/resources/factory-pack')
    parser.add_argument('--windows', nargs='+', type=Path, required=True)
    parser.add_argument('--matrix', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--workers', type=int, default=4, choices=range(1,9))
    parser.add_argument('--id', type=int)
    args = parser.parse_args()
    out = args.output.resolve()
    require(not out.is_relative_to(args.pack.resolve()) and not args.pack.resolve().is_relative_to(out), 'stage outside the pack')
    require(not out.exists() or (out.is_dir() and not any(out.iterdir())), 'use a new or empty staging directory')
    (out/'previews').mkdir(parents=True)
    manifest = json.loads((args.pack/'manifest.json').read_bytes())
    rows = {r['id']:r for r in manifest['animations']}
    require(len(rows) == len(manifest['animations']), 'duplicate pack id')
    index = {}
    for folder in args.windows:
        for item in json.loads((folder/'index.json').read_bytes())['rows']:
            require(item['id'] not in index, 'duplicate window id')
            index[item['id']] = folder, item
    selected = [rows[args.id]] if args.id is not None else list(rows.values())
    jobs = []
    for row in selected:
        id_ = row['id']
        require(type(id_) is int and row['original'] in (f'originals/{id_}.bin', f'originals/{id_}.frames.json'), 'invalid original path')
        orig = bounded(args.pack/row['original'], 4*1024*1024)
        require(len(orig) == row['bytes'] and sha(orig) == row['sha256'], f'{id_}: original digest')
        if not row.get('poster'):
            require(id_ == 4687 and 'motion' not in row, f'{id_}: unexpected unavailable preview')
            continue
        for key, suffix in [('poster',''), ('motion','-excerpt')]:
            if key in row:
                require(row[key] == f'previews/{id_}{suffix}.webp', f'{id_}: target path')
        jobs.append((row, index.get(id_), args.matrix, out))
    jobs.sort(key=lambda j: j[0]['id'] != 2369)
    with ProcessPoolExecutor(args.workers) as executor:
        for id_, result in executor.map(render, jobs):
            rows[id_].update(result)
            print(f'{id_}: decoded and verified', flush=True)
    (out/'manifest.json').write_bytes((json.dumps(manifest, ensure_ascii=False, separators=(',',':'))+'\n').encode())


if __name__ == '__main__':
    main()
