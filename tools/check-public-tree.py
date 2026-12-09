"""Check the Git index, not the filesystem. Run from the checkout root before publishing."""
from pathlib import PurePosixPath
from hashlib import sha256
import json
import re
import subprocess
import sys

PRIVATE_DIRS = set('mode-pack data owner-data signing secrets .ssh .android .gradle node_modules artifacts build dist'.split())
PRIVATE_NAMES = set('binarybyte.stored saved-tittles.json studio-settings.json .netrc _netrc .npmrc local.properties key.properties id_rsa id_ed25519'.split())
PRIVATE_SUFFIXES = set('.stored .apk .aab .exe .msi .appx .msix .dmg .pkg .zip .7z .rar .tar .tgz .gz .jar .dll .so .dylib .node .class .dex .pfx .p12 .pem .key .jks .keystore .mobileprovision .log'.split())
PUBLIC_BIN = re.compile(r'app/resources/(?:factory-pack/originals/[0-9]+|originals/[a-z0-9-]+/animation|studio-build/(?:renderer|program)-2\.10)\.bin')


def private_path(path):
    parts = path.casefold().split('/')
    name = parts[-1]
    if set(parts) & PRIVATE_DIRS or any(p.endswith('.app') for p in parts):
        return True
    if name in PRIVATE_NAMES or name == '.env' or name.startswith('.env.'):
        return True
    if PurePosixPath(name).suffix == '.bin':
        return not PUBLIC_BIN.fullmatch(path)
    return PurePosixPath(name).suffix in PRIVATE_SUFFIXES and path != 'app/resources/weather/cities.gz'


PACK = 'app/resources/mode-pack/'
MANIFEST = PACK + 'manifest.json'
MANIFEST_SHA256 = '376817eecb9720cc01f5e23e06844952da93a71e06a67d98cc22756a219ee6d9'


def invalid_pack_paths(blobs):
    if not blobs:
        return set()
    def read(path):
        return subprocess.check_output(['git', 'cat-file', 'blob', blobs[path]])
    manifest = read(MANIFEST) if MANIFEST in blobs else b''
    if sha256(manifest).hexdigest() != MANIFEST_SHA256:
        return set(blobs) | {MANIFEST}
    # Only the byte-pinned manifest may authorize a record path and digest.
    expected = {PACK + f"records/{r['id']}/binaryByte.stored": r['sha256']
                for r in json.loads(manifest)['presets']}
    records = set(blobs) - {MANIFEST}
    return (records ^ set(expected)) | {p for p in records & expected.keys()
                                       if sha256(read(p)).hexdigest() != expected[p]}


PREVIEW_DIR = 'app/public/preset-previews/'
PREVIEW_MANIFEST = 'tools/preset-previews.json'
PREVIEW_PIN = '6ae7bc10f790a26c4b815a3a1f7f2f06daa4d4fd0227839757e0c082783e20a8'


def invalid_preview_paths(blobs):
    if not blobs:
        return set()
    def read(path):
        return subprocess.check_output(['git', 'cat-file', 'blob', blobs[path]])
    raw = read(PREVIEW_MANIFEST) if PREVIEW_MANIFEST in blobs else b''
    if sha256(raw).hexdigest() != PREVIEW_PIN:
        return set(blobs) | {PREVIEW_MANIFEST}
    expected = {PREVIEW_DIR + name: digest for name, digest in json.loads(raw).items()}
    actual = set(blobs) - {PREVIEW_MANIFEST}
    return (actual ^ expected.keys()) | {p for p in actual & expected.keys()
                                         if sha256(read(p)).hexdigest() != expected[p]}


def main():
    if subprocess.check_output(['git', 'rev-parse', '--show-prefix']).strip():
        sys.exit('Run the public-tree check at the repository root.')
    index = subprocess.check_output(['git', 'ls-files', '--stage', '-z'])
    if not index or not index.endswith(b'\0'):
        sys.exit('Empty or incomplete Git index.')
    entries = index[:-1].split(b'\0')
    blocked = set()
    pack_blobs = {}
    preview_blobs = {}
    for entry in entries:
        header, raw_path = entry.split(b'\t', 1)
        mode, oid, stage = header.split()
        path = raw_path.decode('utf-8', errors='strict')
        if path.startswith(PACK) and mode == b'100644' and stage == b'0':
            pack_blobs[path] = oid.decode('ascii')
        elif path.casefold().startswith(PREVIEW_DIR) or path.casefold() == PREVIEW_MANIFEST:
            if mode != b'100644' or stage != b'0': blocked.add(path)
            else: preview_blobs[path] = oid.decode('ascii')
        elif mode not in (b'100644', b'100755') or stage != b'0' or private_path(path):
            blocked.add(path)
    blocked.update(invalid_pack_paths(pack_blobs))
    blocked.update(invalid_preview_paths(preview_blobs))

    # Also catch common private-key headers under otherwise ordinary filenames.
    # List names only: never print matching lines or read local unstaged secrets.
    keys = subprocess.run(['git', 'grep', '--cached', '--no-textconv', '-a', '-l', '-z', '-E',
                           '-e', '-----BEGIN ([A-Z0-9]+ )*PRIVATE KEY-----', '--'], capture_output=True)
    if keys.returncode not in (0, 1) or keys.stderr:
        sys.exit('Could not scan indexed blobs for private-key markers.')
    blocked.update(p.decode('utf-8') for p in keys.stdout.split(b'\0') if p)
    if blocked:
        for path in sorted(blocked):
            print(f'Not public source: {ascii(path)}', file=sys.stderr)
        return 1
    print(f'Public-tree check passed ({len(entries)} indexed paths).')
    return 0


if __name__ == '__main__':
    sys.exit(main())
