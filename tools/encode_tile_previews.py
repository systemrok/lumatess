"""Encode tile-motion derivatives into a NEW review directory, never over masters.

Run with Pillow 13.0.0/libwebp 1.6.0. Review the report and images before
promoting. This is not an application builder or an automatic pin refresh.
"""
import argparse, concurrent.futures, hashlib, io, json
from pathlib import Path
from PIL import Image, ImageChops, ImageStat, features

MASTER_ROOT=Path(__file__).resolve().parents[1]/'test/fixtures/preview-masters'
MASTER_PIN='0f7c2911a1ae78f713414afb15d45d9e24e3fc20f247655a134c9658249a8b9f'

def sha(data):
    return hashlib.sha256(data).hexdigest()

def encode(key,output):
    raw=(MASTER_ROOT/key).read_bytes()
    frames=[]; times=[]
    with Image.open(io.BytesIO(raw)) as im:
        loop=im.info['loop'];background=im.info['background']
        for i in range(im.n_frames):
            im.seek(i); frames.append(im.convert('RGBA'));times.append(im.info['duration'])
    result=raw;quality=None;reason='larger';worst=0
    for q in (88,94,98):
        buf=io.BytesIO()
        frames[0].save(buf,'WEBP',save_all=True,append_images=frames[1:],duration=times,
                       loop=loop,background=background,lossless=False,quality=q,method=4)
        data=buf.getvalue()
        if len(data)>=len(raw): break
        with Image.open(io.BytesIO(data)) as dst:
            if (dst.n_frames,dst.size,dst.info['loop'],dst.info['background'])!=(len(frames),frames[0].size,loop,background):
                reason='structure';break
            rms=0;reason='compressed'
            for i,frame in enumerate(frames):
                dst.seek(i); decoded=dst.convert('RGBA')
                if dst.info['duration']!=times[i] or frame.getchannel('A').tobytes()!=decoded.getchannel('A').tobytes():
                    reason='timing or alpha';break
                diff=ImageChops.difference(frame.convert('RGB'),decoded.convert('RGB'))
                rms=max(rms,*ImageStat.Stat(diff).rms)
                if rms>7.0:
                    reason='image error';break
            if reason=='image error':continue
            if reason=='compressed':result=data;quality=q;worst=rms
            break
    path=output/key
    path.parent.mkdir(parents=True,exist_ok=True)
    with path.open('xb') as f:f.write(result)
    return dict(source=sha(raw),sha256=sha(result),before=len(raw),after=len(result),
                frames=len(frames),quality=quality,reason=reason,maxChannelRMS=worst)

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output',type=Path);output=parser.parse_args().output.resolve()
    if Image.__version__!='13.0.0' or features.version('webp')!='1.6.0':
        raise ValueError('Unexpected encoder version')
    files={p.relative_to(MASTER_ROOT).as_posix():sha(p.read_bytes()) for p in MASTER_ROOT.rglob('*.webp')}
    if sha(json.dumps(files,sort_keys=True,separators=(',',':')).encode())!=MASTER_PIN:
        raise ValueError('Master inventory mismatch')
    if output.is_relative_to(MASTER_ROOT):raise ValueError('Output cannot be inside masters')
    output.mkdir(parents=True,exist_ok=False)
    keys=sorted(files)
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        report=dict(zip(keys,pool.map(lambda key:encode(key,output),keys),strict=True))
    if any(v['source']!=files[k] for k,v in report.items()):raise ValueError('Master changed')
    (output/'report.json').write_text(json.dumps(report,indent=2),encoding='utf8')
    print(len(report),'clips;',sum(bool(x['quality']) for x in report.values()),'compressed;',
          sum(x['after'] for x in report.values()),'bytes')

if __name__=='__main__':main()
