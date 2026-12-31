"""No ADB, sockets, or private devices. Control flow and all observable boundaries."""
import json,sys,tempfile,unittest,io
from pathlib import Path
from PIL import Image,ImageDraw
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
class Harness(unittest.TestCase):
    def test_only_qa_device_target(self):
        from automation import run as r
        for case in ('pixel','samsung'):
            model=r.MODELS[case];listing=f'List of devices attached\nexample device model:{model} transport_id:4\n'
            self.assertEqual(r.transport(listing,case),'4')
            for bad in [listing*2,listing.replace(' device ',' offline '),listing.replace('id:4','id:0'),listing+'another device transport_id:4\n']:
                with self.assertRaises(r.Blocked):r.transport(bad,case)
        with self.assertRaises(r.Blocked):r.transport('','other')
    def test_attest(self):
        from automation import run as r
        name='qa-12345678-1234-4321-8234-123456789abc'
        output=f'INSTRUMENTATION_RESULT: qaDirectory={name}\nINSTRUMENTATION_RESULT: qaStage=finish\nINSTRUMENTATION_RESULT: qaResult=PASS\nINSTRUMENTATION_CODE: -1\n'
        self.assertEqual(r.receipt(output),name)
        for bad in [output*2,output.replace('finish','startup'),output.replace('PASS','INCOMPLETE'),output.replace(name,'../other'),output.replace('-1','0'),'INSTRUMENTATION_FAILED\n'+output]:
            with self.assertRaises(r.Blocked):r.receipt(bad)
        data=[601,937,1.33125]+[v for i in range(6) for v in (49.999996,100+(i//3)*56,0,50)]
        good=dict(layout=data,result='PASS',stage='finish',orientation='portrait',steps=r.STEPS,version='1.0.0-beta.5',live=False)
        self.assertTrue(r.accept(good,'portrait',good['version']))
        for bad in [data[:-1],data[:3]+[49]+data[4:],data[:3]+[float('nan')]+data[4:],data[:5]+[5]+data[6:],None]:
            self.assertFalse(r.accept(dict(good,layout=bad),'portrait',good['version']))
        for k,v in [('result',''),('steps',r.STEPS[:-1]),('steps',r.STEPS[::-1]),('steps',r.STEPS+r.STEPS),('version','other'),('orientation','landscape'),('live',True),('live',0),('extra',True)]:
            self.assertFalse(r.accept(dict(good,**{k:v}),'portrait',good['version']))
    def test_images_and_lock(self):
        from automation import run as r
        def image(mark):
            im=Image.new('RGB',(400,780));buf=io.BytesIO()
            if mark:ImageDraw.Draw(im).rectangle((30,30,250,280),fill='white')
            im.save(buf,'PNG');return buf.getvalue()
        self.assertEqual(r.dimensions(image(True),'portrait'),(400,780))
        for data,o in [(image(False),'portrait'),(image(True),'landscape'),(b'incomplete','portrait')]:
            with self.assertRaises(r.Blocked):r.dimensions(data,o)
        with tempfile.TemporaryDirectory() as temp:
            with r.exclusive(Path(temp)):
                with self.assertRaises(r.Blocked):
                    with r.exclusive(Path(temp)):self.fail('overlap')
            with r.exclusive(Path(temp)):pass
    def test_target_permission_and_absolute_cutoff(self):
        from automation import run as r
        from automation.peer import Probe
        # Scripted transport spy; no network access, no wall-clock sleeps.
        target='10.77.0.91';mac='02:00:00:00:00:91'
        for stop in ['entry','connect','write','flush','late','queued','ready','foreign','fail-owner','cancel','expired-reply']:
            calls=[];now=[0];owner=[True]
            def guard(stage):
                if stop==stage:now[0]=100
                return owner[0]
            class Wire:
                def connect(self,ip,port,left):
                    calls.append('connect');self.address=(ip,port)
                    if stop=='late':now[0]=110
                    if stop=='cancel':owner[0]=False
                def write(self,payload):calls.append('write');self.payload=payload;return len(payload)
                def flush(self):calls.append('flush')
                def receive(self,left):
                    if stop=='expired-reply':now[0]=100
                    return b'reply'
                def close(self):calls.append('close')
            wire=Wire()
            with tempfile.TemporaryDirectory() as temp:
                q=Probe(target,mac,100,lambda:now[0],lambda ip,m,stage:ip==target and m==mac and guard(stage),Path(temp))
                if stop=='queued':now[0]=100
                if stop=='fail-owner':owner[0]=False
                def send():return q.once('10.77.0.92' if stop=='foreign' else target,wire)
                if stop=='ready':
                    self.assertEqual(send(),b'reply');self.assertEqual(wire.payload,bytes.fromhex('6001000d0a'));self.assertEqual(wire.address,(target,9999))
                else:
                    with self.assertRaises(r.Blocked):send()
                    if stop not in ('flush','expired-reply'):self.assertNotIn('write',calls)
                    if stop=='flush':self.assertNotIn('flush',calls)
                before=list(calls)
                with self.assertRaises(r.Blocked):send()
                self.assertEqual(calls,before)
        for invalid in ('localhost','10.77.0.091','127.0.0.1','8.8.8.8','10.77.0.91:9999'):
            with self.assertRaises(r.Blocked):Probe(invalid,mac,10,lambda:1,lambda *a:True,Path('.'))

    def test_only_fresh_authorized_optional_probe(self):
        from automation import run as r
        from automation.peer import Probe
        import time
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);events=[]
            class Transport:
                def connect(self,ip,port,left):events.append('connect');self.address=(ip,port)
                def write(self,data):events.append('write');return len(data)
                def flush(self):events.append('flush')
                def receive(self,left):return b'raw-only'
                def close(self):pass
            clock=time.monotonic_ns
            def cap():return Probe('10.77.0.91','02:00:00:00:00:91',clock()+1000000000,clock,lambda *a:True,root)
            with r.exclusive():
                with self.assertRaises(r.Blocked):cap().once('10.77.0.91',Transport())
            self.assertFalse(events)
            (root/'STOP').touch()
            with self.assertRaises(r.Blocked):cap().once('10.77.0.91',Transport())
            self.assertFalse(events)
            (root/'STOP').unlink()
            self.assertEqual(cap().once('10.77.0.91',Transport()),b'raw-only')
            with self.assertRaises(r.Blocked):cap().once('10.77.0.91',Transport())
            self.assertEqual(events,['connect','write','flush'])


    def test_idle_screen(self):
        from automation import run as r
        a='Display #0\n ResumedActivity: ActivityRecord{abc u0 com.sec.android.app.launcher/.Home t3}\n'
        w=' mCurrentFocus=Window{4 u0 com.sec.android.app.launcher/.Home}\n mFocusedApp=AppWindowToken{def ActivityRecord{abc u0 com.sec.android.app.launcher/.Home t3}}\n'
        old=' mLastWakeLockHoldingWindow=null mLastWakeLockObscuringWindow=Window{1aced37 u0 local.lumatess.preview/local.lumatess.preview.ApSetupActivity}\n'
        self.assertTrue(r.idle('samsung',a,w+old))
        for activity,window in ((a+'SetupActivity',w),(a,w+old+old),(a,w+old+'token=1aced37'),(a,w.replace('.Home','.Dialog',1)),(a+'Display #1',w),(a,w.replace('u0','u10')),(a,w+old.replace('HoldingWindow=null','HoldingWindow=other'))):
            with self.assertRaises(r.Blocked):r.idle('samsung',activity,window)

    def test_history(self):
     from automation import run as r
     a='Display #0\n ResumedActivity: ActivityRecord{abc u0 com.sec.android.app.launcher/.Home t3}\n'
     w=' mCurrentFocus=Window{4 u0 com.sec.android.app.launcher/.Home}\n mFocusedApp=AppWindowToken{def ActivityRecord{abc u0 com.sec.android.app.launcher/.Home t3}}\n'
     record=' mLastClosingApp=AppWindowToken{6d07ee3 token=Token{d3f1712 ActivityRecord{88b469d u0 local.lumatess.automation/local.lumatess.preview.QaActivity t73}}} mIsExiting=\n mAppTransitionState=APP_STATE_IDLE\n mNextAppTransition=TRANSIT_UNSET\n'
     self.assertTrue(r.idle('samsung',a,w+record))
     for bad in (record*2,record+'88b469d',record+'6d07ee3',record+'d3f1712',record.replace('APP_STATE_IDLE','APP_STATE_RUNNING'),record.replace('TRANSIT_UNSET','OTHER'),record.replace('u0','u1'),record.replace('mLastClosingApp','mClosingApps'),record.replace('mIsExiting=','mIsExiting=true'),record.replace('QaActivity','OtherActivity')):
      with self.assertRaises(r.Blocked):r.idle('samsung',a,w+bad)
     with self.assertRaises(r.Blocked):r.idle('samsung',a+record,w)

    def test_pixel_orientation_history_is_not_an_active_task(self):
        from automation import run as r
        a='Display #0\n ResumedActivity: ActivityRecord{abc u0 com.android.launcher3/.Home t3}\n'
        w=' mCurrentFocus=Window{4 u0 com.android.launcher3/.Home}\n mFocusedApp=ActivityRecord{abc u0 com.android.launcher3/.Home t3}\n'
        record=' source=ActivityRecord{258989557 u0 local.lumatess.automation/local.lumatess.preview.QaActivity t194} SCREEN_ORIENTATION_LANDSCAPE\n'
        self.assertTrue(r.idle('pixel',a+record,w))
        self.assertTrue(r.idle('pixel',a+record+record.replace('258989557','104828882').replace('t194','t196'),w))
        with self.assertRaises(r.Blocked):r.idle('pixel',a+record+record.replace('258989557','104828882'),w)
        self.assertTrue(r.idle('pixel',a+record.replace('LANDSCAPE','PORTRAIT'),w))
        for bad in [record*2,record+'258989557',record.replace('source=', 'mResumedActivity='),record.replace('LANDSCAPE','OTHER'),record.replace(' u0 ',' u1 '),record.replace('QaActivity','OtherActivity')]:
            with self.assertRaises(r.Blocked):r.idle('pixel',a+bad,w)
        with self.assertRaises(r.Blocked):r.idle('pixel',a+record,w+record)

if __name__=='__main__':unittest.main()
