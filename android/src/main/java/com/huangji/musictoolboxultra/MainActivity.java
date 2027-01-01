package com.huangji.musictoolboxultra;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.res.Configuration;
import android.content.pm.PackageManager;
import android.graphics.Insets;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JsResult;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;
import android.window.OnBackInvokedDispatcher;

public final class MainActivity extends Activity {
    private static final int RECORD = 1;
    private static final int OPEN_DIAGNOSTIC = 15;
    private static final String MICROPHONE = Manifest.permission.RECORD_AUDIO;
    private FrameLayout root;
    private WebView page;
    private PlaybackFocus playback;
    private DeviceBridge device;
    private UpdateBridge updates;
    private BeatBridge beat;
    private PitchBridge pitch;
    private boolean attached;
    private PermissionRequest pendingMic;
    private ValueCallback<Uri[]> diagnosticPicker;
    private boolean started;
    private boolean offeredSettings;
    private View fullscreen;
    private WebChromeClient.CustomViewCallback fullscreenCallback;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        setVolumeControlStream(AudioManager.STREAM_MUSIC);
        playback = new PlaybackFocus(this);
        root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.surface));
        device = new DeviceBridge(this, root);
        updates = new UpdateBridge(this);
        beat = new BeatBridge(this, device);
        pitch = new PitchBridge(this);
        setContentView(root);
        installInsets();
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::back);
        }
        loadToolbox();
    }

    @SuppressWarnings("deprecation")
    private void installInsets() {
        if (Build.VERSION.SDK_INT < 30) return;
        if (Build.VERSION.SDK_INT < 35) getWindow().setDecorFitsSystemWindows(false);
        WindowManager.LayoutParams params = getWindow().getAttributes();
        params.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS;
        getWindow().setAttributes(params);
        // The WebView can request its render-blocking CSS before the first inset dispatch.
        int bars = WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout();
        device.topInset(getWindowManager().getCurrentWindowMetrics().getWindowInsets().getInsets(bars).top);
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            Insets edge = insets.getInsets(bars | WindowInsets.Type.ime());
            // Extend the same glass behind the status bar. Only controls need a top inset.
            view.setPadding(edge.left, 0, edge.right, edge.bottom);
            device.topInset(edge.top);
            return WindowInsets.CONSUMED;
        });
    }

    // Only bundled pages run JavaScript. LocalSite blocks other origins and frames.
    @SuppressLint("SetJavaScriptEnabled")
    private void loadToolbox() {
        try {
            page = new WebView(this);
        } catch (RuntimeException unavailable) {
            showRecovery();
            return;
        }
        boolean debug = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        WebView.setWebContentsDebuggingEnabled(debug);
        WebSettings settings = page.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setBlockNetworkLoads(true);
        settings.setGeolocationEnabled(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setUseWideViewPort(true);
        page.setWebViewClient(new SiteClient());
        page.setWebChromeClient(new ChromeClient());
        device.prepare(page);
        root.addView(page);
        page.loadUrl(LocalSite.HOME);
    }

    private final class SiteClient extends WebViewClient {
        @Override
        public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) {
            if (view == page) detachBridges();
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            return LocalSite.open(getAssets(), request, device.topInsetCssPx());
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (!request.isForMainFrame()) return true;
            if (LocalSite.home(uri)) return false;
            if (request.hasGesture() && "https".equals(uri.getScheme()) &&
                    uri.getHost() != null && !LocalSite.trusted(uri)) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE));
                } catch (ActivityNotFoundException unavailable) {
                    Toast.makeText(MainActivity.this, R.string.no_browser, Toast.LENGTH_SHORT).show();
                }
            }
            return true;
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (view != page || !LocalSite.home(Uri.parse(url))) return;
            view.evaluateJavascript("typeof App === 'object' && typeof App.startApp === 'function' " +
                    "&& !!window.AppShell && !!Array.prototype.at", ready -> {
                if (view != page || attached || view.getUrl() == null || !LocalSite.home(Uri.parse(view.getUrl()))) return;
                if ("true".equals(ready)) {
                    attached = true;
                    playback.attach(view);
                    beat.attach(view);
                    pitch.attach(view);
                    updates.attach(view);
                    device.attach(view);
                } else if ("false".equals(ready)) showRecovery();
            });
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (view == page && request.isForMainFrame()) showRecovery();
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse error) {
            if (view == page && request.isForMainFrame()) showRecovery();
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            if (view == page) showRecovery();
            return true;
        }
    }

    private final class ChromeClient extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            String[] types = params.getAcceptTypes();
            if (view != page || !started || !attached || !view.isShown() || diagnosticPicker != null ||
                    view.getUrl() == null || !LocalSite.home(Uri.parse(view.getUrl())) ||
                    params.getMode() != FileChooserParams.MODE_OPEN || params.isCaptureEnabled() ||
                    types.length != 1 || !"application/zip".equalsIgnoreCase(types[0])) {
                callback.onReceiveValue(null);
                return true;
            }
            diagnosticPicker = callback;
            try {
                startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE).setType("application/zip"), OPEN_DIAGNOSTIC);
            } catch (ActivityNotFoundException | SecurityException unavailable) {
                finishDiagnosticPicker(null);
                Toast.makeText(MainActivity.this, "无法打开系统文件选择器", Toast.LENGTH_SHORT).show();
            }
            return true;
        }

        @Override
        public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
            if (view != page || url == null || !LocalSite.home(Uri.parse(url)) || isFinishing()) {
                result.cancel();
                return true;
            }
            new AlertDialog.Builder(MainActivity.this).setTitle(R.string.app_name).setMessage(message)
                    .setPositiveButton(android.R.string.ok, (dialog, action) -> result.confirm())
                    .setNegativeButton(android.R.string.cancel, (dialog, action) -> result.cancel())
                    .setOnCancelListener(dialog -> result.cancel()).show();
            return true;
        }

        @Override
        public void onPermissionRequest(PermissionRequest request) {
            String[] resources = request.getResources();
            if (!started || pendingMic != null || !LocalSite.trusted(request.getOrigin()) ||
                    resources.length != 1 || !PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resources[0])) {
                request.deny();
                return;
            }
            if (checkSelfPermission(MICROPHONE) == PackageManager.PERMISSION_GRANTED) {
                grantMicrophone(request);
            } else {
                pendingMic = request;
                requestPermissions(new String[]{MICROPHONE}, RECORD);
            }
        }

        @Override
        public void onPermissionRequestCanceled(PermissionRequest request) {
            if (pendingMic == request) pendingMic = null;
        }

        @Override
        public void onShowCustomView(View view, CustomViewCallback callback) {
            if (fullscreen != null) {
                callback.onCustomViewHidden();
                return;
            }
            fullscreen = view;
            fullscreenCallback = callback;
            root.addView(view);
            device.presentation(view);
            view.setKeepScreenOn(true);
            hideSystemBars(true);
        }

        @Override
        public void onHideCustomView() {
            exitFullscreen();
        }
    }

    private void grantMicrophone(PermissionRequest request) {
        offeredSettings = false;
        request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == DeviceBridge.NOTIFICATIONS) {
            device.notificationResult();
            beat.notificationResult();
        } else if (code == RECORD) device.status();
        if (code == RECORD && started) pitch.resume();
        if (code != RECORD || pendingMic == null) return;
        PermissionRequest request = pendingMic;
        pendingMic = null;
        if (started && results.length == 1 && results[0] == PackageManager.PERMISSION_GRANTED) {
            grantMicrophone(request);
            return;
        }
        request.deny();
        if (started && results.length > 0 && !offeredSettings && !shouldShowRequestPermissionRationale(MICROPHONE)) {
            offeredSettings = true;
            new AlertDialog.Builder(this).setMessage(R.string.mic_permission)
                    .setPositiveButton(R.string.open_settings, (dialog, which) -> startActivity(
                            new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()))))
                    .setNegativeButton(android.R.string.cancel, null).show();
        }
    }

    @SuppressWarnings("deprecation")
    private void hideSystemBars(boolean active) {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = getWindow().getInsetsController();
            if (active) {
                controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                controller.hide(WindowInsets.Type.systemBars());
            } else {
                controller.show(WindowInsets.Type.systemBars());
            }
        } else {
            int mask = View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN |
                    View.SYSTEM_UI_FLAG_HIDE_NAVIGATION;
            int flags = root.getSystemUiVisibility();
            root.setSystemUiVisibility(active ? flags | mask : flags & ~mask);
        }
    }

    private void exitFullscreen() {
        if (fullscreen == null) return;
        root.removeView(fullscreen);
        WebChromeClient.CustomViewCallback callback = fullscreenCallback;
        fullscreen = null;
        fullscreenCallback = null;
        device.presentation(null);
        hideSystemBars(false);
        callback.onCustomViewHidden();
    }

    @Override
    // Android 8–12 fallback. Android 13+ uses the platform dispatcher in onCreate.
    @SuppressLint("GestureBackNavigation")
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        back();
    }

    private void back() {
        if (fullscreen != null) {
            exitFullscreen();
        } else if (page != null) {
            WebView current = page;
            current.evaluateJavascript("!!(window.UltraAndroid && window.UltraAndroid.back())", handled -> {
                if (page == current && !"true".equals(handled)) moveTaskToBack(true);
            });
        } else {
            finish();
        }
    }

    @Override
    protected void onStart() {
        super.onStart();
        started = true;
        beat.resume();
        pitch.resume();
        device.resume();
        if (page != null) {
            page.onResume();
            page.evaluateJavascript("window.UltraAndroid && window.UltraAndroid.resume()", null);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        // The installer can be a translucent activity: cancelling it resumes us without onStart.
        updates.resume();
        if (hasWindowFocus()) device.requestRefreshRate();
    }

    @Override
    public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (focused && started) device.requestRefreshRate();
    }

    @Override
    protected void onStop() {
        // A system permission prompt can pause the Activity without backgrounding it.
        started = false;
        beat.pause();
        pitch.pause();
        updates.pause();
        device.pause();
        playback.release();
        cancelPendingMic();
        if (page != null) {
            page.evaluateJavascript("window.UltraAndroid && window.UltraAndroid.pause()", null);
            page.onPause();
        }
        super.onStop();
    }

    private void cancelPendingMic() {
        if (pendingMic != null) {
            pendingMic.deny();
            pendingMic = null;
        }
    }

    @Override
    public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        device.requestRefreshRate();
        device.status();
    }

    private void finishDiagnosticPicker(Uri uri) {
        ValueCallback<Uri[]> callback = diagnosticPicker;
        diagnosticPicker = null;
        if (callback != null) callback.onReceiveValue(uri == null ? null : new Uri[]{uri});
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == OPEN_DIAGNOSTIC) {
            Uri file = null;
            if (resultCode == RESULT_OK && data != null && attached) {
                // Some document pickers also return a single selection as ClipData.
                ClipData items = data.getClipData();
                if (items == null) file = data.getData();
                else if (items.getItemCount() == 1) file = items.getItemAt(0).getUri();
            }
            finishDiagnosticPicker(file != null && "content".equals(file.getScheme()) &&
                    !(getPackageName() + ".updates").equals(file.getAuthority()) ? file : null);
            return;
        }
        device.result(requestCode, resultCode, data);
    }

    private void detachBridges() {
        finishDiagnosticPicker(null);
        if (!attached) return;
        attached = false;
        beat.detach();
        pitch.detach();
        updates.detach();
        device.detach();
        playback.detach();
    }

    private void discardPage() {
        detachBridges();
        exitFullscreen();
        cancelPendingMic();
        if (page != null) {
            root.removeView(page);
            page.destroy();
            page = null;
        }
    }

    private void showRecovery() {
        discardPage();
        if (isFinishing() || isDestroyed()) return;
        new AlertDialog.Builder(this).setTitle(R.string.app_name).setMessage(R.string.page_error)
                .setPositiveButton(R.string.retry, (dialog, which) -> loadToolbox())
                .setNegativeButton(android.R.string.cancel, (dialog, which) -> finish())
                .setOnCancelListener(dialog -> finish()).show();
    }

    @Override
    protected void onDestroy() {
        discardPage();
        beat.destroy();
        updates.destroy();
        device.destroy();
        super.onDestroy();
    }
}
