package com.huangji.musictoolboxultra;

import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Binder;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.PowerManager;

/**
 * One playback session for the transport, lock screen and notification.
 * Start background playback only from a visible activity when the background
 * setting is on and the device can show playback controls.
 */
public final class BeatService extends Service {
    private static final String START = "begin";
    static final String PAUSE = "pause", RESUME = "resume", STOP = "stop";
    private AudioManager audio;
    private AudioFocusRequest focus;
    private BeatPlayer player;
    private BeatNotification controls;
    private BeatNative.Position latest;
    private Handler main;
    private PowerManager.WakeLock wake;
    private boolean visible, background, paused, focused, registered;
    int session;
    BeatBridge client;

    final class Link extends Binder {
        BeatService instance() { return BeatService.this; }
    }

    private final BroadcastReceiver noisy = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            if (AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction())) pausePlayback();
        }
    };

    @Override public IBinder onBind(Intent intent) { return new Link(); }

    @Override public void onCreate() {
        super.onCreate();
        main = new Handler(getMainLooper());
        player = new BeatPlayer(this);
        audio = getSystemService(AudioManager.class);
        focus = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
                .setWillPauseWhenDucked(true)
                .setOnAudioFocusChangeListener(change -> {
                    if (!focused || session == 0) return;
                    if (change == AudioManager.AUDIOFOCUS_LOSS) finishPlayback("stop");
                    else if (change < 0) pausePlayback();
                }, main).build();
    }

    void visibility(boolean now) {
        visible = now;
        player.visibility(now);
        if (!now && (!background || controls == null || !controls.available())) finishPlayback("stop");
        if (now && paused) reportPause();
    }

    static int idOf(String command) {
        int first = command.indexOf(' ');
        if (first < 1) return 0;
        int end = command.indexOf(' ', first + 1);
        try {
            return Integer.parseInt(command.substring(first + 1, end < 0 ? command.length() : end));
        } catch (NumberFormatException invalid) {
            return 0;
        }
    }

    void command(String message) {
        int id = idOf(message);
        if (id <= 0) return;
        int start = message.indexOf(' ');
        String op = message.substring(0, start);
        int at = message.indexOf(' ', start + 1);
        String data = at < 0 ? "" : message.substring(at + 1);
        if ("play".equals(op) || "background".equals(op)) {
            if (!visible || client == null) return;
            finishPlayback("stop");
            session = id;
            background = "background".equals(op);
            if (activate()) player.start(id, data);
            return;
        }
        if (session != id) return;
        switch (op) {
            case PAUSE: pausePlayback(); break;
            case RESUME: resumePlayback(); break;
            case STOP: finishPlayback(STOP); break;
            case "score": player.replace(id, data); break;
            case "sync": player.visibility(visible); if (paused) reportPause(); break;
            case "settings":
                String[] entries = data.split(",");
                if (entries.length != 3) return;
                try {
                    int bpm = Integer.parseInt(entries[0]), gain = Integer.parseInt(entries[1]);
                    int interval = Integer.parseInt(entries[2]);
                    if ((bpm == 0 || bpm >= 30000 && bpm <= 300000) &&
                            gain >= 0 && gain <= 4000 && interval >= 0 && interval <= 600)
                        player.update(id, bpm, gain, interval);
                } catch (NumberFormatException ignored) { }
                break;
            default: break;
        }
    }

    private boolean activate() {
        if (background) {
            try {
                if (controls == null) controls = new BeatNotification(this);
                if (!controls.available()) throw new SecurityException("缺少后台播放通知权限");
                startForegroundService(new Intent(this, BeatService.class).setAction(START));
                controls.foreground();
                if (wake == null) {
                    wake = getSystemService(PowerManager.class).newWakeLock(
                            PowerManager.PARTIAL_WAKE_LOCK, "Ultra:Metronome");
                    wake.setReferenceCounted(false);
                }
                renewWake();
            } catch (RuntimeException denied) {
                if (!visible) {
                    finishPlayback("denied");
                    return false;
                }
                dismiss();
                background = false;
                send("foreground");
            }
        }
        focused = audio.requestAudioFocus(focus) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
        if (!focused) {
            finishPlayback("denied");
            return false;
        }
        if (!registered) {
            IntentFilter filter = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
            if (Build.VERSION.SDK_INT >= 33) registerReceiver(noisy, filter, RECEIVER_NOT_EXPORTED);
            else registerReceiver(noisy, filter);
            registered = true;
        }
        return true;
    }

    private final Runnable refreshWake = this::renewWake;

    private void renewWake() {
        main.removeCallbacks(refreshWake);
        wake.acquire(30 * 60_000L);
        main.postDelayed(refreshWake, 25 * 60_000L);
    }

    private void surrender() {
        main.removeCallbacks(refreshWake);
        if (wake != null && wake.isHeld()) wake.release();
        if (focused) audio.abandonAudioFocusRequest(focus);
        focused = false;
        if (registered) {
            unregisterReceiver(noisy);
            registered = false;
        }
    }

    void describe(int id, String kind, int start, int target) {
        if (session == id && controls != null) controls.describe(kind, start, target);
    }

    void progress(int id, BeatNative.Position p) {
        if (session != id) return;
        if (p.complete) {
            finishPlayback("complete");
            return;
        }
        latest = p;
        if (controls != null) controls.update(p.milliBpm, paused);
        if (paused && visible) reportPause();
        if (visible && !paused && p.beat >= 0) {
            send("state", p.beat + "," + p.age + "," + p.duration + "," + p.milliBpm + "," +
                    p.remaining + "," + p.revision + "," + p.serial + "," + p.rate + "," + p.underruns);
        }
    }

    private void send(String op) { send(op, ""); }

    private void send(String op, String message) {
        if (client != null) client.reply(op + " " + session + " " + message);
    }

    private void reportPause() {
        send(PAUSE, latest == null ? "" : latest.milliBpm + "," + latest.remaining);
    }

    void pausePlayback() {
        if (session == 0 || paused) return;
        if (!background) {
            finishPlayback("interrupted");
            return;
        }
        paused = true;
        player.setPlaying(session, false);
        surrender();
        if (controls != null) controls.pause();
        reportPause();
    }

    void resumePlayback() {
        if (session == 0 || !paused) return;
        if (activate()) {
            paused = false;
            player.setPlaying(session, true);
            send(RESUME);
        }
    }

    private void dismiss() {
        if (controls != null) {
            controls.close();
            controls = null;
        }
        stopSelf();
    }

    void finishPlayback(String reason) {
        if (session == 0) return;
        send(reason);
        session = 0;
        latest = null;
        paused = false;
        background = false;
        player.stop();
        surrender();
        dismiss();
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (session == 0) {
            stopSelfResult(startId);
            return START_NOT_STICKY;
        }
        if (intent != null && intent.getIntExtra("session", 0) == session) {
            if (PAUSE.equals(intent.getAction())) pausePlayback();
            else if (RESUME.equals(intent.getAction())) resumePlayback();
            else if (STOP.equals(intent.getAction())) finishPlayback("end");
        }
        return START_NOT_STICKY;
    }

    @Override public void onDestroy() {
        finishPlayback("stop");
        player.shutdown();
        super.onDestroy();
    }
}
