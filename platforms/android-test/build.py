"""Build a sideload-only APK using installed Android SDK tools, no Gradle/downloads.
Requires Android SDK platform 35, build-tools 36.0.0, JDK 21+, Pillow and a standard local Android debug keystore. Never signs production releases.
"""
from pathlib import Path
from xml.etree import ElementTree as ET
import re
import argparse, hashlib,io,json,os,shutil,subprocess,tempfile,zipfile,sys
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
    assert [len(catalog[k]) for k in ('factory','originals')]==[138,8];(dest/'catalog.js').write_bytes(('window.LUMATESS_CATALOG='+json.dumps(catalog,ensure_ascii=True,separators=(',',':')).replace('<','\\u003c')+';\n').encode('ascii'));shutil.copyfile(APP/'app/resources/factory-pack/NOTICE.txt',dest/'NOTICE.txt')
import studio_assets
from studio_assets import build_studio

def bundle_modes(dest):
    root=APP/'app/resources/mode-pack'
    rows=json.loads((root/'manifest.json').read_bytes())['presets']
    if H(json.dumps(rows,sort_keys=True,separators=(',',':')).encode())!='838a9533e269776301d65953086306a1202e2108abd6407cf1b8d45e702bafe6':
        raise ValueError('Mode inventory differs from the approved Clock/Music pins')
    for row in rows:
        name=Path('records')/str(row['id'])/'binaryByte.stored'
        data=(root/name).read_bytes()
        if len(data)!=row['size'] or H(data)!=row['sha256']:
            raise ValueError('Unverified mode payload: '+row['slug'])
        path=dest/name
        path.parent.mkdir(parents=True)
        path.write_bytes(data)

def java_sources():
    # All consumers (including the unsigned worker and independent DEX replay)
    # pass this explicit list to javac. Never change a file in the source tree.
    sources = sorted(f for f in (HERE/'src').rglob('*.java')
                     if f.name not in {'MainActivity.java','DevicePanel.java','ControlPanel.java'})
    studio_assets.release_version()
    return sources

# Pin each color independently: all five grids have identical dimensions.
SETUP_ATLASES={
    "white": "c5dfd792e8549ceccd3257f082422c31a0980efe05be2e49692b69005716368f",
    "yellow": "1e19b8ec1851aa2744db40849b08a302b8943ec0aa0693bc74e8bfd9ddce91b0",
    "orange": "bcd1247cafd8ab7d1d6ca0e2101257f11847543bb9db60836181d3917df232d0",
    "purple": "3d1c63e25aa56d708fc87381079ea8efdc89798120623a6a146a1cfecce34be9",
    "blue": "e38ad3acc371f468db2cf0008e7eecdd72044a0fbe4e71a59f5f63f3864547d1"
}

def stage_setup(dest):
    dest.mkdir()
    for color in 'white yellow blue orange purple'.split():
        source=HERE/'assets/setup'/(color+'.webp')
        data=source.read_bytes()
        if data[8:16]!=b'WEBPVP8L' or H(data)!=SETUP_ATLASES[color]:
            raise ValueError('Unverified setup atlas: '+color)
        with Image.open(io.BytesIO(data)) as image:
            if image.format!='WEBP' or image.size!=(2520,2220) or image.n_frames!=1:
                raise ValueError('Incorrect setup grid: '+color)
            image.load()
        (dest/source.name).write_bytes(data)

def stage_inputs(root):
    assets(root/'gallery',legacy_ui=False)
    build_studio(root/'studio')
    bundle_modes(root/'mode-pack')
    stage_setup(root/'setup')

def stage_launcher_icon(res):
    # minSdk 28: every supported launcher can load the API 26 adaptive resource.
    for name in ('mipmap-anydpi-v26/lumatess_icon.xml', 'values/colors.xml'):
        target = res / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(HERE / 'res' / name, target)

    # 108 dp adaptive layer at xxxhdpi. The 56 dp B2B square has transparent
    # corners, so its painted pixels fit inside the 66 dp safe circle.
    scale = 4
    size = 108 * scale
    art = 56 * scale
    inset = (size - art) // 2
    layer = Image.new('RGBA', (size, size))
    with Image.open(APP / 'platforms/lumatess.png') as icon:
        layer.paste(icon.resize((art, art), Image.Resampling.LANCZOS), (inset, inset))
    foreground = res / 'drawable-xxxhdpi' / 'lumatess_foreground.png'
    foreground.parent.mkdir(parents=True, exist_ok=True)
    layer.save(foreground)


def private_inputs(work):
    from automation.project import project
    return project(work,sys.modules[__name__])


def arguments(argv=None):
    ap=argparse.ArgumentParser(allow_abbrev=False)
    ap.add_argument('--out',required=True,type=Path)
    ap.add_argument('--automation',action='store_true',help='private offline instrumentation only, never a release')
    return ap.parse_args(argv)


def main():
    args=arguments()
    stem = artifact_stem(APP/'package.json', HERE/'AndroidManifest.xml')
    out=args.out.resolve();out.mkdir(exist_ok=True,parents=True)
    sdk=Path(os.environ.get('ANDROID_HOME') or os.environ.get('ANDROID_SDK_ROOT') or Path(os.environ['LOCALAPPDATA'])/'Android/Sdk');tools=sdk/'build-tools/36.0.0';jar=sdk/'platforms/android-35/android.jar';jdk=Path(shutil.which('javac')).parent;win=os.name=='nt';exe='.exe' if win else '';java=jdk/('java'+exe);key=Path.home()/'.android/debug.keystore';assert key.is_file(),'Standard Android development keystore is required, not a release key';run=lambda *a:subprocess.run([str(x) for x in a],check=True)
    with tempfile.TemporaryDirectory(dir=out) as d:
        d = Path(d)
        g = d / 'assets/gallery'
        if args.automation:
            manifest, sources=private_inputs(d)
            stem+='-QA-OFFLINE'
        else:
            manifest=HERE/'AndroidManifest.xml'
            stage_inputs(g.parent)
            sources=java_sources()
        stage_launcher_icon(d / 'res')
        aapt = tools / ('aapt2' + exe)
        run(aapt, 'compile', '--dir', d / 'res', '-o', d / 'res.zip')
        run(aapt, 'link', '-o', d / 'app.apk', '-I', jar, '--manifest', manifest, '-A', g.parent, d / 'res.zip')
        classes=d/'classes';classes.mkdir();run(jdk/('javac'+exe),'--release','8','-encoding','UTF-8','-classpath',jar,'-d',classes,*sources);classesjar=d/'classes.jar';
        with zipfile.ZipFile(classesjar,'w') as z:
            for f in sorted(classes.rglob('*.class')):z.write(f,f.relative_to(classes).as_posix())
        dex=d/'dex';dex.mkdir();run(java,'-cp',tools/'lib/d8.jar','com.android.tools.r8.D8','--min-api','28','--lib',jar,'--output',dex,classesjar)
        # Re-emit consistent local and central headers before aligning. Preserve each resource's storage method.
        with zipfile.ZipFile(d/'app.apk') as src, zipfile.ZipFile(d/'merged.apk','w') as z:
            for entry in src.infolist():z.writestr(entry.filename,src.read(entry),compress_type=entry.compress_type)
            z.write(dex/'classes.dex','classes.dex',compress_type=zipfile.ZIP_DEFLATED)
        (d/'merged.apk').replace(d/'app.apk')
        run(tools/('zipalign'+exe),'-f','4',d/'app.apk',d/'aligned.apk')
        studio_assets.DIST_POLICY['verify_download'](d/'aligned.apk', studio_assets.release_version())
        apk = d / (stem + '.apk')
        run(java,'-jar',tools/'lib/apksigner.jar','sign','--ks',key,'--ks-key-alias','androiddebugkey','--ks-pass','pass:android','--v4-signing-enabled','false','--out',apk,d/'aligned.apk')
        run(java,'-jar',tools/'lib/apksigner.jar','verify','--verbose','--print-certs',apk)
        run(tools/('zipalign'+exe),'-c','4',apk)
        if args.automation:
            from automation.project import verify
            verify(apk)
            badging=subprocess.check_output([aapt,'dump','badging',apk],text=True)
            if not badging.startswith("package: name='local.lumatess.automation' ") or 'uses-permission' in badging or 'launchable-activity:' in badging:
                raise ValueError('Private test application identity or permissions changed')
            apk.replace(out/apk.name)
            print('PRIVATE TEST ONLY',out/apk.name,H((out/apk.name).read_bytes()))
            return
        run(sys.executable,HERE/'tests/test_apk_contract.py',apk)
        archive = transfer_zip(apk, HERE/'README.md')
        for file in (apk, archive):
            file.replace(out/file.name)
            print(file.suffix[1:].upper(), out/file.name, H((out/file.name).read_bytes()))
if __name__=='__main__':main()
