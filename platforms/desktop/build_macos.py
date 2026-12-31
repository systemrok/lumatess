"""Build a Universal Lumatess.app on macOS. No Apple account needed.
Stage on any host: python platforms/desktop/build_macos.py stage NEW_DIR
Build on macOS with Apple's Command Line Tools: python build_macos.py build STAGE CACHE NEW_OUT
CACHE contains both pinned Electron release ZIPs. No host Node installation or header download.
"""
from pathlib import Path
import re, argparse, hashlib, json, os, plistlib, shutil, stat, struct, subprocess, sys, tempfile, zipfile

VERSION='45.6.1'
DIGESTS={'x64':'038b5d278513e9044f99d6848cb6fbe1fdf86665fc6ac620e4f08e8956130352','arm64':'dc75a922132e76691ab5fbbbd35c57faf0f584752ceb047cdb1cd207b3711eec'}
CPUS=(0x01000007,0x0100000c)
THIN=b'\xcf\xfa\xed\xfe'
MAC_ENTRY='platforms/desktop/main-mac.cjs'
WIFI_MODULE='platforms/desktop/mac-wifi.node'
WIFI_IN_BUNDLE='Contents/Resources/app/'+WIFI_MODULE
NODE_VENDOR='platforms/desktop/vendor/node-api-v22.14.0'
NODE_PINS={
    'node_api.h':'d14db85d16f182045c42745a6e44b96e932dfe6e3bfcaac7a1096fae8412c579',
    'node_api_types.h':'8d5d854088d5725fec9775510e0aeeeb790a41ad083c49bb721d950b86e6bd61',
    'js_native_api.h':'048b4efdcd823f30afd323d61c8aba5be285077f9d790feb52a6fa6382df2541',
    'js_native_api_types.h':'0410c31e227f81e2981363c4d543f4832ac3df785343ec64cee621742ff8a034',
    'LICENSE':'1474fea5eff88dc92763acca3ca1f54b51fa153be1529eae74ace35957aea9ce',
}

def require(b,msg):
    if not b: raise ValueError(msg)

def digest(p):
    h=hashlib.sha256()
    with p.open('rb') as f:
        for chunk in iter(lambda:f.read(1<<20),b''):h.update(chunk)
    return h.hexdigest()

def app_version(package):
    value=json.loads(package.read_text(encoding='utf8'))['version']
    if not re.fullmatch(r'(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-rc\.[1-9][0-9]*|-beta\.[1-9][0-9]*(?:\.(?:rc\.)?[1-9][0-9]*)?)?',value):
        raise ValueError('Invalid Lumatess release version')
    return value


def app_info(info,version,build_number):
    require(type(build_number) is int and 1 <= build_number <= 9999, 'Invalid macOS build number')
    purpose='With your permission, Lumatess reads the current Wi-Fi access point for setup autofill. It does not request your coordinates.'
    info.update(CFBundleExecutable='Lumatess',CFBundleDisplayName='Lumatess',CFBundleName='Lumatess',CFBundleIconFile='lumatess.icns',CFBundleIdentifier='com.systemrok.lumatess',CFBundleVersion=str(build_number),CFBundleShortVersionString=version.split('-')[0],LSApplicationCategoryType='public.app-category.entertainment',NSLocalNetworkUsageDescription='Lumatess uses your local network to discover and control your Tittle light.',NSLocationUsageDescription=purpose,NSLocationWhenInUseUsageDescription=purpose)
    info.pop('ElectronAsarIntegrity',None)
    return info

def stage_layout(shared):
    layout={'app/'+n:n for n in [*shared,MAC_ENTRY]}
    layout['native/mac-wifi.m']='platforms/desktop/mac-wifi.m'
    layout.update({'native/node-api/'+n:NODE_VENDOR+'/'+n for n in NODE_PINS})
    return layout

def validate_native_inputs(manifest):
    expected={'native/node-api/'+n:h for n,h in NODE_PINS.items()}
    require({k for k in manifest if k.startswith('native/')}==set(expected)|{'native/mac-wifi.m'},
            'missing or unexpected native build input')
    require(all(manifest[k]==v for k,v in expected.items()),'Node-API header/license SHA-256 mismatch')
    require('app/'+WIFI_MODULE not in manifest,'unexpected staged Wi-Fi addon')

def write_icon(output):
    from PIL import Image
    # Render Retina sizes from the full master, not the 256 px Windows icon.
    with Image.open(Path(__file__).resolve().parents[1] / 'lumatess.png') as icon:
        icon.save(output, format='ICNS')


def stage(dst):
    from build_windows import ROOT, sources, copy_runtime_source
    version = app_version(ROOT/'package.json')
    dst.mkdir(parents=True,exist_ok=False); app=dst/'app'
    for target,source in stage_layout(sources()).items():
        p=dst/target;p.parent.mkdir(parents=True,exist_ok=True);copy_runtime_source(source, p, version)
    (app/'package.json').write_text(json.dumps(dict(name='lumatess',productName='Lumatess',version=version,buildNumber=json.loads((ROOT/'package.json').read_bytes())['buildNumber'],type='module',main=MAC_ENTRY)),encoding='utf8')
    write_icon(dst/'lumatess.icns')
    legal=(ROOT/'platforms/desktop/WINDOWS.md').read_text(encoding='utf8').split('## Licenses',1)[1].split('## Rebuild on Windows',1)[0]
    (dst/'README.txt').write_text((ROOT/'platforms/desktop/MAC.md').read_text(encoding='utf8')+'\n## Licenses'+legal,encoding='utf8')
    manifest={p.relative_to(dst).as_posix():digest(p) for p in dst.rglob('*') if p.is_file()}
    validate_native_inputs(manifest)
    (dst/'manifest.json').write_text(json.dumps(manifest,sort_keys=True),encoding='utf8')

def combine(blobs):
    pos=8+20*2; records=[];chunks=[]
    for cpu,b in zip(CPUS,blobs,strict=True):
        require(b[:4]==THIN,'unexpected Mach-O magic');c,sub=struct.unpack_from('<II',b,4);require(c==cpu,'unexpected input architecture');offset=(pos+16383)&~16383
        records.append(struct.pack('>IIIII',c,sub,offset,len(b),14));chunks.extend([bytes(offset-pos),b]);pos=offset+len(b)
    return b''.join([struct.pack('>II',0xcafebabe,2),*records,*chunks])

def require_build_host(host):
    require(host=='darwin','Building the CoreWLAN addon requires macOS; staging is supported on any host.')

def wifi_compile_command(stage,app):
    return ['/usr/bin/xcrun','--sdk','macosx','clang','-arch','x86_64','-arch','arm64',
            '-mmacosx-version-min=13.0','-fobjc-arc','-bundle','-undefined','dynamic_lookup',
            '-DNAPI_VERSION=8','-I',str(stage/'native/node-api'),str(stage/'native/mac-wifi.m'),
            '-framework','Foundation','-framework','CoreWLAN','-framework','CoreLocation',
            '-framework','SystemConfiguration','-framework','IOKit',
            '-o',str(app/WIFI_IN_BUNDLE)]

def signing_order(app,code,nested):
    require(app/WIFI_IN_BUNDLE in code,'Wi-Fi addon missing from signing inventory')
    mains={app/'Contents/MacOS/Lumatess'}|{p/'Contents/MacOS'/p.stem if p.suffix=='.app' else p/'Versions/A'/p.stem for p in nested}
    return [p for p in code if p not in mains]+sorted(nested,key=lambda p:-len(p.parts))+[app]

def check_zip_members(names,bundle):
    require({n.split('/')[0] for n in names}=={bundle,'README.txt'},'bad ZIP roots')
    require(names.count(bundle+'/'+WIFI_IN_BUNDLE)==1,'missing or duplicate Wi-Fi addon in ZIP')

def validate_universal(data,*,addon=False):
    require(len(data)>=48 and struct.unpack_from('>II',data)==(0xcafebabe,2),'expected a two-slice Mach-O')
    seen=set()
    for i in range(2):
        cpu,_,off,size,_=struct.unpack_from('>IIIII',data,8+20*i)
        require(cpu in CPUS and cpu not in seen,'wrong Mach-O architectures')
        seen.add(cpu)
        require(off>=48 and size>=32 and off+size<=len(data) and data[off:off+4]==THIN,'invalid Mach-O slice')
        inner_cpu,_,kind,count,cmdsize=struct.unpack_from('<IIIII',data,off+4)
        require(inner_cpu==cpu and (not addon or kind==8),'wrong Mach-O architecture or addon type')  # MH_BUNDLE
        cursor=off+32; end=cursor+cmdsize; signed=False
        require(end<=off+size,'invalid Mach-O command table')
        for _ in range(count):
            require(cursor+8<=end,'truncated Mach-O command')
            cmd,length=struct.unpack_from('<II',data,cursor)
            require(length>=8 and cursor+length<=end,'invalid Mach-O command')
            if cmd==0x1d:  # LC_CODE_SIGNATURE; codesign verifies the actual signature
                require(length==16 and not signed,'invalid signature command')
                sigoff,sigsize=struct.unpack_from('<II',data,cursor+8)
                require(sigoff>=32+cmdsize and sigsize>0 and sigoff+sigsize<=size,'invalid signature extent')
                signed=True
            cursor+=length
        require(cursor==end and signed,'incomplete or unsigned Mach-O architecture')

def build(stage,cache,out):
    require_build_host(sys.platform)  # before touching stage, cache or output
    require(not any(p.is_symlink() for p in stage.rglob('*')),'unexpected symlink in staged inputs')
    expected=json.loads((stage/'manifest.json').read_text());actual={p.relative_to(stage).as_posix():digest(p) for p in stage.rglob('*') if p.is_file() and p!=stage/'manifest.json'};require(actual==expected,'staged payload changed')
    validate_native_inputs(actual)
    files=[cache/f'electron-v{VERSION}-darwin-{a}.zip' for a in DIGESTS];require(all(digest(p)==v for p,v in zip(files,DIGESTS.values())),'upstream SHA-256 mismatch');out.mkdir(parents=True,exist_ok=False)
    with tempfile.TemporaryDirectory(dir=out) as tmp,zipfile.ZipFile(files[0]) as x,zipfile.ZipFile(files[1]) as y:
        version=app_version(stage/'app/package.json'); bundle=f'Lumatess-{version}.app';root=Path(tmp);app=root/bundle;cont=app/'Contents';res=cont/'Resources';rootname='Electron.app/'; both=set(x.namelist())&set(y.namelist()); unique=set(x.namelist())^set(y.namelist());prefix=rootname+'Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/v8_context_snapshot.'
        require(unique=={prefix+'arm64.bin',prefix+'x86_64.bin'},'unrecognized architecture-only resources');code=[]
        for n in sorted(both|unique):
            if not n.startswith(rootname) or n.endswith('/'):continue
            zi=x if n in x.NameToInfo else y; info=zi.getinfo(n);mode=info.external_attr>>16;p=app/n[len(rootname):];p.parent.mkdir(parents=True,exist_ok=True);data=zi.read(n)
            if n in both:
                other=y.read(n)
                if data.startswith(THIN):data=combine((data,other));code.append(p)
                else:require(data==other,'non-code resource mismatch '+n)
            if stat.S_ISLNK(mode):p.symlink_to(data.decode());continue
            p.write_bytes(data);p.chmod(stat.S_IMODE(mode))
        require(len(code)>0,'empty Mach-O inventory');old=cont/'MacOS/Electron';exe=cont/'MacOS/Lumatess';old.rename(exe);code[code.index(old)]=exe
        plist=cont/'Info.plist';plist.write_bytes(plistlib.dumps(app_info(plistlib.loads(plist.read_bytes()),version,json.loads((stage/'app/package.json').read_bytes())['buildNumber'])));(res/'default_app.asar').unlink();shutil.copytree(stage/'app',res/'app');shutil.copyfile(stage/'lumatess.icns',res/'lumatess.icns');shutil.copyfile(stage/'README.txt',root/'README.txt')
        for n in ['LICENSE','LICENSES.chromium.html']:(res/('electron-'+n)).write_bytes(x.read(n))
        for helper in (cont/'Frameworks').glob('Electron Helper*.app'):
            hp=helper/'Contents/Info.plist';hi=plistlib.loads(hp.read_bytes());require((helper/'Contents/MacOS'/helper.stem).is_file(),'missing helper');hi.update(CFBundleExecutable=helper.stem,CFBundleIdentifier='com.systemrok.lumatess.helper'+('' if helper.stem=='Electron Helper' else '.'+helper.stem.split('(')[1].rstrip(')').lower()));hp.write_bytes(plistlib.dumps(hi))
        addon=app/WIFI_IN_BUNDLE
        require(not os.path.lexists(addon),'Wi-Fi addon destination already exists')
        subprocess.run(wifi_compile_command(stage.resolve(),app.resolve()),check=True,env={'PATH':'/usr/bin:/bin'})
        code.append(addon)
        shutil.copyfile(stage/'native/node-api/LICENSE',res/'node-api-LICENSE.txt')
        nested=[p for p in (cont/'Frameworks').rglob('*') if not p.is_symlink() and p.suffix in {'.app','.framework'}]
        for p in signing_order(app,code,nested):
            subprocess.run(['/usr/bin/codesign','--force','--sign','-','--timestamp=none',str(p)],check=True)
        # Code in Resources is sealed as data by the outer signature; verify the leaf itself too.
        subprocess.run(['/usr/bin/codesign','--verify','--strict','--all-architectures',str(addon)],check=True)
        subprocess.run(['/usr/bin/codesign','--verify','--deep','--strict','--all-architectures',str(app)],check=True)
        for p in code:
            try:validate_universal(p.read_bytes(),addon=(p==addon))
            except ValueError as e:raise ValueError(f'{p}: {e}') from e
        path=out/f'Lumatess-{version}-macOS-universal.zip'
        with zipfile.ZipFile(path,'x',zipfile.ZIP_DEFLATED,compresslevel=5) as z:
            for p in sorted(root.rglob('*')):
                n=p.relative_to(root).as_posix()
                if p.is_symlink():
                    i=zipfile.ZipInfo(n);i.create_system=3;i.external_attr=p.lstat().st_mode<<16;z.writestr(i,os.readlink(p))
                elif p.is_file():z.write(p,n)
        with zipfile.ZipFile(path) as z:
            require(z.testzip() is None,'bad ZIP');check_zip_members(z.namelist(),bundle)
        from runpy import run_path
        run_path(str(Path(__file__).resolve().parents[2]/'tools/distribution_policy.py'))['verify_download'](path, version)
        (out/'SHA256SUMS').write_text(digest(path)+'  '+path.name+'\n');print(len(code),'universal Mach-O files;', (out/'SHA256SUMS').read_text())

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);subs=parser.add_subparsers(dest='cmd',required=True);subs.add_parser('stage').add_argument('dst',type=Path);b=subs.add_parser('build');[b.add_argument(n,type=Path) for n in ('stage','cache','out')];args=parser.parse_args()
    if args.cmd=='stage':stage(args.dst)
    else:build(args.stage,args.cache,args.out)
