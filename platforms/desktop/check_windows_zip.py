"""Check the public layout of a finished Lumatess portable ZIP."""
import json
from pathlib import Path
import re
import sys
from zipfile import ZipFile


_NUMBER = r'(?:0|[1-9][0-9]*)'
_PRE = rf'(?:{_NUMBER}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)'
_SEMVER = re.compile(rf'({_NUMBER})\.({_NUMBER})\.({_NUMBER})(?:-{_PRE}(?:\.{_PRE})*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?')
MANIFEST = 'runtime/resources/app/package.json'


def release_version(value):
    # PE fixed versions use 16-bit fields; the checksum is the longest filename.
    if not isinstance(value, str) or len(value) + len('Lumatess--Windows-x64.zip.sha256') > 255:
        raise ValueError('Expected a filename-safe Windows release version')
    match = _SEMVER.fullmatch(value)
    if not match or any(int(n) > 65535 for n in match.groups()):
        raise ValueError('Expected a SemVer with PE-compatible core numbers')
    return value


def archive_name(version):
    return f'Lumatess-{release_version(version)}-Windows-x64.zip'


def launcher_name(version):
    return f'Lumatess-{release_version(version)}.exe'


def check(names, version):
    top = {launcher_name(version), 'README.txt'}
    files = set()
    seen = set()
    for name in names:
        path = name.removesuffix('/')
        if path.casefold() in seen:
            raise ValueError(f'Duplicate archive path: {name}')
        seen.add(path.casefold())
        parts = path.split('/')
        if name not in top and not (name.startswith('runtime/') and not any(p in ('', '.', '..') for p in parts)
                                     and '\\' not in name and ':' not in name):
            raise ValueError(f'Unexpected archive path: {name}')
        if not name.endswith('/'):
            files.add(name)
    missing = (top | {'runtime/Lumatess.exe', MANIFEST}) - files
    if missing:
        raise ValueError(f'Missing archive entries: {sorted(missing)}')


def verify(archive):
    with ZipFile(archive) as z:
        version = release_version(json.loads(z.read(MANIFEST))['version'])
        if archive.name != archive_name(version):
            raise ValueError('ZIP filename does not match embedded release version')
        check(z.namelist(), version)
        from runpy import run_path
        run_path(str(Path(__file__).resolve().parents[2]/'tools/distribution_policy.py'))['check_archive'](z, version)
        if z.testzip() is not None:
            raise ValueError('CRC verification failed')
    return version


if __name__ == '__main__':
    version = verify(Path(sys.argv[1]))
    print(f'Verified: {launcher_name(version)} and README.txt at ZIP root; all support files under runtime/.')
