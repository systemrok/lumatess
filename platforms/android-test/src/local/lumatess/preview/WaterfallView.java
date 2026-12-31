package local.lumatess.preview;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.*;
import android.os.SystemClock;
import android.view.View;
import java.io.*;
import java.util.concurrent.Executors;
import java.util.concurrent.Executor;
import java.util.function.IntConsumer;

/** Illustration only. Its clock never advances a setup step. */
final class WaterfallView extends View {
    private static final Executor DECODER=Executors.newSingleThreadExecutor();
    private static final int W=252,H=222;
    private static final int TICK_MS=11,POSTER=42,FRAMES=100,PHASE_TICKS=2*FRAMES;
    private final String[] colors;
    private final Bitmap[] sheets;
    private final Paint paint=new Paint(Paint.ANTI_ALIAS_FLAG|Paint.FILTER_BITMAP_FLAG);
    private final Rect cell=new Rect();
    private final Paint casing=new Paint(Paint.ANTI_ALIAS_FLAG|Paint.FILTER_BITMAP_FLAG);
    private final Paint arrow=new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Bitmap shell=enclosure();
    private final RectF dest=new RectF();
    private final boolean sequence;
    private long started;
    private volatile int generation;
    private static final int UNSET=-2;
    private IntConsumer phaseListener;
    private int currentPhase=-1,deliveredPhase=UNSET;
    // Read only the latest listener/phase; never change parent labels during draw.
    private final Runnable notifyPhase=()->{
        if(!isAttachedToWindow() || phaseListener==null || deliveredPhase==currentPhase)return;
        deliveredPhase=currentPhase;
        phaseListener.accept(currentPhase);
    };

    // UI thread. -1 means no highlighted label, including while loading.
    void setPhaseListener(IntConsumer listener){
        if(phaseListener==listener)return;
        phaseListener=listener;
        deliveredPhase=UNSET;
        postPhase();
    }
    private void updatePhase(int next){
        if(currentPhase==next)return;
        currentPhase=next;
        postPhase();
    }
    private void postPhase(){
        removeCallbacks(notifyPhase);
        if(isAttachedToWindow() && phaseListener!=null)post(notifyPhase);
    }
    WaterfallView(Context context,String... colors){
        super(context);
        this.colors=colors;sequence=colors.length==3;sheets=new Bitmap[colors.length];
        setContentDescription("Waterfall animation: "+String.join(", then ",colors));
        setBackgroundColor(0xff10171c);
        paint.setXfermode(new PorterDuffXfermode(PorterDuff.Mode.SCREEN));
        arrow.setColor(0xff9be4cf);
        arrow.setStrokeCap(Paint.Cap.ROUND);
    }
    // The projected LED sheets are RGB on black. Draw the enclosure once at
    // the storyboard's reference size, then screen each light cell over it.
    // Still receipt illustration. No decoder, timer or native device action.
    static Bitmap receiptImage(boolean lit){
        Bitmap image=enclosure();
        if(!lit)return image;
        Canvas canvas=new Canvas(image);
        Paint dot=new Paint(Paint.ANTI_ALIAS_FLAG);
        for(int z=7;z>=0;z--)for(int y=0;y<8;y++)for(int x=0;x<8;x++){
            float left=191+23.7f*(x-3.5f)+12.2f*(z-3.5f);
            float top=155-24.8f*(y-3.5f)-7.4f*(z-3.5f)+3.1f*(x-3.5f);
            dot.setColor(0x1820ff69);canvas.drawCircle(left,top,10,dot);
            dot.setColor(0x4820ff69);canvas.drawCircle(left,top,5,dot);
            dot.setColor(0xff82ffa2);canvas.drawCircle(left,top,2.4f,dot);
        }
        return image;
    }
    private static Bitmap enclosure(){
        Bitmap body=Bitmap.createBitmap(381,334,Bitmap.Config.ARGB_8888);
        Canvas c=new Canvas(body);Paint p=new Paint(Paint.ANTI_ALIAS_FLAG);
        float a=-.66f,b=7.66f;
        face(c,p,0xff111621,0xff687680,a,a,a,b,a,a,b,b,a,a,b,a);
        face(c,p,0xff18212a,0xff4c5964,b,a,a,b,a,b,b,b,b,b,b,a);
        face(c,p,0xff21292e,0xff899092,a,b,a,b,b,a,b,b,b,a,b,b);
        for(int z=0;z<8;z++)for(int y=0;y<8;y++)face(c,p,0,0xff232b30,0,y,z,7,y,z);
        face(c,p,0xff9f9485,0xff8d8985,a,a,a,b,a,a,b,a-.5f,a,a,a-.5f,a);
        face(c,p,0xff6b665f,0xff8d8985,b,a,a,b,a,b,b,a-.5f,b,b,a-.5f,a);
        return body;
    }
    private static void face(Canvas c,Paint p,int fill,int edge,float... points){
        Path path=new Path();
        for(int i=0;i<points.length;i+=3){
            float x=points[i]-3.5f,y=points[i+1]-3.5f,z=points[i+2]-3.5f;
            float left=191+23.7f*x+12.2f*z,top=155-24.8f*y-7.4f*z+3.1f*x;
            if(i==0)path.moveTo(left,top);else path.lineTo(left,top);
        }
        if(fill!=0){path.close();p.setStyle(Paint.Style.FILL);p.setColor(fill);c.drawPath(path,p);}
        p.setStyle(Paint.Style.STROKE);p.setColor(edge);c.drawPath(path,p);
    }
    @Override protected void onAttachedToWindow(){
        super.onAttachedToWindow();int ticket=++generation;
        postPhase();
        DECODER.execute(()->{
            // Half-size multi-cue grids: 126 × 111 per cell. At most three
            // ARGB grids (~16 MiB), or one full grid (~22 MiB); no frame copies.
            BitmapFactory.Options options=new BitmapFactory.Options();
            options.inSampleSize=colors.length==1?1:2;options.inScaled=false;
            for(int i=0;i<colors.length;i++){
                if(ticket!=generation)return;
                final int index=i;
                try(InputStream input=getContext().getAssets().open("setup/"+colors[i]+".webp")){
                    Bitmap sheet=BitmapFactory.decodeStream(input,null,options);
                    if(sheet==null || sheet.getWidth()!=10*W/options.inSampleSize || sheet.getHeight()!=10*H/options.inSampleSize)return;
                    post(()->{
                        if(ticket!=generation)return;
                        sheets[index]=sheet;started=SystemClock.uptimeMillis();invalidate();
                    });
                }catch(IOException|RuntimeException missing){return;} // Instructions remain available.
            }
        });
    }
    @Override protected void onDetachedFromWindow(){
        generation++;
        removeCallbacks(notifyPhase);
        currentPhase=-1;
        deliveredPhase=UNSET;
        java.util.Arrays.fill(sheets,null);super.onDetachedFromWindow();
    }
    @Override public void onVisibilityAggregated(boolean visible){
        super.onVisibilityAggregated(visible);
        if(visible)invalidate();else updatePhase(-1);
    }
    private void drawArrow(Canvas canvas,float gap){
        float x=getWidth()/2f,y=getHeight()/2f,r=gap*.3f;
        arrow.setStrokeWidth(gap/16);
        canvas.drawLine(x-r,y,x+r,y,arrow);
        canvas.drawLine(x+r,y,x+r*.4f,y-r*.6f,arrow);
        canvas.drawLine(x+r,y,x+r*.4f,y+r*.6f,arrow);
    }
    @Override protected void onDraw(Canvas canvas){
        boolean motion=ValueAnimator.areAnimatorsEnabled();
        boolean running=motion && isShown() && getWindowVisibility()==VISIBLE && sheets[sheets.length-1]!=null;
        long tick=running?(SystemClock.uptimeMillis()-started)/TICK_MS:0;
        int phase=sequence && running?(int)((tick/PHASE_TICKS)%colors.length):-1;
        updatePhase(phase);
        // Keep the full-size blue stage while the other sheets decode.
        int count=sequence && motion?1:sheets.length;
        // Start lit without shortening the first color's two cycles.
        int frame=(int)((tick+POSTER)%FRAMES);
        float gap=count==2?Math.min(32f*getResources().getDisplayMetrics().density,getWidth()*.16f):0;
        float slot=(getWidth()-gap)/count;
        float w=Math.min(slot*.96f,getHeight()*W/(float)H),h=w*H/W;
        float y=(getHeight()-h)/2;
        for(int i=0;i<count;i++){
            Bitmap sheet=sheets[phase>=0?phase:i];
            float x=(i+.5f)*slot+i*gap-w/2;
            dest.set(x,y,x+w,y+h);canvas.drawBitmap(shell,null,dest,casing);
            if(sheet==null)continue;
            int cw=sheet.getWidth()/10,ch=sheet.getHeight()/10,x0=frame%10*cw,y0=frame/10*ch;
            cell.set(x0,y0,x0+cw,y0+ch);
            canvas.drawBitmap(sheet,cell,dest,paint);
        }
        if(gap>0)drawArrow(canvas,gap);
        if(running)postInvalidateOnAnimation();
    }
}
