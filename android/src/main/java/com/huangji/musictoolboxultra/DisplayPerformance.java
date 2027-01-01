package com.huangji.musictoolboxultra;

import android.hardware.display.DisplayManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Display;
import android.view.FrameMetrics;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.Arrays;
import java.util.function.Consumer;

/** Window preferences belong to this Activity; Android remains the final refresh-rate arbiter. */
final class DisplayPerformance implements Window.OnFrameMetricsAvailableListener, DisplayManager.DisplayListener {
    private final Window window;
    private final Consumer<JSONObject> report;
    private final DisplayManager displays;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final int[] milliseconds = new int[251];
    private final long[] intervals = new long[512];
    private View content;
    private boolean listening;
    private int modeId, intervalCount;
    private long previousVsync;
    private long start, sumNs, maxNs;
    private int count, late, missedReports;
    private float preferred, refresh;

    DisplayPerformance(Window window, Consumer<JSONObject> report) {
        this.window = window;
        this.report = report;
        displays = window.getContext().getSystemService(DisplayManager.class);
    }

    @SuppressWarnings("deprecation")
    private Display display() {
        Display attached = content == null ? null : content.getDisplay();
        return attached != null ? attached : window.getWindowManager().getDefaultDisplay();
    }

    void request(View view) {
        content = view;
        Display display = display();
        Display.Mode current = display.getMode();
        modeId = current.getModeId();
        refresh = display.getRefreshRate();
        preferred = current.getRefreshRate();
        for (Display.Mode mode : display.getSupportedModes()) {
            if (mode.getPhysicalWidth() == current.getPhysicalWidth() &&
                    mode.getPhysicalHeight() == current.getPhysicalHeight()) {
                preferred = Math.max(preferred, mode.getRefreshRate());
            }
        }
        applyPreference();
    }

    private void applyPreference() {
        // Use a window rate, not a display mode lock: resolution and thermal limits
        // belong to Android. An animating WebView must cast its own vote on ARR.
        WindowManager.LayoutParams params = window.getAttributes();
        boolean changed = params.preferredRefreshRate != preferred;
        params.preferredRefreshRate = preferred;
        if (Build.VERSION.SDK_INT >= 35) {
            if (!params.getFrameRateBoostOnTouchEnabled()) {
                params.setFrameRateBoostOnTouchEnabled(true);
                changed = true;
            }
            if (preferred > 60 && params.isFrameRatePowerSavingsBalanced()) {
                params.setFrameRatePowerSavingsBalanced(false);
                changed = true;
            }
            if (content != null && content.getRequestedFrameRate() != preferred) {
                content.setRequestedFrameRate(preferred);
            }
        }
        if (changed) window.setAttributes(params);
    }

    void attach(View view) {
        request(view);
        if (listening || !view.isHardwareAccelerated()) return;
        if (Build.VERSION.SDK_INT >= 36) {
            displays.registerDisplayListener(window.getContext().getMainExecutor(),
                    DisplayManager.EVENT_TYPE_DISPLAY_CHANGED | DisplayManager.EVENT_TYPE_DISPLAY_REFRESH_RATE,
                    this);
        } else {
            displays.registerDisplayListener(this, main);
        }
        window.addOnFrameMetricsAvailableListener(this, main);
        listening = true;
        reset(SystemClock.elapsedRealtime());
    }

    @Override public void onDisplayAdded(int id) {}
    @Override public void onDisplayRemoved(int id) {}

    @Override public void onDisplayChanged(int id) {
        if (!listening) return;
        Display display = display();
        if (display.getDisplayId() != id) return;
        // ARR may change the render rate frequently without changing physical mode.
        if (modeId != display.getMode().getModeId()) request(content);
        else {
            refresh = display.getRefreshRate();
            applyPreference();
        }
    }

    void detach() {
        content = null;
        if (!listening) return;
        listening = false;
        displays.unregisterDisplayListener(this);
        window.removeOnFrameMetricsAvailableListener(this);
    }

    private void reset(long now) {
        Arrays.fill(milliseconds, 0);
        start = now;
        sumNs = maxNs = 0;
        intervalCount = 0;
        previousVsync = 0;
        count = late = missedReports = 0;
    }

    void describe(JSONObject data) throws JSONException {
        refresh = display().getRefreshRate();
        data.put("hz", Math.round(refresh)).put("preferredHz", Math.round(preferred));
    }

    private static double medianMs(long[] values, int size) {
        Arrays.sort(values, 0, size);
        double medianNs = (values[size / 2] + values[(size - 1) / 2]) / 2d;
        return Math.round(medianNs / 10000d) / 100d;
    }

    @Override
    public void onFrameMetricsAvailable(Window window, FrameMetrics metrics, int dropped) {
        if (!listening) return;
        long duration = metrics.getMetric(FrameMetrics.TOTAL_DURATION);
        if (duration < 0) return;
        long deadline = Build.VERSION.SDK_INT >= 31 ? metrics.getMetric(FrameMetrics.DEADLINE) : -1;
        if (deadline <= 0) deadline = (long) (1_000_000_000d / Math.max(1f, refresh));
        count++;
        if (duration > deadline) late++;
        // Dropped *reports* do not indicate a dropped display frame.
        missedReports += dropped;
        long vsync = metrics.getMetric(FrameMetrics.VSYNC_TIMESTAMP);
        if (dropped == 0 && previousVsync > 0 && vsync > previousVsync && intervalCount < intervals.length) {
            intervals[intervalCount++] = vsync - previousVsync;
        }
        previousVsync = vsync;
        sumNs += duration;
        maxNs = Math.max(maxNs, duration);
        milliseconds[(int) Math.min(milliseconds.length - 1, (duration + 999_999) / 1_000_000)]++;
        long now = SystemClock.elapsedRealtime();
        if (now - start < 1000) return;
        int p95 = 0;
        for (int remain = count - count / 20; remain > milliseconds[p95]; p95++) remain -= milliseconds[p95];
        try {
            JSONObject data = new JSONObject().put("type", "frames");
            describe(data);
            Display screen = display();
            JSONObject frames = new JSONObject().put("samples", count).put("late", late)
                    .put("missedReports", missedReports).put("windowMs", now - start)
                    .put("meanMs", Math.round(sumNs / (count * 10000d)) / 100d)
                    .put("maxMs", Math.round(maxNs / 10000d) / 100d).put("p95Ms", p95)
                    .put("modeHz", Math.round(screen.getMode().getRefreshRate()));
            if (Build.VERSION.SDK_INT >= 36) frames.put("arrSupported", screen.hasArrSupport());
            // Window draw cadence differs from both the mode's Hz and render cost.
            if (intervalCount > 0) frames.put("drawIntervalMs", medianMs(intervals, intervalCount));
            data.put("frames", frames);
            report.accept(data);
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
        reset(now);
    }
}
