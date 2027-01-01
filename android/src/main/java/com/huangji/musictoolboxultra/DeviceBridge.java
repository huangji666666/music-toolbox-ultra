package com.huangji.musictoolboxultra;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.Window;
import android.view.WindowInsetsController;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebView;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** The document picker owns the file grant. The web page never receives a path or URI. */
final class DeviceBridge {
    static final int NOTIFICATIONS = 12;
    private static final int CREATE = 13, OPEN = 14, EXPORT_DIAGNOSTIC = 16;
    private static final int LIMIT = 8 * 1024 * 1024;
    private final Activity host;
    private final View root;
    private final SharedPreferences prefs;
    private final DisplayPerformance display;
    private final ExecutorService files = Executors.newSingleThreadExecutor();
    private WebMessagePort port;
    private WebView page;
    private View fullscreen;
    private String pendingText;
    private DiagnosticExport diagnostic;
    private int picker, top;
    private volatile float topCssPx;
    private boolean visible, requestingNotification;

    DeviceBridge(Activity host, View root) {
        this.host = host;
        this.root = root;
        prefs = host.getSharedPreferences("appearance", Activity.MODE_PRIVATE);
        display = new DisplayPerformance(host.getWindow(), this::post);
        files.execute(() -> DiagnosticProvider.prune(host));
    }

    private boolean night() {
        return (host.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
                == Configuration.UI_MODE_NIGHT_YES;
    }

    void prepare(WebView view) {
        String mode = prefs.getString("mode", "light");
        boolean dark = "auto".equals(mode) ? night() : "dark".equals(mode);
        int color = prefs.getInt(dark ? "dark" : "light", dark ? 0xff171e2b : 0xfff4f8fe);
        apply(view, color);
    }

    @SuppressWarnings("deprecation")
    private void apply(WebView view, int color) {
        boolean light = Color.luminance(color) > .4f;
        root.setBackgroundColor(color);
        view.setBackgroundColor(color);
        Window window = host.getWindow();
        if (Build.VERSION.SDK_INT < 35) {
            window.setStatusBarColor(Build.VERSION.SDK_INT >= 30 ? Color.TRANSPARENT : color);
            if (Build.VERSION.SDK_INT >= 27) window.setNavigationBarColor(color);
        }
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = window.getInsetsController();
            int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS |
                    WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            if (controller != null) controller.setSystemBarsAppearance(light ? mask : 0, mask);
        } else {
            int mask = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            if (Build.VERSION.SDK_INT >= 27) mask |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            int old = root.getSystemUiVisibility();
            root.setSystemUiVisibility(light ? old | mask : old & ~mask);
        }
    }

    void topInset(int pixels) {
        topCssPx = pixels / host.getResources().getDisplayMetrics().density;
        if (top == pixels) return;
        top = pixels;
        if (port != null) send("inset", Integer.toString(top));
    }

    // Read by WebView's request thread before the page's message port is attached.
    float topInsetCssPx() {
        return topCssPx;
    }

    void requestRefreshRate() {
        if (!visible) return;
        if (page == null) display.request(null);
        else display.attach(fullscreen == null ? page : fullscreen);
    }

    void presentation(View view) {
        fullscreen = view;
        requestRefreshRate();
    }

    void attach(WebView view) {
        if (view == page) return;
        detach();
        page = view;
        requestRefreshRate();
        WebMessagePort[] pair = view.createWebMessageChannel();
        port = pair[0];
        port.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
            @Override public void onMessage(WebMessagePort source, WebMessage message) {
                if (source != port || view != page) return;
                String body = message.getData();
                if (body == null || body.length() > LIMIT * 2 + 100) return;
                try {
                    JSONObject data = new JSONObject(body);
                    String action = data.getString("action");
                    if ("diagnosticChunk".equals(action)) {
                        // Continue only the current, user-initiated ZIP transfer.
                        if (picker == 0 && diagnostic != null) diagnostic.accept(data);
                        return;
                    }
                    if ("diagnostic".equals(action)) {
                        chooseDiagnostic(data, visible && view.isShown());
                        return;
                    }
                    if (!visible) return;
                    if ("status".equals(action)) {
                        status();
                    } else if ("theme".equals(action)) {
                        String mode = data.getString("mode"), hex = data.getString("color");
                        if (!hex.matches("#[0-9a-fA-F]{6}") || !mode.matches("auto|light|dark")) return;
                        int color = Color.parseColor(hex);
                        String palette = Color.luminance(color) > .4f ? "light" : "dark";
                        prefs.edit().putString("mode", mode).putInt(palette, color).apply();
                        apply(view, color);
                    } else if (view.isShown() && "notifications".equals(action)) {
                        if (!requestNotifications(true)) status();
                    } else if (view.isShown() && "selection".equals(action)) {
                        view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                    } else if (view.isShown() && "save".equals(action)) {
                        choose(data.getString("text"));
                    } else if (view.isShown() && "open".equals(action)) {
                        choose(null);
                    }
                } catch (JSONException ignored) { /* Unknown messages have no effect. */ }
            }
        });
        view.postWebMessage(new WebMessage("ultra:device", new WebMessagePort[]{pair[1]}), Uri.parse(LocalSite.HOME));
    }

    private boolean allowed(String permission) {
        return host.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    boolean requestNotifications(boolean explicit) {
        if (requestingNotification) return true;
        if (Build.VERSION.SDK_INT < 33 || allowed(Manifest.permission.POST_NOTIFICATIONS) ||
                (!explicit && prefs.getBoolean("notificationAsked", false))) return false;
        requestingNotification = true;
        prefs.edit().putBoolean("notificationAsked", true).apply();
        host.requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTIFICATIONS);
        return true;
    }

    void notificationResult() {
        requestingNotification = false;
        status();
    }

    private String outputs() {
        AudioManager audio = host.getSystemService(AudioManager.class);
        if (audio == null) return "";
        for (AudioDeviceInfo device : audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
            switch (device.getType()) {
                case AudioDeviceInfo.TYPE_BLUETOOTH_A2DP:
                case AudioDeviceInfo.TYPE_BLE_HEADSET:
                case AudioDeviceInfo.TYPE_BLE_SPEAKER:
                    return "已连接蓝牙音频设备";
                case AudioDeviceInfo.TYPE_WIRED_HEADPHONES:
                case AudioDeviceInfo.TYPE_WIRED_HEADSET:
                case AudioDeviceInfo.TYPE_USB_DEVICE:
                case AudioDeviceInfo.TYPE_USB_HEADSET:
                    return "已连接有线音频设备";
                default: break;
            }
        }
        return "本机";
    }

    void status() {
        if (port == null) return;
        PackageInfo webView = WebView.getCurrentWebViewPackage();
        try {
            JSONObject data = new JSONObject().put("type", "device")
                    .put("mic", allowed(Manifest.permission.RECORD_AUDIO))
                    .put("notifications", Build.VERSION.SDK_INT < 33 || allowed(Manifest.permission.POST_NOTIFICATIONS))
                    .put("night", night()).put("model", Build.MANUFACTURER + " " + Build.MODEL)
                    .put("android", Build.VERSION.RELEASE).put("abi", Build.SUPPORTED_ABIS[0])
                    .put("webview", webView == null ? "" : webView.versionName)
                    .put("topInset", top).put("notificationAsked", prefs.getBoolean("notificationAsked", false))
                    .put("output", outputs());
            display.describe(data);
            post(data);
        } catch (JSONException impossible) { throw new IllegalStateException(impossible); }
    }

    private void post(JSONObject data) {
        if (port != null) port.postMessage(new WebMessage(data.toString()));
    }

    private void send(String type, String text) {
        if (port == null) return;
        try {
            JSONObject result = new JSONObject().put("type", type)
                    .put(type.equals("error") ? "message" : "text", text);
            port.postMessage(new WebMessage(result.toString()));
        } catch (JSONException impossible) { throw new IllegalStateException(impossible); }
    }

    private void choose(String text) {
        if (picker != 0 || diagnostic != null) return;
        if (text != null && text.getBytes(StandardCharsets.UTF_8).length > LIMIT) {
            send("error", "备份超过 8 MB");
            return;
        }
        pendingText = text;
        picker = text == null ? OPEN : CREATE;
        Intent intent = new Intent(text == null ? Intent.ACTION_OPEN_DOCUMENT : Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE).setType(text == null ? "*/*" : "application/json");
        if (text != null) intent.putExtra(Intent.EXTRA_TITLE, "Music-Toolbox-" + LocalDate.now() + ".json");
        try {
            host.startActivityForResult(intent, picker);
        } catch (ActivityNotFoundException | SecurityException failure) {
            picker = 0;
            pendingText = null;
            send("error", "无法打开系统文件选择器");
        }
    }

    private void chooseDiagnostic(JSONObject request, boolean foreground) throws JSONException {
        int id = request.getInt("id"), bytes = request.getInt("bytes");
        String filename = request.optString("filename");
        if (filename.isEmpty()) {
            filename = "MTU-Diagnostic-" + LocalDateTime.now()
                    .format(DateTimeFormatter.ofPattern("yyyy-MM-dd_HH-mm-ss", Locale.ROOT)) + ".zip";
        }
        if (!foreground || picker != 0 || diagnostic != null || bytes < 4 ||
                bytes > DiagnosticExport.MAX_BYTES || !filename.matches(DiagnosticProvider.NAME)) {
            post(new JSONObject().put("type", "diagnostic").put("id", id).put("status", "error"));
            return;
        }
        diagnostic = new DiagnosticExport(id, bytes, host, files, data -> {
            if (!"read".equals(data.optString("status"))) diagnostic = null;
            post(data);
        });
        if (request.optBoolean("share")) {
            diagnostic.share(filename);
            return;
        }
        picker = EXPORT_DIAGNOSTIC;
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE).setType(DiagnosticProvider.MIME)
                .putExtra(Intent.EXTRA_TITLE, filename);
        try {
            host.startActivityForResult(intent, picker);
        } catch (ActivityNotFoundException | SecurityException unavailable) {
            picker = 0;
            diagnostic.fail();
        }
    }

    void result(int code, int resultCode, Intent data) {
        if (code != picker || picker == 0) return;
        String text = pendingText;
        picker = 0;
        pendingText = null;
        if (code == EXPORT_DIAGNOSTIC) {
            Uri target = data != null ? data.getData() : null;
            if (resultCode != Activity.RESULT_OK) diagnostic.cancel();
            else if (target == null || !"content".equals(target.getScheme())) diagnostic.fail();
            else diagnostic.open(target);
            return;
        }
        if (resultCode != Activity.RESULT_OK || data == null) return;
        Uri file = data.getData();
        if (file == null || !"content".equals(file.getScheme())) {
            send("error", "请选择有效的备份文件");
            return;
        }
        WebMessagePort request = port;
        files.execute(() -> {
            try {
                if (code == CREATE) {
                    try (OutputStream out = host.getContentResolver().openOutputStream(file,"wt")) {
                        if (out == null) throw new IOException();
                        out.write(text.getBytes(StandardCharsets.UTF_8));
                    }
                    host.runOnUiThread(() -> { if (port == request) send("saved", ""); });
                } else {
                    try (InputStream in = host.getContentResolver().openInputStream(file)) {
                        if (in == null) throw new IOException();
                        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                        byte[] buffer = new byte[16384];
                        for (int n; (n = in.read(buffer)) != -1;) {
                            if (bytes.size() + n > LIMIT) throw new IOException();
                            bytes.write(buffer, 0, n);
                        }
                        String json = bytes.toString("UTF-8");
                        host.runOnUiThread(() -> { if (port == request) send("backup", json); });
                    }
                }
            } catch (IOException | RuntimeException failure) {
                host.runOnUiThread(() -> {
                    if (port == request) send("error", code == CREATE ? "备份保存失败" : "读取失败，请选择 8 MB 以内的备份");
                });
            }
        });
    }

    void pause() {
        visible = false;
        if (diagnostic != null && diagnostic.sharing()) diagnostic.cancel();
        display.detach();
    }

    void resume() {
        visible = true;
        requestRefreshRate();
        status();
    }

    void detach() {
        display.detach();
        if (diagnostic != null) diagnostic.close();
        diagnostic = null;
        if (port != null) port.close();
        port = null;
        page = null;
        fullscreen = null;
        pendingText = null;
        picker = 0;
    }

    void destroy() {
        detach();
        files.shutdown();
    }
}
