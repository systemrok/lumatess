"""Read-only public download boundary. Not a substitute for package/signature QA."""
import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
PRIVATE = ('.ipa', '.swift', '.mobileprovision', '.provisionprofile', '.p8', '.p12',
           '.pfx', '.key', '.pem', '.keystore', '.jks', '.cer', '.xcconfig', '.pbxproj',
           '.xcarchive', '.xcodeproj', '.xcworkspace', '.zip', '.apk')


def check_package(path, required, version):
    from runpy import run_path
    check_content = run_path(str(ROOT/'tools/distribution_policy.py'))['check_archive']
    with path.open('rb') as stream:
        digest = hashlib.file_digest(stream, 'sha256').hexdigest()
        with ZipFile(stream) as archive:
            check_content(archive, version)
            names = set()
            for entry in archive.infolist():
                member = entry.filename.rstrip('/')
                parts = member.casefold().split('/')
                if ('\\' in member or ':' in member or member in names or
                        any(p in ('', '.', '..', 'ios', 'ios-experimental', 'payload', 'xcuserdata') or
                            p.endswith(PRIVATE) for p in parts)):
                    raise ValueError(f'Unexpected or private member in {path.name}: {member!r}')
                names.add(member)
            if not required.issubset(names):
                raise ValueError(f'Wrong package layout: {path.name}')
    return digest


def verify(folder, version):
    base = 'Lumatess-' + version
    mac = base + '.app/Contents/'
    expected = {
        base+'-Android.apk': {'AndroidManifest.xml', 'classes.dex', 'assets/studio/studio.html'},
        base+'-Windows-x64.zip': {base+'.exe', 'runtime/resources/app/package.json'},
        base+'-macOS-universal.zip': {mac+'Info.plist', mac+'Resources/app/package.json'},
    }
    files = {f.name: f for f in folder.iterdir()}
    allowed = set(expected) | {name+'.sha256' for name in expected}
    if not set(expected) <= files.keys() <= allowed or any(
            not f.is_file() or f.is_symlink() for f in files.values()):
        raise ValueError('Stage exactly the three public downloads and optional .sha256 sidecars')
    results = {}
    for name, required in expected.items():
        results[name] = check_package(files[name], required, version)
        sidecar = files.get(name+'.sha256')
        if sidecar and sidecar.read_text(encoding='ascii').removesuffix('\n') != results[name]+'  '+name:
            raise ValueError(f'Invalid checksum: {name}')
    return results


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path)
    args = parser.parse_args()
    version = json.loads((ROOT/'package.json').read_bytes())['version']
    for filename, digest in verify(args.folder, version).items():
        print(digest+'  '+filename)
