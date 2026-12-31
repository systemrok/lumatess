"""Run the separately approved, installed QA app only. No install, wake, relay or LAN commands."""
import argparse,hashlib,io,json,os,re,subprocess,sys,time,uuid
from pathlib import Path
from PIL import Image,ImageStat
if __package__:
    from .gate import Blocked,exclusive,need,STOPS
else:
    sys.path.insert(0,str(Path(__file__).resolve().parent))
    from gate import Blocked,exclusive,need,STOPS

PACKAGE='local.lumatess.automation'
TEST=PACKAGE+'/local.lumatess.preview.QaRunner'
MODELS={'pixel':'Pixel_9','samsung':'SM_T390'}
HOME={'pixel':'com.android.launcher3','samsung':'com.sec.android.app.launcher'}
STEPS='startup tabs lamp wheel favorite brightness clock faces music effects sensitivity new-music animation factory originals preview weather short-query city-results unit settings logs closed reload persisted'.split()
SCREENS='startup faces effects new-music factory originals city-results logs persisted'.split()

def transport(listing,case):
    need(case in MODELS,'unknown hardware')
    lines=[s.split() for s in listing.splitlines()]
    rows=[row for row in lines if 'model:'+MODELS[case] in row]
    need(len(rows)==1 and len(rows[0])>=4 and rows[0][1]=='device','device absent, ambiguous or unauthorized')
    ids=[s[13:] for s in rows[0] if s.startswith('transport_id:')]
    need(len(ids)==1 and re.fullmatch('[1-9][0-9]*',ids[0]) and sum(row.count('transport_id:'+ids[0]) for row in lines)==1,'ambiguous transport')
    return ids[0]

def closed_qa(device,activities,windows):
    combined=activities+'\n'+windows
    if device!='samsung' or PACKAGE not in windows:return windows
    hits=[s for s in windows.splitlines() if PACKAGE in s]
    need(len(hits)==1 and PACKAGE not in activities and windows.count('mLastClosingApp=')==1,'possible QA task')
    match=re.fullmatch(r' *mLastClosingApp=AppWindowToken\{([a-f0-9]+) token=Token\{([a-f0-9]+) ActivityRecord\{([a-f0-9]+) u0 local\.lumatess\.automation/local\.lumatess\.preview\.QaActivity t[1-9][0-9]*\}\}\} mIsExiting= *',hits[0])
    need(match and all(combined.count(tok)==1 for tok in match.groups()) and
         re.findall(r'^ *mAppTransitionState=(\S+)',windows,re.M)==['APP_STATE_IDLE'] and
         re.findall(r'^ *mNextAppTransition=(\S+)',windows,re.M)==['TRANSIT_UNSET'],'unsettled prior QA')
    return windows.replace(hits[0],'')

def idle(device,activities,windows):
    # API 37 keeps an orientation history after each run. require no live
    # process (checked by run), no window and a unique retired token and task.
    if device=='pixel' and PACKAGE in activities:
        refs=[line for line in activities.splitlines() if PACKAGE in line]
        need(refs and PACKAGE not in windows,'possible QA activity')
        retired=set()
        for line in refs:
            old=re.fullmatch(r' *source=ActivityRecord\{([a-f0-9]+) u0 local\.lumatess\.automation/local\.lumatess\.preview\.QaActivity t([1-9][0-9]*)\} SCREEN_ORIENTATION_(?:PORTRAIT|LANDSCAPE) *',line)
            need(old and (activities+windows).count(old[1])==1 and old[2] not in retired,'QA activity not retired')
            retired.add(old[2])
            activities=activities.replace(line,'')
    windows=closed_qa(device,activities,windows)
    combined=activities+'\n'+windows
    need(activities.count('Display #')==1 and 'Display #0' in activities and PACKAGE not in combined,'task conflict')
    need(not re.search(r'(?i)permission denial|dump timeout|failure while dumping|truncated|error dumping',combined),'incomplete task snapshot')
    # API 28 can keep a historical last wake-lock owner after its window is gone.
    hits=[line for line in combined.splitlines() if 'SetupActivity' in line]
    if hits:
        m=re.fullmatch(r' *mLastWakeLockHoldingWindow=null mLastWakeLockObscuringWindow=Window\{([0-9a-f]+) u0 local\.lumatess\.preview/local\.lumatess\.preview\.ApSetupActivity\}',hits[0])
        need(device=='samsung' and len(hits)==1 and hits[0] in windows and m and combined.count(m[1])==1 and windows.count('mLastWakeLockObscuringWindow=')==1,'possible setup activity')
    home=HOME[device];components=[]
    for key in ('mFocusedApp=','mCurrentFocus=','ResumedActivity:'):
        hits=[s for s in combined.splitlines() if s.strip().startswith(key)]
        need(len(hits)==1,'ambiguous foreground')
        name=re.search(r' u0 '+re.escape(home)+r'/([^ }]+)',hits[0]);need(name,'leave the handset idle on its launcher')
        components.append(home+name[1] if name[1].startswith('.') else name[1])
    need(len(set(components))==1,'launcher mismatch');return True

def receipt(out):
    items=re.findall(r'^INSTRUMENTATION_RESULT: (\w+)=(.*)$',out,re.M)
    need(len(items)==3 and len(dict(items))==3 and re.findall(r'^INSTRUMENTATION_CODE: (.*)$',out,re.M)==['-1'] and 'FAILED' not in out and 'Error:' not in out,'instrumentation did not finish')
    data=dict(items);name=data.get('qaDirectory','')
    need(data.get('qaResult')=='PASS' and data.get('qaStage')=='finish' and re.fullmatch('qa-[0-9a-f-]{36}',name),'incomplete report')
    try:need(str(uuid.UUID(name[3:]))==name[3:],'invalid folder')
    except ValueError:raise Blocked('invalid folder') from None
    return name

def accept(doc,orientation,version):
    import math
    data=doc.get('layout') if type(doc) is dict else None
    if type(data) is not list or len(data)!=27 or not all(type(v) in (int,float) and math.isfinite(v) and abs(v)<=16384 for v in data):return False
    w,h,dpr=data[:3];minimum=50 if w>=600 else 44
    if not (0<dpr<=8 and w>0 and h>0 and (w<h if orientation=='portrait' else w>h)):return False
    for i in range(6):
        height,y,overflow,css=data[3+i*4:7+i*4]
        if any(v<minimum-1/64 or math.floor(v*dpr+.5)<math.floor(minimum*dpr+.5) for v in (height,css)):return False
        if overflow>2 or abs(y-data[4+12*(i//3)])>=1:return False
    if data[16]<data[4]+data[3]-1:return False
    return doc==dict(layout=data,result='PASS',stage='finish',orientation=orientation,steps=STEPS,version=version,live=False) and doc['live'] is False

def dimensions(raw,orientation):
    try:
        with Image.open(io.BytesIO(raw)) as im:
            w,h=im.size
            need(im.format=='PNG' and 300<=min(w,h)<=max(w,h)<=5000 and (h>w if orientation=='portrait' else w>h),'invalid screen')
            need(max(ImageStat.Stat(im.convert('RGB')).stddev)>8,'blank capture')
            return im.size
    except (OSError,ValueError):raise Blocked('corrupt capture') from None

def digest(data):return hashlib.sha256(data).hexdigest()

def save(path,data):
    with path.open('xb') as f:f.write(data);f.flush();os.fsync(f.fileno())

def obj(data):
    def unique(items):
        need(len(items)==len(dict(items)),'duplicate field')
        return dict(items)
    return json.loads(data,object_pairs_hook=unique)

def run(args):
    root=args.out.resolve();root.mkdir(parents=True,exist_ok=False)
    deadline=time.monotonic()+165
    def gate():
        need(time.monotonic()<deadline and not any((p/k).exists() for p in (root,root.parent,Path.home(),Path(__file__).resolve().parent) for k in STOPS+('STOP-'+args.device.upper(),)),'stop or host timeout')
    def adb(*cmd,timeout=10,binary=False):
        gate();left=deadline-time.monotonic();need(left>0,'expired')
        r=subprocess.run([str(args.adb),*cmd],capture_output=True,stdin=subprocess.DEVNULL,timeout=min(left,timeout))
        gate();need(r.returncode==0 and not r.stderr.strip(),'ADB command failed')
        return r.stdout if binary else r.stdout.decode().replace('\r\n','\n').strip()
    def resolve():return transport(adb('devices','-l'),args.device)
    def sh(*a,**kw):return adb('-t',tid,'shell',*a,**kw)
    def verify():
        need(resolve()==tid and sh('am','get-current-user')=='0','transport or user changed')
        serial=sh('getprop','ro.serialno');need(serial and serial==sh('getprop','ro.boot.serialno') and digest(serial.encode())==args.serial_sha256,'device mismatch')
        need(sh('getprop','ro.product.model').replace(' ','_').replace('-','_')==MODELS[args.device],'model mismatch')
        path=sh('pm','path','--user','0',PACKAGE)
        need(re.fullmatch(r'package:/data/app/[a-zA-Z0-9._~/=+-]+/base\.apk',path),'single QA package required')
        need(sh('sha256sum',path[8:]).split()[0]==args.apk_sha256,'installed APK mismatch')
    with exclusive():
        need(args.adb.is_absolute() and digest(args.adb.read_bytes())==args.adb_sha256,'pinned ADB required')
        need(not any(k.startswith(('ADB_SERVER','ANDROID_ADB_SERVER')) for k in os.environ),'ADB override')
        tid=resolve();verify()
        w=sh('dumpsys','window','windows');a=sh('dumpsys','activity','activities');k=sh('dumpsys','window','policy')
        need('mWakefulness=Awake' in sh('dumpsys','power') and 'inputRestricted=false' in k and 'showing=false' in k and 'showing=true' not in k,'asleep or locked')
        home=HOME[args.device]
        procs=sh('ps','-A','-o','NAME').splitlines()
        need(any(s.strip()=='system_server' for s in procs) and not any(s.strip().startswith(PACKAGE) for s in procs),'QA process still active')
        idle(args.device,a,w)
        save(root/'attempt.json',json.dumps({'device':args.device,'orientation':args.orientation,'apk':args.apk_sha256}).encode())
        reply=sh('am','instrument','--user','0','-w','-r','-e','orientation',args.orientation,TEST,timeout=130)
        name=receipt(reply);folder='/sdcard/Android/data/'+PACKAGE+'/files/'+name+'/'
        def fetch(key):return adb('-t',tid,'exec-out','cat',folder+key,binary=True)
        raw=fetch('report.json');doc=obj(raw);need(accept(doc,args.orientation,args.version),'case manifest mismatch')
        hashes={};shapes=set()
        for key in SCREENS:
            png=fetch(key+'.png');shapes.add(dimensions(png,args.orientation));hashes[key]=digest(png);save(root/(key+'.png'),png)
        need(len(shapes)==1 and len(set(hashes.values()))==len(hashes),'duplicate or inconsistent captures')
        verify();gate();save(root/'report.json',raw)
        save(root/'verified.json',json.dumps(dict(result='PASS',method='private offline instrumentation',device=args.device,apk=args.apk_sha256,report=digest(raw),screens=hashes),indent=2).encode())
        print('PASS',args.device,args.orientation,len(STEPS),'steps',len(hashes),'images')

if __name__=='__main__':
    parser=argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument('--device',choices=MODELS,required=True)
    parser.add_argument('--orientation',choices=['portrait','landscape'],required=True)
    parser.add_argument('--version',required=True)
    for k in ('apk-sha256','adb-sha256','serial-sha256'):parser.add_argument('--'+k,required=True)
    for k in ('adb','out'):parser.add_argument('--'+k,type=Path,required=True)
    parser.add_argument('--run-offline',action='store_true',required=True)
    try:run(parser.parse_args())
    except Blocked as e:sys.exit('INCOMPLETE: '+str(e))
    except Exception as e:sys.exit('INCOMPLETE: '+type(e).__name__)
