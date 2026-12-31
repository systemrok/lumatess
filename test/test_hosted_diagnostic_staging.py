"""Exercise the Docker source projection only: no builders, installs, or networking."""
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class HostedStaging(unittest.TestCase):
    def test_public_runtime_layout(self):
        recipe = (ROOT/'deploy/Dockerfile').read_text()
        self.assertIn('COPY --from=policy /out/app/src/ ./app/src/', recipe)
        self.assertIn('COPY --from=policy /out/app/public/ ./app/public/', recipe)
        final = recipe.split('FROM node:22-alpine')[-1]
        self.assertNotIn('COPY app/src/', final)
        self.assertNotIn('COPY app/public/', final)
        rules = (ROOT/'.dockerignore').read_text().splitlines()
        for name in ['deploy/stage-hosted.py','tools/distribution_policy.py','app/src/physical-rename.js']:
            self.assertIn('!'+name,rules)
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            (root/'package.json').write_bytes((ROOT/'package.json').read_bytes())
            subprocess.run([sys.executable,'-B',str(ROOT/'deploy/stage-hosted.py'),str(ROOT),str(root)],check=True)
            for name in ['app/src/server.js','app/public/studio.js','app/public/hosted-logs.js','app/public/local-logs.js']:
                self.assertEqual((root/name).read_bytes(), (ROOT/name).read_bytes())
            subprocess.run(['node','--input-type=module','-e',"import('./app/src/server.js').then(m=>m.createStudioServer())"],cwd=root,check=True)


if __name__ == '__main__':
    unittest.main()
