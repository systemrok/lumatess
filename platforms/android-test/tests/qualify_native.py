"""Match a named signed APK's DEX to clean build inputs, then run JVM fixtures on those classes.
With --source-only, run javac and offline fixtures only (no D8, APK or network service).
A named signed APK enables DEX comparison; --server-read explicitly opts in to ONE metadata GET.
"""
import argparse,hashlib,json,os,subprocess,sys,tempfile,zipfile
from pathlib import Path
from test_apk_contract import verify,verify_mode_dex
ROOT=Path(__file__).resolve().parents[1]

def qualify(apk,server_read=None):
    if apk is None and server_read: raise ValueError('--server-read requires an explicitly named APK')
    if apk is not None:
        verify(apk);print('APK SHA-256:',hashlib.sha256(apk.read_bytes()).hexdigest(),flush=True)
    sdk=Path(os.getenv('ANDROID_HOME') or os.getenv('ANDROID_SDK_ROOT') or Path(os.environ['LOCALAPPDATA'])/'Android/Sdk');android=sdk/'platforms/android-35/android.jar'
    def run(*args):return subprocess.check_output([str(x) for x in args],cwd=ROOT,text=True)
    with tempfile.TemporaryDirectory(dir=os.getenv('TMPDIR')) as tmp:
        d=Path(tmp);classes=d/'classes';classes.mkdir()
        sys.path.insert(0,str(ROOT))
        from build import java_sources,assets
        run('javac','--release','8','-encoding','UTF-8','-classpath',android,'-d',classes,*java_sources())
        originals=ROOT.parents[1]/'app/resources/originals';gallery=d/'gallery'
        if apk is not None:
            dex=d/'dex';dex.mkdir();jar=d/'classes.jar'
            with zipfile.ZipFile(jar,'w') as z:
                for f in sorted(classes.rglob('*.class')):z.write(f,f.relative_to(classes).as_posix())
            run('java','-cp',sdk/'build-tools/36.0.0/lib/d8.jar','com.android.tools.r8.D8','--min-api','28','--lib',android,'--output',dex,jar)
            compiled=(dex/'classes.dex').read_bytes();verify_mode_dex(compiled)
            with zipfile.ZipFile(apk) as z:
                assert compiled==z.read('classes.dex'),'APK DEX differs from tested production classes'
                # verify(apk) already checked the full gallery. Supply only the seven
                # qualified binaries and signed catalog to the Original wire fixtures.
                for path in ['catalog.js',*(f"originals/{r['slug']}.bin" for r in json.loads((originals/'manifest.json').read_bytes())['animations'])]:
                    target=gallery/path;target.parent.mkdir(exist_ok=True,parents=True);target.write_bytes(z.read('assets/gallery/'+path))
            print('PASS: rebuilt DEX is byte-identical to signed APK',flush=True)
        else:
            assets(gallery,legacy_ui=False)
            print('Source-only: selected production classes typechecked; no DEX or installable package.',flush=True)
        run('node','tests/original-wire-reference.mjs',d)
        run(sys.executable,'-B','tests/test_control_panel.py','AndroidParityContract.test_shipped_probe_and_modes_never_consult_command_identity')
        print(run('node','--test','tests/standalone-selection.test.mjs'),flush=True)
        tests=sorted((ROOT/'tests').glob('*Test.java'));run('javac','-encoding','UTF-8','-classpath',os.pathsep.join(map(str,(classes,android))),'-d',classes,*tests)
        for t in tests:
            layout=Path(os.getenv('WEATHER_LAYOUTLIB') or Path.home()/'AppData/Local/Programs/Android Studio/plugins/design-tools/lib/layoutlib.jar')
            cp=os.pathsep.join(map(str,(classes,layout))) if t.stem.startswith('Original') else str(classes)
            command=['java','-ea',*(['-Dfixture.apk='+str(apk)] if apk else []),'-cp',cp,'local.lumatess.preview.'+t.stem]
            if t.stem=='OriginalSlotsTest':
                store=d/'slot-phases';store.mkdir()
                for phase in ('write','restart','pending','damage','exhaust','compete','inventory'):run(*command,store,phase)
                print('OriginalSlotsTest PASS: seven receipt phases',flush=True);continue
            text=run(*command,*([d,originals] if t.stem.startswith('Original') else []))
            print(t.stem,text.splitlines()[-1],flush=True)
            if t.stem=='CachedModesTest':
                ref=run('node','tests/cached-wire-reference.mjs').splitlines();assert len(ref)==19 and text.splitlines()[:-1]==ref;print('PASS: all 19 packets match integrated desktop sender byte-for-byte')
        if server_read:print(run('java','-cp',classes,'local.lumatess.preview.PinnedHttpTest',server_read).strip())
if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('apk',nargs='?',type=Path);p.add_argument('--source-only',action='store_true');p.add_argument('--server-read');args=p.parse_args()
    if args.source_only==bool(args.apk):p.error('choose a signed APK or --source-only')
    qualify(args.apk.resolve() if args.apk else None,args.server_read)
