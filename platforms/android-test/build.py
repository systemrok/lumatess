"""Build a sideload-only APK using installed Android SDK tools, no Gradle/downloads.
Requires Android SDK platform 35, build-tools 36.0.0, JDK 21+, Pillow and a standard local Android debug keystore. Never signs production releases.
"""
from pathlib import Path
from xml.etree import ElementTree as ET
import re
import argparse, hashlib,json,os,shutil,subprocess,tempfile,zipfile,sys
from PIL import Image
HERE=Path(__file__).resolve().parent;APP=HERE.parents[1]
H=lambda b:hashlib.sha256(b).hexdigest()

def artifact_stem(package, manifest):
    version = json.loads(package.read_bytes()).get('version')
    number = r'(?:0|[1-9][0-9]*)'
    pre = rf'(?:{number}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)'
    semver = rf'{number}\.{number}\.{number}(?:-{pre}(?:\.{pre})*)?(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?'
    if not isinstance(version, str) or not re.fullmatch(semver, version):
        raise ValueError('package.json version must be a filename-safe SemVer')
    if ET.parse(manifest).getroot().get('{http://schemas.android.com/apk/res/android}versionName') != version:
        raise ValueError('Android versionName does not match package.json version')
    return f'Lumatess-{version}-Android'

def transfer_zip(apk, readme):
    archive = apk.with_suffix('.zip')
    with zipfile.ZipFile(archive, 'w') as z:
        z.write(apk, apk.name)
        z.write(readme, 'README.txt')
    return archive

def assets(dest, *, legacy_ui=True):
    dest.mkdir(parents=True);catalog={}
    # The historical renderer is used only by its own regression tests, never the APK.
    if legacy_ui:
        for name in ('index.html','gallery.js','style.css'):shutil.copyfile(HERE/'gallery'/name,dest/name)
    # Use the actual desktop enclosure, not a separately drawn mobile copy.
    shutil.copyfile(APP/'app/public/factory-cube-outline.svg', dest/'factory-cube-outline.svg')
    for key,dirname in [('factory','factory-pack'),('originals','originals')]:
        root=APP/'app/resources'/dirname;rows=json.loads((root/'manifest.json').read_bytes())['animations'];out=[];directory=dest/key;directory.mkdir()
        if key=='factory':
            fields=('id','groupId','version','sfOpt','timeInterval','frameCount','original','bytes','sha256')
            inventory=[[r[f] for f in fields] for r in sorted(rows,key=lambda r:r['id'])]
            if H(json.dumps(inventory,separators=(',',':')).encode())!='5e0f66d5988ecfd3aebb7fc38c76d088d14ed77749dc5737551376502dabd09a':
                raise ValueError('Factory playback inventory differs from the qualified Lumatess inventory')
        for row in rows:
            slug=str(row['id']) if key=='factory' else row['slug'];view={'title':row['name'] if key=='factory' else row['title'],'group':row.get('group',''),'key':slug}
            # Originals use unframed Factory-projected media; Factory also has non-projection records.
            if (key == 'originals' or row.get('previewRevision') == 'contiguous-v1' or
                    re.match(r'^(?:Original frames$|Firmware 2\.10 (?:replay$|logical replay\b))', row.get('basis') or '')):
                view['projected'] = True
            for kind in ['poster','motion']:
                file=row.get(kind) if key=='factory' else f'{slug}/{kind}.webp';view[kind]=None
                if file:
                    src=(root/file).resolve();assert src.is_relative_to(root.resolve());b=src.read_bytes();assert H(b)==row[kind+'Sha256'];name=f'{key}/{slug}-{kind}.webp';(dest/name).write_bytes(b);view[kind]=name
            if key=='factory':
                frames=row.get('groupId')==3;binary=f'factory/{slug}.frames.json' if frames else f'factory/{slug}.bin';src=(root/row['original']).resolve()
                view.update(binary=binary,animationId=row['id'],version=row['version'],frameCount=row['frameCount'],timeInterval=min(255,row['timeInterval']),frames=frames)
            else:
                binary=f'originals/{slug}.bin';src=(root/slug/'animation.bin').resolve();view.update(binary=binary,scene=True)
            assert src.is_relative_to(root.resolve());b=src.read_bytes();assert H(b)==row['sha256'];(dest/binary).write_bytes(b);view['sha256']=row['sha256']
            out.append(view)
        catalog[key]=out
    assert [len(catalog[k]) for k in ('factory','originals')]==[138,7];(dest/'catalog.js').write_bytes(('window.LUMATESS_CATALOG='+json.dumps(catalog,ensure_ascii=True,separators=(',',':')).replace('<','\\u003c')+';\n').encode('ascii'));shutil.copyfile(APP/'app/resources/factory-pack/NOTICE.txt',dest/'NOTICE.txt')
from studio_assets import build_studio

def bundle_modes(dest):
    root=APP/'app/resources/mode-pack'
    rows=json.loads((root/'manifest.json').read_bytes())['presets']
    if H(json.dumps(rows,sort_keys=True,separators=(',',':')).encode())!='5288801d41c954f3f14a55347759fcd0192cc47fc4032c4731cc51550b880e42':
        raise ValueError('Private preset inventory differs from the RC17 pins')
    for row in rows:
        name=Path('records')/str(row['id'])/'binaryByte.stored'
        data=(root/name).read_bytes()
        if len(data)!=row['size'] or H(data)!=row['sha256']:
            raise ValueError('Unverified mode payload: '+row['slug'])
        path=dest/name
        path.parent.mkdir(parents=True)
        path.write_bytes(data)

def java_sources():
    return sorted(f for f in (HERE/'src').rglob('*.java') if f.name not in {'MainActivity.java','DevicePanel.java','ControlPanel.java'})

def stage_inputs(root):
    assets(root/'gallery',legacy_ui=False)
    build_studio(root/'studio')
    bundle_modes(root/'mode-pack')

def main():
    ap=argparse.ArgumentParser();ap.add_argument('--out',required=True,type=Path);args=ap.parse_args()
    stem = artifact_stem(APP/'package.json', HERE/'AndroidManifest.xml')
    out=args.out.resolve();out.mkdir(exist_ok=True,parents=True)
    sdk=Path(os.environ.get('ANDROID_HOME') or os.environ.get('ANDROID_SDK_ROOT') or Path(os.environ['LOCALAPPDATA'])/'Android/Sdk');tools=sdk/'build-tools/36.0.0';jar=sdk/'platforms/android-35/android.jar';jdk=Path(shutil.which('javac')).parent;win=os.name=='nt';exe='.exe' if win else '';java=jdk/('java'+exe);key=Path.home()/'.android/debug.keystore';assert key.is_file(),'Standard Android development keystore is required, not a release key';run=lambda *a:subprocess.run([str(x) for x in a],check=True)
    with tempfile.TemporaryDirectory(dir=out) as d:
        d=Path(d);g=d/'assets/gallery';stage_inputs(g.parent);dr=d/'res/drawable-nodpi';dr.mkdir(parents=True);Image.open(APP/'platforms/desktop/lumatess.ico').convert('RGBA').resize((192,192),Image.Resampling.LANCZOS).save(dr/'lumatess_icon.png');aapt=tools/('aapt2'+exe);run(aapt,'compile','--dir',d/'res','-o',d/'res.zip');run(aapt,'link','-o',d/'app.apk','-I',jar,'--manifest',HERE/'AndroidManifest.xml','-A',g.parent,d/'res.zip');classes=d/'classes';classes.mkdir();run(jdk/('javac'+exe),'--release','8','-encoding','UTF-8','-classpath',jar,'-d',classes,*java_sources());classesjar=d/'classes.jar';
        with zipfile.ZipFile(classesjar,'w') as z:
            for f in sorted(classes.rglob('*.class')):z.write(f,f.relative_to(classes).as_posix())
        dex=d/'dex';dex.mkdir();run(java,'-cp',tools/'lib/d8.jar','com.android.tools.r8.D8','--min-api','28','--lib',jar,'--output',dex,classesjar)
        # Re-emit consistent local and central headers before aligning. Preserve each resource's storage method.
        with zipfile.ZipFile(d/'app.apk') as src, zipfile.ZipFile(d/'merged.apk','w') as z:
            for entry in src.infolist():z.writestr(entry.filename,src.read(entry),compress_type=entry.compress_type)
            z.write(dex/'classes.dex','classes.dex',compress_type=zipfile.ZIP_DEFLATED)
        (d/'merged.apk').replace(d/'app.apk')
        run(tools/('zipalign'+exe),'-f','4',d/'app.apk',d/'aligned.apk')
        apk = d / (stem + '.apk')
        run(java,'-jar',tools/'lib/apksigner.jar','sign','--ks',key,'--ks-key-alias','androiddebugkey','--ks-pass','pass:android','--v4-signing-enabled','false','--out',apk,d/'aligned.apk')
        run(java,'-jar',tools/'lib/apksigner.jar','verify','--verbose','--print-certs',apk)
        run(tools/('zipalign'+exe),'-c','4',apk)
        run(sys.executable,HERE/'tests/test_apk_contract.py',apk)
        archive = transfer_zip(apk, HERE/'README.md')
        for file in (apk, archive):
            file.replace(out/file.name)
            print(file.suffix[1:].upper(), out/file.name, H((out/file.name).read_bytes()))
if __name__=='__main__':main()
