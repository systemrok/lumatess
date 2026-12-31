"""Offline AP protocol check. No Android device, LAN, credentials or production overrides."""
import os, shutil, subprocess, sys, tempfile
from pathlib import Path
HERE=Path(__file__).resolve().parent
SRC=HERE.parent/'src/local/lumatess/preview'
with tempfile.TemporaryDirectory() as out:
    impl=SRC/'ApProvision.java'
    proof=SRC/'ApLinkProof.java'
    assert proof.exists(), 'No offline-testable Android link policy'
    assert impl.exists(), 'Android AP transport is missing'
    subprocess.run([shutil.which('javac'),'--release','8','-Xlint:-options','-encoding','UTF-8','-d',out,str(impl),str(proof),str(SRC/'SetupLog.java'),str(SRC/'SmartEncoding.java'),str(SRC/'TittleStatus.java'),str(SRC/'ApNetworkCheck.java'),str(HERE/'ApNetworkCheckTest.java'),str(HERE/'ApProvisionTest.java'),str(HERE/'ApLinkProofTest.java')],check=True)
    for name in ('ApLinkProofTest','ApNetworkCheckTest','ApProvisionTest'):
        subprocess.run([shutil.which('java'),'-ea','-cp',out,'local.lumatess.preview.'+name],check=True,timeout=30)
    if "--slow" in sys.argv[1:]:
        subprocess.run([shutil.which("java"),"-ea","-cp",out,"local.lumatess.preview.ApProvisionTest","--slow"],check=True,timeout=85)
