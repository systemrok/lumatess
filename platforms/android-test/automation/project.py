"""Private test-only projection. Normal imports and release builders never enter here."""
from pathlib import Path
from xml.etree import ElementTree as ET
import json, re, zipfile

QA = Path(__file__).resolve().parent
ROOT = QA.parent
NAMESPACE = 'http://schemas.android.com/apk/res/android'
A = '{' + NAMESPACE + '}'
PACKAGE = 'local.lumatess.automation'


def suppress(data):
    old = b'void probe(displayIp, record, true);'
    if data.count(old) != 1:
        raise ValueError('Unknown saved-peer restore path')
    # Retain candidate rendering but do not even enter startup transport.
    return data.replace(old, b'invalidate("Test mode: disconnected.", displayIp);')


def directory_source():
    # Use the release directory reader, without linking the observation client.
    path = ROOT/'src/local/lumatess/preview/WeatherData.java'
    text = path.read_text(encoding='utf-8')
    marker = '    private static final String VENDOR = '
    if text.count(marker) != 1 or 'JSONObject cities(' not in text.split(marker)[0]:
        raise ValueError('Weather directory boundary changed')
    text = text.split(marker)[0]
    text = re.sub(r'^import (?:java\.net|javax\.net)\..*\n', '', text, flags=re.M)
    return text + '    private static final class Problem extends IOException { Problem(String reason){super(reason);} }\n}\n'


def project(work, build):
    release = ET.parse(ROOT/'AndroidManifest.xml').getroot()
    if re.search(r'(?:[.-])rc[.]',release.attrib[A+'versionName']):
        raise ValueError('QA requires the non-diagnostic Android shell')
    ET.register_namespace('android',NAMESPACE)
    manifest = ET.Element('manifest', {'package':PACKAGE, **{
        A+k:release.attrib[A+k] for k in ('versionCode','versionName')}})
    # Independent version sequence for the separate private application.
    manifest.set(A+'versionCode','114')
    ET.SubElement(manifest,'uses-sdk',dict(release.find('uses-sdk').attrib))
    app = ET.SubElement(manifest,'application',{
        A+'label':'Lumatess QA (offline)', A+'allowBackup':'false', A+'usesCleartextTraffic':'false',
        A+'theme':'@android:style/Theme.Material.NoActionBar'})
    ET.SubElement(app,'activity',{A+'name':'local.lumatess.preview.QaActivity',
        A+'exported':'false', A+'excludeFromRecents':'true',
        A+'configChanges':'keyboardHidden|orientation|screenSize', A+'windowSoftInputMode':'adjustResize'})
    ET.SubElement(manifest,'instrumentation',{A+'name':'local.lumatess.preview.QaRunner',
        A+'targetPackage':PACKAGE, A+'label':'Offline Android regression'})
    path=work/'AndroidManifest.xml'
    ET.ElementTree(manifest).write(path,encoding='utf-8',xml_declaration=True)
    weather=work/'WeatherData.java'
    weather.write_text(directory_source(),encoding='utf-8')
    studio=work/'assets/studio'
    build.assets(work/'assets/gallery',legacy_ui=False)
    build.build_studio(studio)
    device=studio/'studio-device.js'
    device.write_bytes(suppress(device.read_bytes()))
    factory=studio/'studio-factory.js'
    selector="card.className = 'factory-card';"
    factory.write_text(build.studio_assets.change(factory.read_text(encoding='utf-8'),selector,
        selector+" if(selection?.originalSlug) card.dataset.qa=selection.originalSlug;"),encoding='utf-8')
    html=studio/'studio.html'
    script='<script src="android.js"></script>'
    html.write_text(build.studio_assets.change(html.read_text(encoding='utf-8'),script,
        '<script src="qa-init.js"></script>'+script+'<script defer src="qa-run.js"></script>'),encoding='utf-8')
    modes=json.loads((build.APP/'app/resources/mode-pack/manifest.json').read_bytes())['presets']
    config={'modes':[m['slug'] for m in modes], 'version':release.attrib[A+'versionName'],
            'build':release.attrib[A+'versionCode']}
    (studio/'qa-modes.json').write_text(json.dumps(config.pop('modes')),encoding='utf-8')
    (studio/'qa-init.js').write_text('const QA='+json.dumps(config)+';\n'+
        (QA/'qa-init.js').read_text(encoding='utf-8'),encoding='utf-8')
    (studio/'qa-run.js').write_bytes((QA/'qa-run.js').read_bytes())
    return path,[QA/'QaActivity.java',QA/'QaRunner.java',QA/'QaSession.java',weather]


def verify(apk):
    with zipfile.ZipFile(apk) as archive:
        entries=archive.namelist()
        if archive.testzip() or len(entries)!=len(set(entries)) or [n for n in entries if n.endswith('.dex')]!=['classes.dex']:
            raise ValueError('Invalid private archive')
        dex=archive.read('classes.dex')
        bad=(b'LocalStudio;',b'StudioActivity;',b'WifiDiscovery;',b'Ljava/net/Socket;',b'Ljava/net/URL;')
        if any(x in dex for x in bad) or not all(('Llocal/lumatess/preview/'+k+';').encode() in dex for k in ('QaActivity','QaRunner','QaSession')):
            raise ValueError('Test sender or activity boundary changed')
        if archive.read('assets/studio/qa-run.js')!=(QA/'qa-run.js').read_bytes():
            raise ValueError('Wrong suite')
        if b'void probe(displayIp, record, true)' in archive.read('assets/studio/studio-device.js'):
            raise ValueError('Unexpected startup probe')
