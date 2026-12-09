package local.lumatess.preview;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.RouteInfo;
import android.os.Build;
import android.text.Editable;
import android.text.InputFilter;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.io.IOException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.Socket;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Timer;
import java.util.TimerTask;
import java.util.concurrent.TimeUnit;

/** Construction, local settings and tab changes never initiate network requests. */
public final class DevicePanel extends ScrollView {
    private static final int FG = 0xffeef6f4, MUTED = 0xffa8bcb9;
    private final Activity activity;
    private final SharedPreferences preferences;
    private final SavedDevices devices;
    private final EditText address;
    private final Button check, discover;
    private final TextView status, scanStatus, preference;
    private final LinearLayout results, savedList;
    private AlertDialog dialog;
    private SavedDevices.Request scanning;
    private Socket pending; // owned by UI thread; closing it also cancels a blocked worker

    public static View create(Activity a) { return new DevicePanel(a); }

    private DevicePanel(Activity a) {
        super(a); activity = a;
        preferences = a.getSharedPreferences("saved-devices-v1",Activity.MODE_PRIVATE);
        devices = new SavedDevices(preferences.getAll());
        LinearLayout body = new LinearLayout(a); body.setOrientation(LinearLayout.VERTICAL);
        int pad = dp(16);
        body.setPadding(pad,pad,pad,pad); body.setFocusableInTouchMode(true); addView(body);
        LinearLayout connect = card(body,"Connect to a device");
        TextView caption = label(connect,"Device address",14,FG);
        address = new EditText(a); address.setId(View.generateViewId()); caption.setLabelFor(address.getId());
        address.setSingleLine(true); address.setHint("e.g. 192.168.1.42");
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        address.setTextColor(FG); address.setHintTextColor(MUTED); address.setSaveEnabled(false);
        address.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        address.setFilters(new InputFilter[]{new InputFilter.LengthFilter(64)}); connect.addView(address);
        if (devices.preferred() != null) address.setText(devices.preferred());
        check = button(connect,"Probe and select",v -> { if (pending != null) cancelPending(); else startCheck(); });
        preference = label(connect,"",14,MUTED);
        status = label(connect,"",14,MUTED);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        showMessage(status,"");
        LinearLayout scan = card(body,"Discover on the LAN");
        discover = button(scan,"Discover devices",v -> { if (scanning != null) cancelPending(); else startDiscovery(); });
        scanStatus = label(scan,"",14,MUTED);
        scanStatus.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        showMessage(scanStatus,"");
        results = column(scan);
        savedList = column(card(body,"Saved devices"));
        drawSaved();
        address.addTextChangedListener(new TextWatcher() {
            public void beforeTextChanged(CharSequence s,int start,int count,int after) {}
            public void onTextChanged(CharSequence s,int start,int before,int count) {
                cancelPending(); showMessage(status,"");
            }
            public void afterTextChanged(Editable e) {}
        });
    }

    private LinearLayout column(LinearLayout parent) {
        LinearLayout c = new LinearLayout(activity); c.setOrientation(LinearLayout.VERTICAL); parent.addView(c); return c;
    }
    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }
    private LinearLayout card(LinearLayout parent,String title) {
        LinearLayout panel = new LinearLayout(activity); panel.setOrientation(LinearLayout.VERTICAL);
        android.graphics.drawable.GradientDrawable surface = new android.graphics.drawable.GradientDrawable();
        surface.setColor(0xff222d32); surface.setStroke(dp(1),0xff405157); surface.setCornerRadius(dp(6));
        panel.setBackground(surface); panel.setPadding(dp(16),dp(12),dp(16),dp(12));
        LinearLayout.LayoutParams bounds = new LinearLayout.LayoutParams(-1,-2);
        if (parent.getChildCount() > 0) bounds.topMargin = dp(14);
        parent.addView(panel,bounds);
        TextView heading = label(panel,title,20,FG); heading.setTypeface(android.graphics.Typeface.DEFAULT_BOLD); heading.setAccessibilityHeading(true);
        return panel;
    }
    private void showMessage(TextView view,String text) {
        view.setVisibility(text.isEmpty() ? View.GONE : View.VISIBLE); view.setText(text);
    }
    private Button button(LinearLayout parent,String text,View.OnClickListener action) {
        Button b = new Button(activity); b.setText(text); b.setAllCaps(false); b.setOnClickListener(action); parent.addView(b); return b;
    }
    private boolean visible() { return isAttachedToWindow() && isShown() && getWindowVisibility() == View.VISIBLE; }

    private void persist() {
        // This preference file contains only our directory; update entries and selection together.
        SharedPreferences.Editor edit = preferences.edit().clear();
        for (Map.Entry<String,String> e : devices.snapshot().entrySet()) edit.putString(e.getKey(),e.getValue());
        edit.apply(); drawSaved();
    }
    private void drawSaved() {
        String ip = devices.preferred();
        preference.setText(ip == null ? "No device selected." : "Selected: " + devices.names().get(ip) + " · " + ip);
        savedList.removeAllViews();
        if (devices.names().isEmpty()) label(savedList,"No saved devices yet.",16,MUTED);
        for (Map.Entry<String,String> e : devices.names().entrySet()) {
            String host = e.getKey(), name = e.getValue();
            label(savedList,name,18,FG);
            label(savedList,host,16,MUTED);
            button(savedList,"Use device",v -> { address.setText(host); startCheck(); smoothScrollTo(0,0); }).setContentDescription("Use device " + name + " at " + host);
            button(savedList,"Rename",v -> rename(host,name)).setContentDescription("Rename " + name + " at " + host);
            button(savedList,"Remove",v -> forget(host,name)).setContentDescription("Remove " + name + " at " + host);
        }
    }
    private void rename(String host,String name) {
        cancelPending();
        EditText input = new EditText(activity); input.setSingleLine(true); input.setText(name); input.selectAll();
        input.setFilters(new InputFilter[]{new InputFilter.LengthFilter(SavedDevices.MAX_NAME)});
        dialog = new AlertDialog.Builder(activity).setTitle("Rename " + host).setView(input)
                .setNegativeButton("Cancel",null).setPositiveButton("Save",null).show();
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
            if (!visible()) return;
            if (!devices.rename(host,input.getText().toString())) { input.setError("Enter a printable name."); return; }
            persist(); dialog.dismiss();
        });
    }
    private void forget(String host,String name) {
        cancelPending();
        dialog = new AlertDialog.Builder(activity).setTitle("Remove " + name + "?")
                .setMessage("Remove " + host + (host.equals(devices.preferred()) ? " and clear your preferred device?" : " from saved devices?"))
                .setNegativeButton("Cancel",null).setPositiveButton("Remove",(d,w) -> {
                    if (!visible() || !devices.forget(host)) return;
                    if (address.getText().toString().equals(host)) address.setText("");
                    persist();
                }).show();
    }

    private TextView label(LinearLayout body,String text,int size,int color) {
        TextView view = new TextView(activity); view.setText(text); view.setTextSize(size); view.setTextColor(color);
        int gap = Math.round(6 * getResources().getDisplayMetrics().density); view.setPadding(0,gap,0,gap);
        body.addView(view); return view;
    }

    private void startCheck() {
        if (!visible()) return;
        cancelPending();
        final SavedDevices.Request request;
        try { request = devices.beginCheck(address.getText().toString()); }
        catch (IOException e) { showMessage(status,e.getMessage()); return; }
        final Inet4Address target = request.target;
        final Socket socket = new Socket(Proxy.NO_PROXY); // unconnected, never use a system proxy
        pending = socket; check.setText("Cancel check");
        showMessage(status,"Probing…");
        new Thread(() -> {
            TittleStatus.Reply verified = null;
            String result;
            Timer watchdog = new Timer("tittle-status-deadline",true);
            long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(TittleStatus.BUDGET_MS);
            try {
                watchdog.schedule(new TimerTask() { @Override public void run() { closeSocket(socket); } },TittleStatus.BUDGET_MS);
                ConnectivityManager cm = activity.getSystemService(ConnectivityManager.class);
                Network network = cm == null ? null : cm.getActiveNetwork();
                Inet4Address local = WifiPeer.require(cm,network,target);
                if (request.getAsBoolean()) throw new IOException("Check cancelled.");
                network.bindSocket(socket); // fails closed; no process-wide binding or default socket fallback
                socket.bind(new InetSocketAddress(local,0));
                socket.connect(new InetSocketAddress(target,TittleStatus.PORT),TittleStatus.remaining(deadline));
                if (!local.equals(WifiPeer.require(cm,network,target))) throw new IOException("Wi-Fi address changed.");
                TittleStatus.Reply reply = TittleStatus.exchange(socket,deadline);
                if (!local.equals(WifiPeer.require(cm,network,target))) throw new IOException("Wi-Fi address changed.");
                TittleStatus.remaining(deadline);
                verified = reply;
                result = "Firmware v." + reply.firmware;
            } catch (IOException | RuntimeException e) {
                if (System.nanoTime() >= deadline) result = "No status: the check timed out.";
                else if (e instanceof SecurityException) result = "No status: Wi-Fi access was denied.";
                else result = "No status: " + (e.getMessage() == null ? "connection or reply rejected." : e.getMessage());
            } finally { watchdog.cancel(); closeSocket(socket); }
            final String message = result;
            final TittleStatus.Reply reply = verified;
            activity.runOnUiThread(() -> {
                if (pending != socket) return;
                if (!visible()) { cancelPending(); return; }
                pending = null; check.setText("Probe and select");
                if (reply != null) {
                    if (!devices.verified(request,reply)) return;
                    persist();
                } else if (!devices.finish(request)) return;
                showMessage(status,message);
            });
        },"tittle-status").start();
    }

    private void startDiscovery() {
        if (!visible()) return;
        cancelPending();
        SavedDevices.Request request = devices.beginDiscovery(); scanning = request;
        discover.setText("Cancel discovery"); results.removeAllViews(); showMessage(scanStatus,"Scanning…");
        new Thread(() -> {
            LinkedHashSet<String> candidates = new LinkedHashSet<>();
            String message;
            try {
                List<String> found = WifiDiscovery.discover(activity,request);
                // Discovery is not status evidence. Validate its addresses even for use as field suggestions.
                for (String host : found) candidates.add(TittleStatus.privateIP(host).getHostAddress());
                message = candidates.isEmpty() ? "No replies. Probe an address directly."
                        : "Found " + candidates.size() + ".";
            } catch (IOException | RuntimeException e) {
                candidates.clear(); message = "Discovery failed: " + (e.getMessage() == null ? "no results available." : e.getMessage());
            }
            final String summary = message;
            activity.runOnUiThread(() -> {
                if (scanning != request) return;
                if (!visible()) { cancelPending(); return; }
                if (!devices.finish(request)) return;
                scanning = null; discover.setText("Discover devices"); showMessage(scanStatus,summary);
                for (String host : candidates) button(results,"Use address " + host,v -> {
                    address.setText(host); smoothScrollTo(0,0); check.requestFocus();
                });
            });
        },"tittle-discovery").start();
    }

    private static void closeSocket(Socket s) { try { s.close(); } catch (IOException ignored) {} }
    private void cancelPending() {
        devices.cancel();
        if (pending != null) {
            Socket s = pending; pending = null; closeSocket(s);
            check.setText("Probe and select"); showMessage(status,"Check cancelled.");
        }
        if (scanning != null) {
            scanning = null; discover.setText("Discover devices"); showMessage(scanStatus,"Discovery cancelled.");
        }
    }
    @Override public void onVisibilityAggregated(boolean visible) {
        super.onVisibilityAggregated(visible);
        if (!visible) cancelPending();
    }
    @Override protected void onDetachedFromWindow() {
        cancelPending();
        if (dialog != null) dialog.dismiss();
        super.onDetachedFromWindow();
    }
}
