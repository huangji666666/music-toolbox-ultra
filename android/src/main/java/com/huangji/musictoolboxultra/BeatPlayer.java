package com.huangji.musictoolboxultra;

import android.os.Handler;
import android.os.HandlerThread;
import org.json.JSONException;

/** Serializes initialization, AAudio lifecycle and snapshot reads off the UI thread. */
final class BeatPlayer {
    private final BeatService service;
    private final Handler main;
    private final HandlerThread thread = new HandlerThread("UltraBeat-transport");
    private final Handler worker;
    private final BeatNative device = new BeatNative();
    private volatile int requested;
    private volatile boolean visible;
    private int current, lastBeat = -1, lastRevision, lastBpm;
    private boolean paused;
    private final Runnable check = this::poll;

    BeatPlayer(BeatService owner) {
        service = owner;
        main = new Handler(owner.getMainLooper());
        thread.start();
        worker = new Handler(thread.getLooper());
    }

    void visibility(boolean now) {
        visible = now;
        if (now) worker.post(() -> lastBeat = -1);
    }

    private void fail(int id, String reason) {
        main.post(() -> {
            if (service.session == id) service.finishPlayback(reason);
        });
    }

    void start(int id, String score) {
        requested = id;
        worker.post(() -> {
            if (requested != id) return;
            try {
                BeatNative.Program plan = new BeatNative.Program(score);
                if (requested != id) return;
                device.submit(plan);
                current = id;
                String kind = plan.kind;
                int start = (int) plan.start, target = (int) plan.target;
                main.post(() -> service.describe(id, kind, start, target));
                paused = false;
                lastBeat = -1;
                poll();
            } catch (JSONException | RuntimeException | LinkageError failure) {
                fail(id, "unsupported");
            }
        });
    }

    void replace(int id, String score) {
        worker.post(() -> {
            if (id != requested) return;
            try {
                device.submit(new BeatNative.Program(score));
            } catch (JSONException | RuntimeException failure) {
                fail(id, "error");
            }
        });
    }

    void update(int id, int tempo, int gain, int seconds) {
        worker.post(() -> {
            if (requested == id) device.update(tempo, gain, seconds);
        });
    }

    void setPlaying(int id, boolean play) {
        worker.post(() -> {
            if (requested != id || play == !paused) return;
            worker.removeCallbacks(check);
            if (!device.setPlaying(play)) {
                fail(id, "error");
                return;
            }
            paused = !play;
            lastBeat = -1;
            poll();
        });
    }

    private void poll() {
        int id = requested;
        if (id == 0 || current != id) return;
        BeatNative.Position p = device.poll();
        if (p == null) {
            fail(id, "error");
            return;
        }
        if (paused || p.complete || p.milliBpm != lastBpm ||
                (visible && (p.serial != lastBeat || p.revision != lastRevision))) {
            lastBpm = p.milliBpm;
            lastRevision = p.revision;
            lastBeat = p.serial;
            main.post(() -> service.progress(id, p));
        }
        if (!paused && !p.complete) worker.postDelayed(check, visible ? 22 : 200);
    }

    void stop() {
        requested = 0;
        worker.post(() -> {
            worker.removeCallbacks(check);
            current = 0;
            device.close();
        });
    }

    void shutdown() {
        stop();
        thread.quitSafely();
    }
}
