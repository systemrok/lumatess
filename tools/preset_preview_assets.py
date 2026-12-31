"""Build-time allowlist for the approved Clock/Music artwork (never a directory glob)."""
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
raw = (ROOT / 'tools/preset-previews.json').read_bytes()
if hashlib.sha256(raw).hexdigest() != 'ed0dc3d5f92a76e1f8822e0f71cdfebf58ff611742ad9cb4574c45719e2c2565':
    raise ValueError('Preview inventory differs from the approved snapshot')
PREVIEWS = {'preset-previews/' + name: digest for name, digest in json.loads(raw).items()}

def verified_preview(name):
    data = (ROOT / 'app/public' / name).read_bytes()
    if hashlib.sha256(data).hexdigest() != PREVIEWS[name]:
        raise ValueError('Preview integrity: ' + name)
    return data
