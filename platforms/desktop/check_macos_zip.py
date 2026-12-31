"""Independently check archived Mach-O code pages, architectures, filesystem links and catalog files."""
import hashlib,json,plistlib,stat,struct,sys,zipfile,posixpath
from pathlib import Path

# Relative to Contents/: the 14 native paths from the pinned Electron distribution
# (with its main binary renamed) plus the first-party universal Wi-Fi addon.
_FRAMEWORK = 'Frameworks/Electron Framework.framework/Versions/A/'
EXPECTED_NATIVE = {
    'MacOS/Lumatess', 'Resources/app/platforms/desktop/mac-wifi.node',
    *(_FRAMEWORK + name for name in ('Electron Framework', 'Helpers/app_shim_loader',
      'Helpers/chrome_crashpad_handler', 'Libraries/libffmpeg.dylib', 'Libraries/libvk_swiftshader.dylib')),
    *(f'Frameworks/{name}.app/Contents/MacOS/{name}' for name in
      ('Electron Helper', 'Electron Helper (GPU)', 'Electron Helper (Plugin)', 'Electron Helper (Renderer)')),
    *(f'Frameworks/{name}.framework/Versions/A/{name}' for name in ('Mantle', 'ReactiveObjC', 'Squirrel')),
    'Frameworks/Squirrel.framework/Versions/A/Resources/ShipIt',
}

PACKAGE = Path(__file__).resolve().parents[2]/'package.json'

def check(archive):
 with zipfile.ZipFile(archive) as z:
    version=json.loads(PACKAGE.read_text())['version'];bundle=f'Lumatess-{version}.app';assert archive.name==f'Lumatess-{version}-macOS-universal.zip'
    from runpy import run_path
    run_path(str(Path(__file__).resolve().parents[2]/'tools/distribution_policy.py'))['check_archive'](z, version)
    names=set(z.namelist());assert len(names)==len(z.infolist());assert {n.split('/')[0] for n in names}=={'README.txt',bundle};assert z.testzip() is None
    native=set();pages=links=0;root=bundle+'/Contents/';info=plistlib.loads(z.read(root+'Info.plist'));assert info['CFBundleExecutable']=='Lumatess'
    for i in z.infolist():
        n=i.filename
        if stat.S_ISLNK(i.external_attr>>16):
            dest=posixpath.normpath(posixpath.join(posixpath.dirname(n),z.read(i).decode()))
            for depth in range(16):
                parts=dest.split('/');assert parts[0]==bundle;alias=next((v for j in range(1,len(parts)+1) if (v:='/'.join(parts[:j])) in names and stat.S_ISLNK(z.getinfo(v).external_attr>>16)),None)
                if not alias:break
                dest=posixpath.normpath(posixpath.join(posixpath.dirname(alias),z.read(alias).decode(),dest[len(alias):].lstrip('/')))
            assert not alias and (dest in names or any(x.startswith(dest+'/') for x in names)),(n,dest);links+=1
        with z.open(i) as f:magic=f.read(4)
        if magic!=b'\xca\xfe\xba\xbe':continue
        raw=z.read(i);assert struct.unpack_from('>I',raw,4)[0]==2;native.add(n);arches=set()
        for k in range(2):
            cpu,_,o,s,_=struct.unpack_from('>IIIII',raw,8+20*k);arches.add(cpu);b=memoryview(raw)[o:o+s];assert len(b)==s and struct.unpack_from('<I',b,4)[0]==cpu;cursor=32;sig=None
            for j in range(struct.unpack_from('<I',b,16)[0]):
                cmd,size=struct.unpack_from('<II',b,cursor);assert size>=8
                if cmd==0x1d:off,ln=struct.unpack_from('<II',b,cursor+8);sig=b[off:off+ln]
                cursor+=size
            assert sig is not None and struct.unpack_from('>I',sig)[0]==0xfade0cc0
            cds=[struct.unpack_from('>II',sig,12+j*8) for j in range(struct.unpack_from('>I',sig,8)[0])];cd=sig[next(off for typ,off in cds if typ==0):];magic,length,version,flags,hashOff,ident,ns,nc,limit=struct.unpack_from('>9I',cd);hs,ht,_,exp=struct.unpack_from('4B',cd,36);assert magic==0xfade0c02 and flags&2 and ht==2 and hs==32;page=1<<exp;assert nc==(limit+page-1)//page
            for j in range(nc):assert hashlib.sha256(b[j*page:min((j+1)*page,limit)]).digest()==cd[hashOff+j*hs:hashOff+(j+1)*hs];pages+=1
        assert arches=={0x0100000c,0x01000007}
    expected={root+name for name in EXPECTED_NATIVE}
    assert native==expected, (sorted(expected-native), sorted(native-expected))
    assert links>0
    res=root+'Resources/app/app/resources/factory-pack/';rows=json.loads(z.read(res+'manifest.json'))['animations'];assert len(rows)==138
    for a in rows:
        for k in ('original','poster','motion'):
            if a.get(k):b=z.read(res+a[k]);expected=a.get(k+'Sha256');assert not expected or hashlib.sha256(b).hexdigest()==expected
    print(json.dumps(dict(sha256=hashlib.sha256(archive.read_bytes()).hexdigest(),bytes=archive.stat().st_size,universal_macho=len(native),signed_code_pages=pages,symlinks=links,factory_entries=len(rows),minimum_macos=info['LSMinimumSystemVersion'])))
if __name__=='__main__':check(Path(sys.argv[1]))
