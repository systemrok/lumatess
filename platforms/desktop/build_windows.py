"""Build the standalone Windows x64 ZIP; no npm install or private runtime data."""
import argparse, hashlib, json, os, pathlib, shutil, subprocess, urllib.request, zipfile, tempfile
from runpy import run_path
from check_windows_zip import archive_name, check, launcher_name, release_version
ROOT=pathlib.Path(__file__).resolve().parents[2]
DIST_POLICY = run_path(str(ROOT/'tools/distribution_policy.py'))
VER='45.6.1'
ELECTRON=f'electron-v{VER}-win32-x64.zip'
ASSETS={ELECTRON:(f'https://github.com/electron/electron/releases/download/v{VER}/{ELECTRON}','e7677a96d51a3c6f4eb6b3d9fc68600f50720e31b9d9ce2f5afab1bbe091348d'),
        'rcedit-x64.exe':('https://github.com/electron/rcedit/releases/download/v2.0.0/rcedit-x64.exe','3e7801db1a5edbec91b49a24a094aad776cb4515488ea5a4ca2289c400eade2a')}
def digest(p):
    h=hashlib.sha256()
    with p.open('rb') as f:
        for block in iter(lambda:f.read(1048576),b''):h.update(block)
    return h.hexdigest()
def acquire(cache,name):
    p=cache/name;url,expected=ASSETS[name]
    if not p.exists():
        with urllib.request.urlopen(url,timeout=90) as response,p.open('xb') as f:shutil.copyfileobj(response,f)
    if digest(p)!=expected:raise ValueError(f'Hash mismatch: {p}')
    return p

def write_checksum(bundle):
    checksum=bundle.with_suffix('.zip.sha256')
    checksum.write_text(digest(bundle)+'  '+bundle.name+'\n',encoding='ascii',newline='\n')
    return checksum



def copy_runtime_source(name, target, version):
    source = ROOT/name
    if source.suffix in ('.js', '.cjs'):
        target.write_bytes(DIST_POLICY['desktop_script'](source.name, source.read_bytes()))
    else:
        shutil.copyfile(source, target)


def common_sources():
    files=['LICENSE','platforms/desktop/main.cjs','platforms/desktop/smart-visit.cjs','platforms/desktop/lumatess.ico','app/resources/factory-pack/NOTICE.txt','app/resources/factory-pack/manifest.json','app/resources/studio-build/program-2.10.bin','app/resources/studio-build/renderer-2.10.bin']
    files+=['app/src/'+n+'.js' for n in 'server lan-adapters physical-rename rc-device rc-static rc-saved shape-plan studio-build studio-clock-session studio-device-play studio-library studio-model studio-mode-trial studio-neighbor studio-settings studio-slots tittle-protocol'.split()]
    files+=['app/public/'+n for n in 'studio.html studio.css studio-factory.css studio.js local-logs.js platform-help.js platform-guide-content.js scene-engine.js bloom-cube.js studio-preview.js studio-control.js studio-device.js studio-settings.js studio-factory.js studio-play.js voxel-expression.js lumatess-mark.svg factory-cube-outline.svg'.split()]
    for a in json.loads((ROOT/'app/resources/factory-pack/manifest.json').read_text(encoding='utf8'))['animations']:
        i=a['id'];assert type(i) is int and i>0
        for k,allowed in [('original',[f'originals/{i}.bin',f'originals/{i}.frames.json']),('poster',[f'previews/{i}.webp']),('motion',[f'previews/{i}-excerpt.webp'])]:
            if a.get(k):
                if a[k] not in allowed:raise ValueError(a[k])
                files.append('app/resources/factory-pack/'+a[k])
    files.extend(['app/src/setup-ap.js','app/src/setup-ap-completion.js','app/src/setup-home-find.js','app/src/setup-smart.js','app/src/setup-smart-completion.js','app/src/setup-mac.js','app/src/setup-wlan.cs','app/src/setup-session.js','app/src/setup-handoff.js','app/src/studio-esptouch.js','app/public/setup-wizard.js','app/public/mode-log-fields.js','app/public/studio-originals.js'])
    files.extend(['app/src/network-log.js','app/src/hosted-log.js','app/src/studio-weather.js','app/src/weather-directory.js','app/public/studio-weather.js','app/resources/weather/cities.idx','app/resources/weather/README.md'])
    files.extend(['app/public/setup-waterfall.js','app/public/studio-completion.js'])
    files.extend('app/public/setup/'+color+'.webp' for color in ('white','yellow','blue','orange','purple'))
    originals='app/resources/originals/'
    files.append(originals+'manifest.json')
    expected='magnetic-sand spiral-comet prism-tide neon-relay snow-globe-at-midnight pocket-loom lighthouse-keeper droplight'.split()
    catalog=json.loads((ROOT/originals/'manifest.json').read_text(encoding='utf8'))['animations']
    if [r['slug'] for r in catalog]!=expected:raise ValueError('Unexpected Originals catalog')
    for row in catalog:
        folder=originals+row['slug']+'/'
        for name,field in [('animation.bin','sha256'),('poster.webp','posterSha256'),('motion.webp','motionSha256')]:
            p=folder+name
            if digest(ROOT/p)!=row[field]:raise ValueError(f'Originals integrity: {p}')
            files.append(p)
        if row['slug']=='pocket-loom':files.append(folder+'source.scene')
    from runpy import run_path
    media = run_path(str(ROOT/'tools/preset_preview_assets.py'))
    for name in media['PREVIEWS']:
        media['verified_preview'](name)
        files.append('app/public/'+name)
    return files

def sources():
    files=common_sources()
    # Private candidate: only the exact catalog and its digest-pinned records.
    manifest='app/resources/mode-pack/manifest.json'
    if digest(ROOT/manifest)!='a829937272b253d70cbc37f9226e6e67329d5e86f7aaafdcdd0078399894de63':raise ValueError('Mode preset manifest mismatch')
    files.append(manifest)
    for row in json.loads((ROOT/manifest).read_bytes())['presets']:
        name=f"app/resources/mode-pack/records/{row['id']}/binaryByte.stored"
        if (ROOT/name).stat().st_size!=row['size'] or digest(ROOT/name)!=row['sha256']:raise ValueError('Mode data mismatch: '+name)
        files.append(name)
    return files

NODE_PINS={
    'node_api.h':'d14db85d16f182045c42745a6e44b96e932dfe6e3bfcaac7a1096fae8412c579',
    'node_api_types.h':'8d5d854088d5725fec9775510e0aeeeb790a41ad083c49bb721d950b86e6bd61',
    'js_native_api.h':'048b4efdcd823f30afd323d61c8aba5be285077f9d790feb52a6fa6382df2541',
    'js_native_api_types.h':'0410c31e227f81e2981363c4d543f4832ac3df785343ec64cee621742ff8a034',
    'LICENSE':'1474fea5eff88dc92763acca3ca1f54b51fa153be1529eae74ace35957aea9ce',
}

def wifi_addon(tmp,app):
    vendor=ROOT/'platforms/desktop/vendor/node-api-v22.14.0'
    for name,expected in NODE_PINS.items():
        if digest(vendor/name)!=expected:raise ValueError('Node-API header or notice mismatch: '+name)
    target=app/'platforms/desktop/win-wifi.node'
    cmd=pathlib.Path(tmp)/'wifi.cmd'
    cmd.write_text('@echo off\ncall "%VCENV%" >nul || exit /b 1\n'
                   'cl /nologo /std:c++17 /permissive- /EHsc /W4 /WX /O2 /MT /LD /DNAPI_VERSION=8 '
                   '/I"%WIFI_INCLUDE%" "%WIFI_SRC%" /link /MACHINE:X64 /OUT:"%WIFI_BIN%" windowsapp.lib\n',encoding='ascii')
    env=dict(os.environ,VCENV=vcvars(),WIFI_INCLUDE=str(vendor),WIFI_SRC=str(ROOT/'platforms/desktop/win-wifi.cpp'),WIFI_BIN=str(target))
    subprocess.run([os.environ['ComSpec'],'/d','/c','wifi.cmd'],cwd=tmp,env=env,check=True)
    if not target.is_file() or not target.stat().st_size:raise ValueError('Missing Windows Wi-Fi module')
    shutil.copyfile(vendor/'LICENSE',target.with_name('node-api-LICENSE.txt'))

def vcvars():
    vswhere=pathlib.Path(os.environ['ProgramFiles(x86)'])/'Microsoft Visual Studio/Installer/vswhere.exe'
    vs=subprocess.check_output([str(vswhere),'-latest','-products','*','-requires','Microsoft.VisualStudio.Component.VC.Tools.x86.x64','-property','installationPath','-utf8'],encoding='utf8').strip()
    if not vs:raise RuntimeError('Install Visual Studio C++ x64 build tools and Windows SDK.')
    return str(pathlib.Path(vs)/'VC/Auxiliary/Build/vcvars64.bat')

def launcher(tmp, path):
    env=dict(os.environ,VCENV=vcvars(),LAUNCH_SRC=str(ROOT/'platforms/desktop/launcher.cpp'),LAUNCH_EXE=str(path))
    cmd=pathlib.Path(tmp)/'compile.cmd'
    cmd.write_text('@echo off\ncall "%VCENV%" >nul || exit /b 1\ncl /nologo /std:c++17 /EHsc /W4 /WX /O2 /MT "%LAUNCH_SRC%" /link /SUBSYSTEM:WINDOWS /MACHINE:X64 /OUT:"%LAUNCH_EXE%" user32.lib\n',encoding='ascii')
    subprocess.run([os.environ['ComSpec'],'/d','/c','compile.cmd'],cwd=tmp,env=env,check=True)

def brand(rc, exe, version):
    # Fixed PE fields are numeric; Explorer's display strings retain the complete SemVer.
    core = version.split('+', 1)[0].split('-', 1)[0] + '.0'
    args = [str(rc), str(exe), '--set-icon', str(ROOT/'platforms/desktop/lumatess.ico'),
            '--set-file-version', core, '--set-product-version', core]
    strings = {'ProductName':'Lumatess', 'FileDescription':'Lumatess', 'CompanyName':'Lumatess',
               'OriginalFilename':exe.name, 'InternalName':'Lumatess', 'LegalCopyright':'See bundled licenses',
               'ProductVersion':version, 'FileVersion':version}
    for k, v in strings.items():
        args.extend(['--set-version-string', k, v])
    subprocess.run(args, check=True)

def runtime_manifest(package):
    version=release_version(package.get('version'))
    number=package.get('buildNumber')
    if type(number) is not int or not 1 <= number <= 9999:raise ValueError('Invalid build number')
    return dict(name='lumatess',productName='Lumatess',version=version,buildNumber=number,type='module',main='platforms/desktop/main.cjs')

def main():
    arg=argparse.ArgumentParser();arg.add_argument('--cache',type=pathlib.Path,required=True);arg.add_argument('--out',type=pathlib.Path,required=True);args=arg.parse_args()
    manifest=runtime_manifest(json.loads((ROOT/'package.json').read_bytes()));version=manifest['version']
    cache=args.cache.resolve();cache.mkdir(parents=True,exist_ok=True);runtime=acquire(cache,ELECTRON);rc=acquire(cache,'rcedit-x64.exe');out=args.out.resolve();out.mkdir(parents=True,exist_ok=True)
    bundle=out/archive_name(version);checksum=bundle.with_suffix('.zip.sha256')
    if bundle.exists() or checksum.exists():raise FileExistsError('Use a new output directory.')
    with tempfile.TemporaryDirectory(dir=cache) as tmp:
        root=pathlib.Path(tmp)/'bundle';dist=root/'runtime';dist.mkdir(parents=True)
        with zipfile.ZipFile(runtime) as z:z.extractall(dist)
        exe=dist/'Lumatess.exe';(dist/'electron.exe').rename(exe);(dist/'resources/default_app.asar').unlink(missing_ok=True)
        brand(rc,exe,version);app=dist/'resources/app'
        entry=root/launcher_name(version);launcher(tmp,entry);brand(rc,entry,version)
        for item in sources():
            dst=app/item;dst.parent.mkdir(parents=True,exist_ok=True);copy_runtime_source(item, dst, version)
        wifi_addon(tmp,app)
        (app/'package.json').write_text(json.dumps(manifest),encoding='utf8')
        readme=(ROOT/'platforms/desktop/WINDOWS.md').read_text(encoding='utf8').replace('<version>',version)
        (root/'README.txt').write_text(readme,encoding='utf8')
        files=sorted(f for f in root.rglob('*') if f.is_file());check([f.relative_to(root).as_posix() for f in files],version)
        with zipfile.ZipFile(bundle,'x',zipfile.ZIP_DEFLATED,compresslevel=5) as z:
            for f in files:z.write(f,f.relative_to(root))
    DIST_POLICY['verify_download'](bundle, version)
    print(write_checksum(bundle).read_text(encoding='ascii'),end='')
if __name__=='__main__':main()
