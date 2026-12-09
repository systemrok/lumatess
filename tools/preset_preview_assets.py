"""Build-time allowlist for the approved Clock/Music artwork (never a directory glob)."""
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
raw = (ROOT / 'tools/preset-previews.json').read_bytes()
if hashlib.sha256(raw).hexdigest() != '6ae7bc10f790a26c4b815a3a1f7f2f06daa4d4fd0227839757e0c082783e20a8':
    raise ValueError('Preview inventory differs from the approved snapshot')
PREVIEWS = {'preset-previews/' + name: digest for name, digest in json.loads(raw).items()}

def verified_preview(name):
    data = (ROOT / 'app/public' / name).read_bytes()
    if hashlib.sha256(data).hexdigest() != PREVIEWS[name]:
        raise ValueError('Preview integrity: ' + name)
    return data
