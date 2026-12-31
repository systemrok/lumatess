package local.lumatess.preview;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Rect;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.PixelCopy;
import java.io.File;
import java.io.FileOutputStream;
import java.util.Arrays;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

/** Started only via am instrument; capture this window, never the whole display. */
public final class QaRunner extends Instrumentation {
    static volatile QaSession active;
    private QaActivity screen;
    static volatile String orientation;
    private File folder;
    private final JSONArray steps=new JSONArray();
    @Override public void onCreate(Bundle args){
        super.onCreate(args);
        orientation=args==null?null:args.getString("orientation");
        if(!"portrait".equals(orientation) && !"landscape".equals(orientation)){
            finish(Activity.RESULT_CANCELED,new Bundle());return;
        }
        active=new QaSession(SystemClock::elapsedRealtime,120000);
        start();
    }
    private void capture(String id) throws Exception {
        ArrayBlockingQueue<Bitmap> result=new ArrayBlockingQueue<>(1);
        runOnMainSync(()->{
            if(!screen.current())return;
            int[] pos=new int[2];screen.view.getLocationInWindow(pos);
            int w=screen.view.getWidth(),h=screen.view.getHeight();
            if(w<=0 || h<=0 || ("landscape".equals(orientation)?w<=h:h<=w))return;
            Bitmap b=Bitmap.createBitmap(w,h,Bitmap.Config.ARGB_8888);
            PixelCopy.request(screen.getWindow(),new Rect(pos[0],pos[1],pos[0]+w,pos[1]+h),b,
                code->{if(code==PixelCopy.SUCCESS && screen.current())result.offer(b);},screen.main);
        });
        Bitmap b=result.poll(3,TimeUnit.SECONDS);
        if(b==null || !active.live())throw new IllegalStateException();
        try(FileOutputStream f=new FileOutputStream(new File(folder,id+".png"))){
            if(!b.compress(Bitmap.CompressFormat.PNG,100,f))throw new IllegalStateException();
            f.getFD().sync();
        }finally{b.recycle();}
    }
    @Override public void onStart(){
        Bundle output=new Bundle();boolean pass=false;
        try {
            File dir=getTargetContext().getExternalFilesDir(null);
            if(dir==null)throw new IllegalStateException();
            folder=new File(dir,"qa-"+UUID.randomUUID());
            if(!folder.mkdir())throw new IllegalStateException();
            output.putString("qaDirectory",folder.getName());
            Intent intent=new Intent(getTargetContext(),QaActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            screen=(QaActivity)startActivitySync(intent);
            for(String expected:QaSession.STEPS){
                String id=active.next();if(!id.equals(expected))throw new IllegalStateException();
                if(Arrays.asList("startup","faces","effects","new-music","factory","originals","city-results","logs","persisted").contains(id))capture(id);
                runOnMainSync(()->{
                    if(!screen.current()){active.stop();return;}
                    active.accept(id);
                    if(!id.equals("persisted"))screen.view.evaluateJavascript("window.qaContinue("+JSONObject.quote(id)+")",null);
                });
                if(!active.live())throw new IllegalStateException();
                steps.put(id);
            }
            pass=active.done();
        } catch(Exception e){pass=false;}
        finally {
            String stage=active.stage();active.stop();
            if(screen!=null)runOnMainSync(()->{screen.closing=true;screen.finish();});
            try {
                JSONObject report=new JSONObject().put("result",pass?"PASS":"INCOMPLETE").put("stage",stage)
                    .put("orientation",orientation).put("steps",steps).put("live",false)
                    .put("version",getTargetContext().getPackageManager().getPackageInfo(getTargetContext().getPackageName(),0).versionName);
                if(screen!=null && screen.geometry!=null)report.put("layout",screen.geometry);
                else if(pass)throw new IllegalStateException();
                if(folder==null)throw new IllegalStateException();
                try(FileOutputStream out=new FileOutputStream(new File(folder,"report.json"))){
                    out.write(report.toString().getBytes("UTF-8"));out.getFD().sync();
                }
            }catch(Exception e){pass=false;}
            output.putString("qaResult",pass?"PASS":"INCOMPLETE");output.putString("qaStage",stage);
            active=null;finish(pass?Activity.RESULT_OK:Activity.RESULT_CANCELED,output);
        }
    }
}
