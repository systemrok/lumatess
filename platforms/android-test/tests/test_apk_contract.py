"""APK safety and packaging contract. Tests the final ZIP, not its staging tree."""
from pathlib import Path
from xml.etree import ElementTree as ET
import json, hashlib, zipfile, sys
ROOT=Path(__file__).resolve().parents[1]; APP=ROOT.parents[1]; sha=lambda b:hashlib.sha256(b).hexdigest()
def verify_mode_dex(dex):
    for cls in ('StudioActivity','OriginalCatalog','OriginalIdentity','OriginalPlayer','OriginalRequest','OriginalSlots','WeatherData','WeatherSender','CachedModes','WifiPeer','NeighborProof','LanServer','PinnedHttp','LocalStudio','WaterfallView','SetupCompletion','SmartSetupActivity','SmartEncoding','SmartPolicy','SmartWifi','SmartProvision','SetupScreen','ApSetupActivity','ApWifiLink','ApProvision','ApLinkProof','ApReportListener'):
        assert ('Llocal/lumatess/preview/'+cls+';').encode() in dex, cls
    # NeighborProof is still used for light ACKs, never cached mode authority.
    for marker in (b'selection_changed',b'status_unverified',b'asset_unverified',b'upload_ack_unverified',b'uploadAckVerified',b'_final_ack_missing',b'mode_ack_unverified',b'requireLan'):
        assert marker in dex, marker
    for obsolete in (b'Cannot verify the selected device',b'Cannot verify the saved MAC at this address',b'identity_unverified'):
        assert obsolete not in dex, obsolete

def verify_return_assets(members):
    # Independent of the builder's PUBLIC list: a missing module, extra web
    # credential path or misplaced native atlas must fail even before assembly.
    scripts=set(('android.js studio.js local-logs.js mode-log-fields.js bloom-cube.js setup-waterfall.js studio-preview.js '
                 'studio-control.js studio-device.js studio-completion.js studio-factory.js studio-originals.js '
                 'studio-play.js studio-settings.js studio-weather.js platform-help.js platform-guide-content.js '
                 'scene-engine.js voxel-expression.js').split())
    assert {n for n in members if n.startswith('assets/studio/') and n.endswith('.js')}=={'assets/studio/'+n for n in scripts}
    assert {n for n in members if n.startswith('assets/setup/')}=={
        'assets/setup/'+color+'.webp' for color in 'white yellow blue orange purple'.split()}

def verify_source_manifest():
    m=ET.parse(ROOT/'AndroidManifest.xml'); attr='{http://schemas.android.com/apk/res/android}'
    assert {p.get(attr+'name') for p in m.findall('uses-permission')}=={'android.permission.INTERNET','android.permission.ACCESS_NETWORK_STATE','android.permission.ACCESS_WIFI_STATE','android.permission.CHANGE_WIFI_STATE','android.permission.ACCESS_COARSE_LOCATION','android.permission.ACCESS_FINE_LOCATION'}
    activities={item.get(attr+'name'):item.get(attr+'exported') for item in m.findall('application/activity')}
    assert activities=={'.StudioActivity':'true','.ApSetupActivity':'false','.SmartSetupActivity':'false'}
    assert not m.findall('application/service') and not m.findall('application/receiver')
    assert not m.findall('application/provider')
    aliases=m.findall('application/activity-alias')
    assert len(aliases)==1 and aliases[0].get(attr+'targetActivity')=='.StudioActivity'
    assert m.find('application').get(attr+'allowBackup')=='false'
    return m,attr

def verify(apk):
    m,attr=verify_source_manifest()
    with zipfile.ZipFile(apk) as z:
        members=z.namelist();assert len(members)==len(set(members)) and 'classes.dex' in members
        verify_return_assets(members)
        assert not any(n.endswith(('.scene','.keystore','.jks','.so')) for n in members)
        pref='assets/gallery/';raw=z.read(pref+'catalog.js').decode();catalog=json.loads(raw.removeprefix('window.LUMATESS_CATALOG=').removesuffix(';\n'))
        expected={pref+n for n in ['catalog.js','NOTICE.txt','factory-cube-outline.svg']};notice=z.read(pref+'NOTICE.txt').decode().strip();assert notice=='Factory animations copyright 2016 SPIN-R Ltd.'
        assert z.read(pref+'factory-cube-outline.svg')==(APP/'app/public/factory-cube-outline.svg').read_bytes()
        for kind,folder,n,key in [('factory','factory-pack',138,'name'),('originals','originals',8,'title')]:
            rr=APP/'app/resources'/folder;rows=json.loads((rr/'manifest.json').read_bytes())['animations'];got=catalog[kind];assert len(got)==len(rows)==n
            for r,view in zip(rows,got):
                assert view['title']==r[key]
                for typ in ['poster','motion']:
                    digest=r.get(typ+'Sha256');link=view[typ];assert bool(link)==bool(digest)
                    if link:
                        path=pref+link;expected.add(path);assert sha(z.read(path))==digest
                binary=view['binary'];path=pref+binary;expected.add(path);assert sha(z.read(path))==r['sha256']
                if kind=='factory': assert view['animationId']==r['id'] and view['frameCount']==r['frameCount'] and view['version']==r['version']
                else: assert view['scene'] is True and 'animationId' not in view
        sys.path.insert(0,str(ROOT))
        from studio_assets import PUBLIC, EXTRAS, public_bytes, extra_bytes, mappings, DIST_POLICY
        DIST_POLICY['check_archive'](z, m.getroot().get(attr+'versionName'))
        for name in ('platform-help.js','platform-guide-content.js'):
            assert z.read('assets/studio/'+name)==(APP/'app/public'/name).read_bytes(),name
        for name in PUBLIC:
            path='assets/studio/'+name;expected.add(path);assert z.read(path)==public_bytes(name)
        for name in EXTRAS:
            path='assets/studio/'+name;expected.add(path);assert z.read(path)==extra_bytes(name)
        for color in 'white yellow blue orange purple'.split():
            path='assets/setup/'+color+'.webp';expected.add(path)
            assert z.read(path)==(ROOT/path).read_bytes(),path
        for folder in ('factory-pack','originals'):
            path='assets/studio/'+folder+'/manifest.json';expected.add(path);assert z.read(path)==(APP/'app/resources'/folder/'manifest.json').read_bytes()
        path='assets/studio/weather/cities.idx';expected.add(path);assert z.read(path)==(APP/'app/resources/weather/cities.idx').read_bytes()
        path='assets/studio/media-map.json';expected.add(path);mapping=json.loads(z.read(path));assert mapping==mappings()
        assert all('assets/'+v in expected for v in mapping.values())
        # No directory-wide copy: independent pin of the complete private RC inventory.
        rows=json.loads((APP/'app/resources/mode-pack/manifest.json').read_bytes())['presets']
        assert len(rows)==21 and sha(json.dumps(rows,sort_keys=True,separators=(',',':')).encode())=='838a9533e269776301d65953086306a1202e2108abd6407cf1b8d45e702bafe6'
        for row in rows:
            path=f"assets/mode-pack/records/{row['id']}/binaryByte.stored"
            expected.add(path); data=z.read(path)
            assert len(data)==row['size'] and sha(data)==row['sha256'], path
        assert {n for n in members if n.startswith('assets/')}==expected
        dex=z.read('classes.dex')
        verify_mode_dex(dex)
        # HTTPS grants model settings, not provisioning. Reject old packaged UI/route exceptions.
        assert 'assets/studio/setup-wizard.js' not in members, 'Desktop credential wizard in Android APK'
        assert b'setup-wizard.js' not in z.read('assets/studio/studio.html')
        for obsolete in (b'|setup/(?:', b'network setup require HTTPS', b'HTTPS Lumatess server for model settings and setup'):
            assert obsolete not in dex, 'Stale Android HTTPS setup contract: '+repr(obsolete)
        # The WebView must never carry an embedded home server, even in RCs.
        import re
        named_home_server = re.compile(rb'[a-z0-9-]+\.home\.arpa', re.I)
        assert not named_home_server.search(dex)
        assert all(not named_home_server.search(z.read('assets/studio/'+name)) for name in PUBLIC+EXTRAS)
        assert b'Llocal/lumatess/preview/ControlPanel;' not in dex and b'Llocal/lumatess/preview/DevicePanel;' not in dex
        assert m.find('application/activity').get(attr+'name')=='.StudioActivity'
        assert m.find('application/activity-alias').get(attr+'name')=='.MainActivity'
    print('PASS: exact 21 bundled presets, 138 Factory / 8 Originals catalog, all preview digests, permissions and payload allowlist.')
if __name__=='__main__':verify(Path(sys.argv[1]))
