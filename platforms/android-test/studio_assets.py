"""Build the shared Studio shell from this checkout; no directory-wide copies."""
import hashlib,json,shutil
from xml.etree import ElementTree as ET
from pathlib import Path
HERE=Path(__file__).resolve().parent
APP=HERE.parents[1]/'app'
PUBLIC=('studio.html studio.css studio-factory.css studio.js local-logs.js mode-log-fields.js bloom-cube.js setup-waterfall.js studio-preview.js studio-control.js studio-device.js studio-completion.js '
        'studio-factory.js studio-originals.js studio-play.js studio-settings.js studio-weather.js '
        'platform-help.js platform-guide-content.js scene-engine.js voxel-expression.js lumatess-mark.svg factory-cube-outline.svg').split()
from runpy import run_path
_preview = run_path(str(APP.parent/'tools/preset_preview_assets.py'))
PUBLIC.extend(_preview['PREVIEWS'])
EXTRAS=['android.js','model-form.html']
RESOURCES=('factory-pack/manifest.json','originals/manifest.json','weather/cities.idx')

def change(text, old, new):
    if text.count(old)!=1: raise ValueError('Shared Lumatess adapter seam changed: '+old)
    return text.replace(old,new)

DIST_POLICY = run_path(str(APP.parent/'tools/distribution_policy.py'))


def release_version():
    version = json.loads((APP.parent/'package.json').read_bytes())['version']
    manifest = ET.parse(HERE/'AndroidManifest.xml').getroot()
    if manifest.get('{http://schemas.android.com/apk/res/android}versionName') != version:
        raise ValueError('Android versionName does not match package.json version')
    return version


def extra_bytes(name):
    release_version()
    return (HERE/'studio'/name).read_bytes()


def public_bytes(name):
    if name in _preview['PREVIEWS']:return _preview['verified_preview'](name)
    b=(APP/'public'/name).read_bytes()
    if name=='studio.js':
        # The Android shell never ships the hosted-only logs module. Remove its
        # complete bootstrap, not just the origin check; fail if the seam drifts.
        text=b.decode('utf-8').replace('\r\n','\n')
        hosted="""  // Complete capability discovery before any restored-device probe or Settings action.
  let hostedLogs;
  if (location.origin === document.documentElement.dataset.hostedLogOrigin) {
    try { hostedLogs = await (await import('./hosted-logs.js')).installHostedLogs(document); }
    catch { /* Logs are optional; a failed capability read must not disable Studio. */ }
  }
"""
        # Desktop initialization has no Android counterpart. Strip the entire guarded
        # block, not only the lazy import. Refuse unexpected boundary changes.
        begin='  // Desktop-only bootstrap:'
        end='  startStudio(hostedLogs,openTools);'
        if text.count(begin)!=1 or text.count(end)!=1 or not text.rstrip().endswith(end+'\n}'):
            raise ValueError('Desktop loader boundary changed')
        hosted+=text[text.index(begin):text.index(end)+len(end)]
        return change(text,hosted,'  startStudio();').encode('utf-8')
    if name!='studio.html':return b
    text=b.decode('utf-8')
    if name=='studio.html':
        code=ET.parse(HERE/'AndroidManifest.xml').getroot().attrib['{http://schemas.android.com/apk/res/android}versionCode']
        if not code.isascii() or not code.isdigit():raise ValueError('Invalid Android version code')
        text=change(text,'data-help-edition="web"',f'data-help-edition="android" data-android-build="{code}"')
        text=change(text,'  <main>', '  <p id="studio-loading" role="status">Loading Lumatess…</p>\n  <main hidden data-studio-pending>')
        text=change(text,'<nav aria-label="Main">', '<nav aria-label="Main" hidden data-studio-pending>')
        text=change(text,'id="tab-weather"','id="tab-weather" hidden')
        text=change(text,'<div class="device-actions">', '<div class="device-actions" hidden data-studio-pending>')
        text=change(text,'<head>',"<head>\n  <meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; worker-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'\">\n  <script src=\"android.js\"></script>")
        # Only the non-exported native Activity can send credentials. Never package the desktop wizard.
        if 'setup-wizard.js' in text: raise ValueError('Desktop setup included in phone shell')
        anchor='<div id="device-tools"></div>'
        text=change(text,anchor,(HERE/'studio/setup-help.html').read_text(encoding='utf-8')+anchor)
    return text.encode('utf-8')

def mappings():
    # URL tails resolve at the APK asset root instead of studio/. Reuse the
    # pinned native grids from stage_setup, not a second copy or a directory.
    result={'setup/white.webp':'setup/white.webp','setup/yellow.webp':'setup/yellow.webp'}
    for kind,folder in [('factory','factory-pack'),('originals','originals')]:
        rows=json.loads((APP/'resources'/folder/'manifest.json').read_bytes())['animations']
        for r in rows:
            key=str(r['id']) if kind=='factory' else r['slug']
            for typ in ('motion','poster'):
                if not r.get(typ+'Sha256'):continue
                remote=r[typ] if kind=='factory' else f'{key}/{typ}.webp'
                result[folder+'/'+remote]=f'gallery/{kind}/{key}-{typ}.webp'
            if kind=='factory' and r['groupId']==3:
                result[folder+'/'+r['original']]=f'gallery/factory/{key}.frames.json'
    return result

def build_studio(dest):
    dest.mkdir();
    for name in PUBLIC:
        path=dest/name;path.parent.mkdir(exist_ok=True);path.write_bytes(public_bytes(name))
    for name in EXTRAS:(dest/name).write_bytes(extra_bytes(name))
    for name in RESOURCES:
        (dest/name).parent.mkdir(exist_ok=True);shutil.copyfile(APP/'resources'/name,dest/name)
    (dest/'media-map.json').write_text(json.dumps(mappings(),sort_keys=True),encoding='utf-8')
