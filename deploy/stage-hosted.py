"""Validate the selected public Web runtime before the final image layer."""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
from distribution_policy import private_marker


def stage(src, dest):
    if (dest / 'app').exists():
        raise ValueError('Require empty runtime directory')
    for base in ('app/src', 'app/public'):
        for item in sorted((src / base).rglob('*')):
            if not item.is_file():
                continue
            rel = item.relative_to(src)
            data = item.read_bytes()
            if item.is_symlink() or private_marker(rel.as_posix().encode()) or private_marker(data):
                raise ValueError(f'Invalid distribution input: {rel}')
            target = dest / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)


if __name__ == '__main__':
    stage(*map(Path, sys.argv[1:]))
