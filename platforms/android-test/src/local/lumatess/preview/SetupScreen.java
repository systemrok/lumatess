package local.lumatess.preview;

import static local.lumatess.preview.SetupLog.Event.*;

import android.app.Activity;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import java.util.Arrays;
import android.text.InputType;
import android.text.method.PasswordTransformationMethod;
import android.view.*;
import android.view.inputmethod.EditorInfo;
import android.widget.*;

/** Native-only setup controls. No credentials in the WebView, autofill or saved state. */
abstract class SetupScreen extends Activity {
    private static final int MINT=0xff9cebd9,INK=0xff10171c,FIELD=0xff202c31;
    private int dp(int n){return Math.round(n*getResources().getDisplayMetrics().density);}
    private GradientDrawable surface(int color){
        GradientDrawable d=new GradientDrawable();d.setCornerRadius(dp(14));d.setColor(color);return d;
    }
    private LinearLayout panel;
    private ScrollView scroll;
    private EditText passwordField;
    private CheckBox passwordToggle;
    // The form and its review pages share a single, non-renewable foreground draft.
    // No Bundle, retained Activity object, intent or WebView owns these values.
    private static final long DRAFT_MS=300_000;
    private final Handler draftTimer=new Handler(Looper.getMainLooper());
    private boolean editing;
    private long draftDeadline,editorDeadline;
    private final Runnable expireEditor=()->{
        if(editorDeadline==0 || isFinishing() || isDestroyed())return;
        Toast.makeText(this,"Password cleared after inactivity. Start setup again.",Toast.LENGTH_SHORT).show();
        finish();
    };
    private void cancelEditorExpiry(){
        draftTimer.removeCallbacks(expireEditor);editorDeadline=0;
    }
    private void watchIdlePassword(EditText field){
        field.addTextChangedListener(new android.text.TextWatcher(){
            public void beforeTextChanged(CharSequence s,int start,int count,int after){}
            public void onTextChanged(CharSequence s,int start,int before,int count){}
            public void afterTextChanged(android.text.Editable s){
                if(passwordField!=field)return;
                cancelEditorExpiry();
                if(draftDeadline==0 && field.length()>0){
                    editorDeadline=SystemClock.elapsedRealtime()+DRAFT_MS;
                    draftTimer.postDelayed(expireEditor,DRAFT_MS);
                }
            }
        });
    }
    private char[] draftSecret;
    String draftSsid,draftRadio;
    private int phase;
    final void step(int number){phase=number;}
    private final Runnable expireDraft=()->{
        if(draftDeadline==0 || isFinishing() || isDestroyed())return;
        Toast.makeText(this,"Wi-Fi details expired. Start setup again.",Toast.LENGTH_SHORT).show();
        finish();
    };
    final void beginDraft(){editing=true;}
    private void armDraftDeadline(){
        if(draftDeadline!=0)return;
        draftDeadline=SystemClock.elapsedRealtime()+DRAFT_MS;
        draftTimer.postDelayed(expireDraft,DRAFT_MS);
    }
    final boolean drafting(){return editing;}
    final boolean draftLive(){
        if(!drafting() || isFinishing() || isDestroyed())return false;
        if(editorDeadline!=0 && SystemClock.elapsedRealtime()>=editorDeadline){expireEditor.run();return false;}
        if(draftDeadline!=0 && SystemClock.elapsedRealtime()>=draftDeadline){expireDraft.run();return false;}
        return true;
    }
    final void stageDraft(String ssid,String radio,EditText field){
        cancelEditorExpiry();armDraftDeadline();
        forgetValues();draftSsid=ssid;draftRadio=radio;
        draftSecret=new char[field.length()];
        field.getText().getChars(0,field.length(),draftSecret,0);
    }
    final String draftPassword(){return new String(draftSecret);}
    final void restoreDraft(EditText field){
        if(draftSecret!=null)field.getText().append(java.nio.CharBuffer.wrap(draftSecret));
        forgetValues();
    }
    private void forgetValues(){
        if(draftSecret!=null)Arrays.fill(draftSecret,(char)0);
        draftSecret=null;draftSsid=null;draftRadio=null;
    }
    final void clearDraft(){
        draftTimer.removeCallbacks(expireDraft);
        forgetValues();clearPassword();
        if(drafting())panel.removeAllViews();
        editing=false;draftDeadline=0;
    }
    @Override protected void onResume(){
        super.onResume();
        // Both native screens can resume on a different link after a Settings trip.
        panel.post(()->StudioActivity.sampleNetwork(this));
        // A Handler can run late across sleep. Re-arm from elapsed time, not uptime.
        if(!draftLive())return;
        if(editorDeadline!=0){
            draftTimer.removeCallbacks(expireEditor);
            draftTimer.postDelayed(expireEditor,Math.max(0,editorDeadline-SystemClock.elapsedRealtime()));
        }
        if(draftDeadline!=0){
            draftTimer.removeCallbacks(expireDraft);
            draftTimer.postDelayed(expireDraft,Math.max(0,draftDeadline-SystemClock.elapsedRealtime()));
        }
    }
    @Override public void finish(){clearDraft();super.finish();}
    @Override protected void onDestroy(){clearDraft();super.onDestroy();}


    @Override public void onCreate(Bundle state){
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        scroll=new ScrollView(this);
        scroll.setFillViewport(true);scroll.setBackgroundColor(INK);
        getWindow().setStatusBarColor(INK);getWindow().setNavigationBarColor(INK);
        scroll.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        if(Build.VERSION.SDK_INT>=29)scroll.setImportantForContentCapture(View.IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS);
        panel=new LinearLayout(this){
            @Override protected void onMeasure(int widthSpec,int heightSpec){
                // ScrollView has already applied window insets. Set the content bounds
                // before measuring children so text wraps inside the same clip rect.
                int inset=dp(20);
                int width=MeasureSpec.getSize(widthSpec);
                int side=MeasureSpec.getMode(widthSpec)==MeasureSpec.UNSPECIFIED
                    ?inset:Math.max(inset,(width-dp(480))/2);
                if(getPaddingLeft()!=side || getPaddingTop()!=inset)
                    setPadding(side,inset,side,inset);
                super.onMeasure(widthSpec,heightSpec);
            }
        };
        panel.setOrientation(LinearLayout.VERTICAL);
        scroll.addView(panel,new ScrollView.LayoutParams(-1,-2));
        setContentView(scroll);
        if(Build.VERSION.SDK_INT>=35)scroll.setOnApplyWindowInsetsListener((v,i)->{
            android.graphics.Insets b=i.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.displayCutout()|WindowInsets.Type.ime());
            v.setPadding(b.left,b.top,b.right,b.bottom);return i;
        });
    }
    final void title(String s){
        clearPassword();panel.removeAllViews();scroll.scrollTo(0,0);
        String method=this instanceof SmartSetupActivity?"Smart setup":"AP setup";
        if(phase>0){
            int count=this instanceof SmartSetupActivity?5:6;
            method+=" · "+phase+" of "+count;
            ProgressBar bar=new ProgressBar(this,null,android.R.attr.progressBarStyleHorizontal);
            bar.setMax(count);bar.setProgress(phase);
            bar.setProgressTintList(android.content.res.ColorStateList.valueOf(MINT));
            bar.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
            panel.addView(bar,new LinearLayout.LayoutParams(-1,dp(12)));
        }
        TextView eyebrow=text(method);eyebrow.setTextSize(14);eyebrow.setTextColor(MINT);
        eyebrow.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);eyebrow.setPadding(0,0,0,dp(4));
        TextView h=text(s);h.setTextSize(27);h.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
        h.setTextColor(0xffedf2f0);h.setAccessibilityHeading(true);
        panel.setAccessibilityPaneTitle(method+": "+s);
    }
    final void busy(String heading){
        title(heading);
        ProgressBar progress=new ProgressBar(this,null,android.R.attr.progressBarStyleHorizontal);
        progress.setIndeterminate(true);
        progress.setIndeterminateTintList(android.content.res.ColorStateList.valueOf(MINT));
        progress.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        panel.addView(progress,new LinearLayout.LayoutParams(-1,dp(12)));
    }
    final TextView text(String s){
        TextView v=new TextView(this);v.setText(s);v.setTextSize(16);v.setTextColor(0xffd0dfe3);
        v.setLineSpacing(0,1.18f);v.setPadding(0,dp(9),0,dp(9));panel.addView(v);return v;
    }
    final void waterfall(String... colors){
        WaterfallView view=new WaterfallView(this,colors);
        panel.addView(view,new LinearLayout.LayoutParams(-1,dp(colors.length==1?174:colors.length==2?132:180)));
        if(colors.length!=3)return;
        // Illustration only. Highlight the color being drawn, not network progress.
        String[] names={"Blue","Orange","Purple"};
        int[] tones={0xff93bfff,0xffffb163,0xffecaafa};
        GradientDrawable[] frames=new GradientDrawable[names.length];
        LinearLayout row=new LinearLayout(this);
        row.setGravity(Gravity.CENTER);row.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        int widest=0;
        for(int i=0;i<names.length;i++){
            TextView label=new TextView(this);label.setText(names[i]);label.setTextSize(14);
            label.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);label.setTextColor(tones[i]);
            label.setGravity(Gravity.CENTER);label.setPadding(dp(6),dp(6),dp(6),dp(6));
            widest=Math.max(widest,(int)Math.ceil(label.getPaint().measureText(names[i]))+dp(20));
            frames[i]=surface(INK);label.setBackground(frames[i]);
            row.addView(label,new LinearLayout.LayoutParams(0,-2,1));
        }
        final int minWidth=widest*names.length;
        row.addOnLayoutChangeListener((v,l,t,r,b,pl,pt,pr,pb)->{
            boolean stack=r-l<minWidth;
            if(stack==(row.getOrientation()==LinearLayout.VERTICAL))return;
            row.setOrientation(stack?LinearLayout.VERTICAL:LinearLayout.HORIZONTAL);
            for(int i=0;i<row.getChildCount();i++)row.getChildAt(i).setLayoutParams(
                stack?new LinearLayout.LayoutParams(-1,-2):new LinearLayout.LayoutParams(0,-2,1));
        });
        panel.addView(row,new LinearLayout.LayoutParams(-1,-2));
        view.setPhaseListener(phase->{
            if(view.getParent()!=panel)return;
            for(int i=0;i<frames.length;i++){
                frames[i].setColor(i==phase?0xff202c31:INK);
                frames[i].setStroke(dp(1),i==phase?tones[i]:INK);
            }
        });
    }
    final void warning(){
        TextView note=text("Your Wi-Fi password is sent without encryption and can be intercepted. Don't use in a crowded area");
        note.setTextColor(0xffffcf9f);note.setBackground(surface(0xff332920));note.setPadding(dp(14),dp(12),dp(14),dp(12));
    }
    final void summary(String ssid){
        TextView home=text(ssid+"\nHome Wi-Fi");
        home.setBackground(surface(FIELD));home.setPadding(dp(14),dp(12),dp(14),dp(12));
    }
    final void details(String network,String info){
        LinearLayout group=new LinearLayout(this);
        group.setOrientation(LinearLayout.VERTICAL);
        group.setPadding(dp(14),dp(6),dp(14),dp(6));
        GradientDrawable box=surface(0xff172025);box.setStroke(dp(1),0xff354449);
        group.setBackground(box);
        LinearLayout.LayoutParams pos=new LinearLayout.LayoutParams(-1,-2);
        pos.setMargins(0,dp(10),0,dp(6));panel.addView(group,pos);
        if(!network.isEmpty()){
            TextView caption=new TextView(this);caption.setTextSize(14);caption.setTextColor(0xffa6b8bb);
            caption.setText(this instanceof SmartSetupActivity?"Current Wi-Fi":"Current hotspot");
            caption.setPadding(0,dp(6),0,dp(3));group.addView(caption);
            TextView networkName=new TextView(this);networkName.setText(network);networkName.setTextSize(19);
            networkName.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);networkName.setTextColor(0xffedf2f0);
            group.addView(networkName);
        }
        TextView body=new TextView(this);body.setText(info);body.setTextSize(15);body.setTextColor(0xffc3d7de);
        body.setVisibility(View.GONE);body.setPadding(0,0,0,dp(8));body.setLineSpacing(0,1.15f);
        Button toggle=new Button(this);toggle.setAllCaps(false);toggle.setTextColor(MINT);
        toggle.setBackgroundColor(android.graphics.Color.TRANSPARENT);toggle.setMinHeight(dp(48));
        toggle.setPadding(0,dp(6),0,dp(6));toggle.setGravity(Gravity.START|Gravity.CENTER_VERTICAL);
        toggle.setFilterTouchesWhenObscured(true);toggle.setText("Network details  ▾");
        toggle.setContentDescription("Show network details");
        toggle.setOnClickListener(v->{
            if(group.getParent()!=panel || isFinishing() || isDestroyed())return;
            boolean expand=body.getVisibility()!=View.VISIBLE;
            body.setVisibility(expand?View.VISIBLE:View.GONE);
            toggle.setText(expand?"Network details  ▴":"Network details  ▾");
            toggle.setContentDescription(expand?"Hide network details":"Show network details");
        });
        group.addView(toggle,new LinearLayout.LayoutParams(-1,-2));group.addView(body);
        panel.post(()->StudioActivity.sampleNetwork(this));
    }
    final boolean complete(SmartPolicy.Device device,SmartWifi wifi){
        return complete(device,wifi,false);
    }
    final boolean complete(SmartPolicy.Device device,SmartWifi wifi,boolean recovery){
        SetupLog log=this instanceof SmartSetupActivity?SetupLog.SMART:SetupLog.AP;
        if(device==null || !hasWindowFocus() || isFinishing() || isDestroyed() ||
            !SetupCompletion.publish(getIntent().getAction(),device,wifi,log,recovery)){
            if(device!=null)log.record(HANDOFF_UNAVAILABLE);
            return false;
        }
        log.record(HANDOFF_PUBLISHED);
        setResult(RESULT_OK);finish();return true;
    }
    final Button button(String s,Runnable action){
        Button v=new Button(this);v.setAllCaps(false);v.setText(s);v.setFilterTouchesWhenObscured(true);
        v.setOnClickListener(x->{if(v.getParent()==panel && !isFinishing() && !isDestroyed())action.run();});
        boolean quiet="Cancel".equals(s)||"Close".equals(s)||"Not yet".equals(s)||
            "Check Wi-Fi".equals(s)||"Advanced Wi-Fi settings".equals(s)||
            "Refresh access points".equals(s)||"Choose access point".equals(s);
        v.setTextColor(quiet?MINT:INK);v.setBackground(surface(quiet?FIELD:MINT));v.setMinHeight(dp(50));v.setTextSize(16);
        LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(-1,-2);p.topMargin=dp(12);
        panel.addView(v,p);return v;
    }
    final EditText input(String label,boolean password){
        return input(text(label),password);
    }
    final EditText input(TextView caption,boolean password){
        EditText e=new EditText(this);
        e.setId(View.generateViewId());caption.setLabelFor(e.getId());
        e.setSingleLine();e.setSaveEnabled(false);e.setSaveFromParentEnabled(false);
        e.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS|
            (password?InputType.TYPE_TEXT_VARIATION_PASSWORD:0));
        e.setImeOptions(EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING|EditorInfo.IME_FLAG_NO_EXTRACT_UI);
        e.setTextColor(0xfff3fbfb);e.setMinHeight(dp(52));e.setBackground(surface(FIELD));
        e.setPadding(dp(14),dp(10),dp(14),dp(10));
        panel.addView(e);
        if(password)addPasswordToggle(e);
        if(password)watchIdlePassword(e);
        return e;
    }
    final Button attachNameMenu(EditText field,Runnable choose){
        LinearLayout row=new LinearLayout(this);
        panel.removeView(field);
        panel.addView(row,new LinearLayout.LayoutParams(-1,-2));
        row.addView(field,new LinearLayout.LayoutParams(0,-2,1));
        Button arrow=new Button(this);
        arrow.setText("▾");arrow.setTextSize(20);arrow.setTextColor(MINT);
        arrow.setContentDescription("Choose a nearby 2.4 GHz Wi-Fi network");
        arrow.setBackground(surface(FIELD));arrow.setFilterTouchesWhenObscured(true);
        arrow.setVisibility(View.GONE);arrow.setOnClickListener(v->{
            if(row.getParent()==panel && !isFinishing() && !isDestroyed())choose.run();
        });
        LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(dp(52),dp(52));p.setMarginStart(dp(6));
        row.addView(arrow,p);return arrow;
    }
    final boolean hasPassword(){return passwordField!=null && passwordField.length()>0;}
    final void clearNetworkPassword(){
        hidePassword();
        if(hasPassword())passwordField.setText("");
    }
    private void addPasswordToggle(EditText field){
        passwordField=field;
        CheckBox toggle=new CheckBox(this);
        passwordToggle=toggle;
        toggle.setText("Show password");toggle.setTextColor(0xffd0dfe3);toggle.setTextSize(16);
        toggle.setButtonTintList(android.content.res.ColorStateList.valueOf(MINT));
        toggle.setMinHeight(dp(48));toggle.setFilterTouchesWhenObscured(true);
        toggle.setSaveEnabled(false);toggle.setSaveFromParentEnabled(false);
        toggle.setOnCheckedChangeListener((button,show)->{
            if(field!=passwordField)return;
            if(show && (!hasWindowFocus() || isFinishing() || isDestroyed())){button.setChecked(false);return;}
            // Keep the keyboard in password mode; only change how the field is drawn.
            int start=field.getSelectionStart(),end=field.getSelectionEnd();
            field.setTransformationMethod(show?null:PasswordTransformationMethod.getInstance());
            if(start>=0 && end>=0)field.setSelection(start,end);
        });
        panel.addView(toggle,new LinearLayout.LayoutParams(-2,-2));
    }
    private void hidePassword(){
        if(passwordToggle!=null)passwordToggle.setChecked(false);
    }
    @Override public void onWindowFocusChanged(boolean focused){
        super.onWindowFocusChanged(focused);
        if(!focused)hidePassword();
    }
    private void clearPassword(){
        hidePassword();passwordToggle=null;cancelEditorExpiry();
        if(passwordField!=null){passwordField.setText("");passwordField=null;}
    }
    // Only a permission dialog or an explicitly launched settings trip may
    // suspend the editor. Never restore a revealed password on return.
    boolean expectedPause(){return false;}
    @Override protected void onPause(){
        hidePassword();
        if(drafting() && !expectedPause() && !isFinishing())finish();
        super.onPause();
    }
}