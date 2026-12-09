package local.lumatess.preview;

import android.app.Activity;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.SeekBar;
import android.widget.TextView;

import java.net.Inet4Address;

/** Control tab: color and brightness for the device selected in the Device tab. */
final class ControlPanel extends ScrollView {
    private static final int INK = 0xfff4f6fb;
    private static final int MUTED = 0xffaab2c4;
    private static final int CARD = 0xff181d26;
    private static final int LINE = 0xff2b3340;
    private static final int ACCENT = 0xff6ea8ff;

    private final Activity activity;
    private final SharedPreferences preferences;
    private final SeekBar red;
    private final SeekBar green;
    private final SeekBar blue;
    private final SeekBar intensity;
    private final View swatch;
    private final TextView hex;
    private final TextView device;
    private final TextView status;
    private final Button send;
    private final Button off;
    private volatile boolean busy;

    static View create(Activity activity) {
        return new ControlPanel(activity);
    }

    private ControlPanel(Activity activity) {
        super(activity);
        this.activity = activity;
        preferences = activity.getSharedPreferences("saved-devices-v1", Activity.MODE_PRIVATE);
        setFillViewport(true);
        setBackgroundColor(0xff101319);

        LinearLayout body = new LinearLayout(activity);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(dp(18), dp(18), dp(18), dp(28));
        addView(body, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT));

        body.addView(text("Control", 22, INK, Typeface.BOLD));
        body.addView(text("Choose a mode. Switching panels does not change the device.", 14, MUTED, Typeface.NORMAL), margins(0, dp(4), 0, dp(14)));

        android.widget.Spinner mode = new android.widget.Spinner(activity);
        mode.setContentDescription("Control mode");
        String[] labels = {"Lamp", "Clock", "Music", "Animation"};
        android.widget.ArrayAdapter<String> modes = new android.widget.ArrayAdapter<>(activity, android.R.layout.simple_spinner_dropdown_item, labels);
        mode.setAdapter(modes);
        body.addView(mode);
        LinearLayout colorCard = card(body, "Lamp");
        swatch = new View(activity);
        swatch.setBackground(rounded(0xff000000, 12));
        colorCard.addView(swatch, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(64)));
        hex = text("#000000", 14, MUTED, Typeface.NORMAL);
        hex.setTypeface(Typeface.MONOSPACE);
        colorCard.addView(hex, margins(0, dp(8), 0, dp(10)));
        red = slider(colorCard, "Red", 0xffe5484d);
        green = slider(colorCard, "Green", 0xff46a758);
        blue = slider(colorCard, "Blue", 0xff5b8def);
        intensity = slider(colorCard, "Brightness", 0xfff4f6fb);

        send = button("Set color", true);
        colorCard.addView(send, margins(0, dp(14), 0, dp(8)));
        LinearLayout quick = new LinearLayout(activity);
        Button on = button("On", false);
        Button random = button("Random", false);
        off = button("Turn off", false);
        quick.addView(on, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
        LinearLayout.LayoutParams randomParams = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1);
        randomParams.setMargins(dp(8), 0, 0, 0);
        quick.addView(random, randomParams);
        LinearLayout.LayoutParams offParams = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1);
        offParams.setMargins(dp(8), 0, 0, 0);
        quick.addView(off, offParams);
        colorCard.addView(quick);

        LinearLayout clock = card(body, "Clock");
        clock.addView(text("Local time on this phone", 14, MUTED, Typeface.NORMAL));
        android.widget.TextClock localTime = new android.widget.TextClock(activity);
        clock.addView(localTime);
        android.widget.Spinner face = new android.widget.Spinner(activity);
        face.setContentDescription("Preview face");
        face.setAdapter(new android.widget.ArrayAdapter<>(activity, android.R.layout.simple_spinner_dropdown_item, new String[]{"Digital", "Analog"}));
        android.widget.AnalogClock dial = new android.widget.AnalogClock(activity);
        clock.addView(dial, new LinearLayout.LayoutParams(dp(80),dp(80)));dial.setVisibility(View.GONE);
        clock.addView(face);
        face.setOnItemSelectedListener(new android.widget.AdapterView.OnItemSelectedListener(){
            public void onItemSelected(android.widget.AdapterView<?> p,View v,int pos,long id){dial.setVisibility(pos==1 ? View.VISIBLE : View.GONE);}
            public void onNothingSelected(android.widget.AdapterView<?> p){}
        });
        SeekBar clockLevel=slider(clock, "Clock brightness", ACCENT);
        Runnable clockPreview=()->{float alpha=clockLevel.getProgress()/255f;dial.setAlpha(alpha);localTime.setAlpha(alpha);};
        onAdjust(clockLevel,clockPreview);clockPreview.run();
        Button showClock = button("Show clock", true); showClock.setEnabled(false); clock.addView(showClock);
        clock.addView(text("Local illustration, not a device rendering. Device playback is not enabled.", 13, MUTED, Typeface.NORMAL));
        LinearLayout music = card(body, "Music visualizer");
        music.addView(text("Uses the device’s built-in microphone. No phone audio is recorded.", 14, MUTED, Typeface.NORMAL));
        music.addView(text("No verified effects installed", 14, INK, Typeface.NORMAL));
        SeekBar musicLevel=slider(music, "Music brightness", ACCENT);
        SeekBar sensitivity = slider(music, "Microphone sensitivity", ACCENT); sensitivity.setMax(100); sensitivity.setProgress(50);
        android.widget.ProgressBar sample = new android.widget.ProgressBar(activity,null,android.R.attr.progressBarStyleHorizontal);
        sample.setContentDescription("Sample signal level");music.addView(sample);
        Button pulse=button("Test pulse",false);music.addView(pulse);
        final int[] signal={0};
        Runnable meter=()->{sample.setAlpha(musicLevel.getProgress()/255f);sample.setProgress(Math.min(100,Math.round(signal[0]*(0.25f+sensitivity.getProgress()/100f))));};
        pulse.setOnClickListener(v->{signal[0]=signal[0]==72?32:72;meter.run();});
        onAdjust(musicLevel,meter);onAdjust(sensitivity,meter);
        Button startMusic = button("Start visualizer", true); startMusic.setEnabled(false); music.addView(startMusic);
        music.addView(text("Preview only. No settings are sent.", 13, MUTED, Typeface.NORMAL));
        LinearLayout animation = card(body, "Animation");
        Button browse = button("Browse Library", true); animation.addView(browse);
        browse.setOnClickListener(v -> ((MainActivity)activity).openLibrary());
        final View[] panels = {colorCard, clock, music, animation};
        for (int i=1; i<panels.length; i++) panels[i].setVisibility(View.GONE);
        mode.setOnItemSelectedListener(new android.widget.AdapterView.OnItemSelectedListener() {
            public void onItemSelected(android.widget.AdapterView<?> p, View v, int pos, long id) {
                for (int i=0; i<panels.length; i++) panels[i].setVisibility(i==pos ? View.VISIBLE : View.GONE);
            }
            public void onNothingSelected(android.widget.AdapterView<?> p) {}
        });
        LinearLayout deviceCard = card(body, "Target");
        device = text("", 14, INK, Typeface.NORMAL);
        deviceCard.addView(device);
        deviceCard.addView(text("Change the target in the Device tab.", 13, MUTED, Typeface.NORMAL), margins(0, dp(6), 0, 0));

        status = text("", 14, MUTED, Typeface.NORMAL);
        body.addView(status, margins(0, dp(14), 0, 0));

        SeekBar.OnSeekBarChangeListener listener = new SeekBar.OnSeekBarChangeListener() {
            @Override public void onProgressChanged(SeekBar bar, int progress, boolean fromUser) { preview(); }
            @Override public void onStartTrackingTouch(SeekBar bar) {}
            @Override public void onStopTrackingTouch(SeekBar bar) {}
        };
        for (SeekBar bar : new SeekBar[]{red, green, blue, intensity}) bar.setOnSeekBarChangeListener(listener);

        send.setOnClickListener(v -> sendColor(false));
        off.setOnClickListener(v -> sendColor(true));
        on.setOnClickListener(v -> {
            if (intensity.getProgress() == 0) intensity.setProgress(180);
            if (red.getProgress() == 0 && green.getProgress() == 0 && blue.getProgress() == 0) {
                red.setProgress(255); green.setProgress(255); blue.setProgress(255);
            }
            sendColor(false);
        });
        random.setOnClickListener(v -> {
            red.setProgress((int) (Math.random() * 256));
            green.setProgress((int) (Math.random() * 256));
            blue.setProgress((int) (Math.random() * 256));
            if (intensity.getProgress() == 0) intensity.setProgress(180);
            sendColor(false);
        });
        preview();
    }

    @Override public void onVisibilityAggregated(boolean visible) {
        super.onVisibilityAggregated(visible);
        if (!visible) return;
        String host = preferences.getString("preferred", null);
        device.setText(host == null ? "No device selected." : "Selected: " + host);
        if (host == null) status.setText("Select and verify a device in the Device tab first.");
    }

    private void preview() {
        int color = Color.rgb(red.getProgress(), green.getProgress(), blue.getProgress());
        swatch.setBackground(rounded(0xff000000 | color, 12));
        hex.setText(String.format("#%06X  brightness %d", color & 0xffffff, intensity.getProgress()));
    }

    private void sendColor(boolean offMode) {
        if (busy) return;
        String host = preferences.getString("preferred", null);
        if (host == null) {
            status.setText("No device selected. Use the Device tab.");
            return;
        }
        final Inet4Address target;
        try {
            target = TittleStatus.privateIP(host);
        } catch (Exception invalid) {
            status.setText("The saved device address is invalid.");
            return;
        }
        final int r = offMode ? 0 : red.getProgress();
        final int g = offMode ? 0 : green.getProgress();
        final int b = offMode ? 0 : blue.getProgress();
        final int i = offMode ? 0 : intensity.getProgress();
        busy = true;
        send.setEnabled(false);
        off.setEnabled(false);
        status.setText(offMode ? "Turning off…" : "Sending color…");
        new Thread(() -> {
            String message;
            try {
                message = TittleLink.light(activity, target, r, g, b, i);
            } catch (Exception error) {
                message = "Not sent: " + (error.getMessage() == null ? "device error." : error.getMessage());
            }
            final String result = message;
            activity.runOnUiThread(() -> {
                busy = false;
                send.setEnabled(true);
                off.setEnabled(true);
                status.setText(result);
            });
        }, "tittle-control").start();
    }

    private static void onAdjust(SeekBar bar, Runnable update){
        bar.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener(){
            public void onProgressChanged(SeekBar b,int progress,boolean fromUser){update.run();}
            public void onStartTrackingTouch(SeekBar b){} public void onStopTrackingTouch(SeekBar b){}
        });
    }

    private SeekBar slider(LinearLayout parent, String name, int color) {
        parent.addView(text(name, 13, MUTED, Typeface.NORMAL), margins(0, dp(10), 0, 0));
        SeekBar bar = new SeekBar(activity);
        bar.setMax(255);
        bar.setProgress(name.equals("Brightness") ? 180 : 128);
        bar.setContentDescription(name);
        if (android.os.Build.VERSION.SDK_INT >= 29) bar.setProgressTintList(android.content.res.ColorStateList.valueOf(color));
        parent.addView(bar, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(36)));
        return bar;
    }

    private Button button(String label, boolean primary) {
        Button button = new Button(activity);
        button.setText(label);
        button.setAllCaps(false);
        button.setTextSize(15);
        button.setTextColor(primary ? 0xff0c1017 : INK);
        button.setBackground(rounded(primary ? ACCENT : CARD, 10));
        button.setMinHeight(dp(44));
        return button;
    }

    private LinearLayout card(LinearLayout parent, String heading) {
        LinearLayout card = new LinearLayout(activity);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(16), dp(14), dp(16), dp(16));
        card.setBackground(rounded(CARD, 14));
        if (heading != null && !heading.isEmpty()) card.addView(text(heading, 15, INK, Typeface.BOLD));
        parent.addView(card, margins(0, 0, 0, dp(12)));
        return card;
    }

    private TextView text(String value, int size, int color, int style) {
        TextView view = new TextView(activity);
        view.setText(value);
        view.setTextSize(size);
        view.setTextColor(color);
        view.setTypeface(Typeface.DEFAULT, style);
        return view;
    }

    private GradientDrawable rounded(int color, int radius) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(radius));
        shape.setStroke(dp(1), LINE);
        return shape;
    }

    private LinearLayout.LayoutParams margins(int left, int top, int right, int bottom) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        params.setMargins(left, top, right, bottom);
        return params;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
