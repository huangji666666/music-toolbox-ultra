package com.huangji.musictoolboxultra;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.drawable.Icon;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;

/** System transport: no private OEM interfaces or custom notification views. */
final class BeatNotification {
    private static final String CHANNEL = "ultra-beat";
    private static final int ID = 4202;
    private static final int FLAGS = PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;

    private final BeatService service;
    private final NotificationManager manager;
    private final MediaSession media;
    private final PendingIntent open;
    private int from, to, tempo;
    private String name = "节拍器";
    private boolean paused, range;

    BeatNotification(BeatService owner) {
        service = owner;
        manager = service.getSystemService(NotificationManager.class);
        NotificationChannel channel = new NotificationChannel(CHANNEL, "节拍器播放",
                NotificationManager.IMPORTANCE_LOW);
        channel.setSound(null, null);
        channel.enableVibration(false);
        manager.createNotificationChannel(channel);
        open = PendingIntent.getActivity(service, ID, new Intent(service, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP), FLAGS);
        media = new MediaSession(service, "UltraBeat");
        media.setSessionActivity(open);
        media.setCallback(new MediaSession.Callback() {
            @Override public void onPause() { service.pausePlayback(); }
            @Override public void onPlay() { service.resumePlayback(); }
            @Override public void onStop() { service.finishPlayback("end"); }
        });
    }

    void describe(String kind, int start, int target) {
        range = "range".equals(kind) && start != target;
        from = start;
        to = target;
        name = range || "lite".equals(kind) ? "渐速训练" : "drum".equals(kind) ? "节奏编排" : "节拍器";
    }

    private Notification.Action action(int icon, String label, String verb) {
        Intent intent = new Intent(service, BeatService.class)
                .setAction(verb).putExtra("session", service.session);
        PendingIntent command = PendingIntent.getService(service, service.session, intent, FLAGS);
        return new Notification.Action.Builder(Icon.createWithResource(service, icon), label, command).build();
    }

    private Notification render() {
        String rate = Math.round(tempo / 1000f) + " BPM";
        String title = tempo == 0 ? name : name + " · " + rate;
        String detail = paused ? "已暂停" : range ? from + " → " + to + " BPM" : "音乐工具箱 Ultra";
        media.setMetadata(new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, detail).build());
        media.setPlaybackState(new PlaybackState.Builder()
                .setState(paused ? PlaybackState.STATE_PAUSED : PlaybackState.STATE_PLAYING,
                        PlaybackState.PLAYBACK_POSITION_UNKNOWN, paused ? 0f : 1f)
                .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE |
                        PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_STOP).build());
        Notification.Builder builder = new Notification.Builder(service, CHANNEL)
                .setSmallIcon(R.drawable.ic_beat)
                .setContentTitle(title).setContentText(detail)
                .setContentIntent(open).setOnlyAlertOnce(true)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setShowWhen(false).setOngoing(!paused)
                .addAction(paused ? action(android.R.drawable.ic_media_play, "继续", BeatService.RESUME)
                        : action(android.R.drawable.ic_media_pause, "暂停", BeatService.PAUSE))
                .addAction(action(R.drawable.ic_beat, "结束", BeatService.STOP));
        if (Build.VERSION.SDK_INT >= 31) {
            builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        }
        // Only a bounded, actively progressing training session has a meaningful
        // Live Update. Ordinary playback belongs to the system media controls.
        if (Build.VERSION.SDK_INT >= 36 && Build.VERSION.SDK_INT_FULL >= Build.VERSION_CODES_FULL.BAKLAVA_1
                && range && !paused && tempo > 0
                && manager.areNotificationsEnabled() && manager.canPostPromotedNotifications()) {
            builder.setRequestPromotedOngoing(true).setShortCriticalText(rate)
                    .setProgress(Math.abs(to - from) * 1000, Math.abs(tempo - from * 1000), false);
        } else {
            builder.setStyle(new Notification.MediaStyle().setMediaSession(media.getSessionToken())
                    .setShowActionsInCompactView(0, 1));
        }
        return builder.build();
    }

    boolean available() {
        if (Build.VERSION.SDK_INT >= 33 && service.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) return false;
        NotificationChannel channel = manager.getNotificationChannel(CHANNEL);
        return manager.areNotificationsEnabled() && channel != null
                && channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    void foreground() {
        paused = false;
        service.startForeground(ID, render());
        media.setActive(true);
    }

    void update(int milliBpm, boolean isPaused) {
        if (tempo == milliBpm && paused == isPaused) return;
        tempo = milliBpm;
        paused = isPaused;
        Notification current = render();
        if (Build.VERSION.SDK_INT < 33 || service.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED) {
            manager.notify(ID, current);
        }
    }

    void pause() {
        update(tempo, true);
        service.stopForeground(Service.STOP_FOREGROUND_DETACH);
    }

    void close() {
        media.setActive(false);
        media.release();
        service.stopForeground(Service.STOP_FOREGROUND_REMOVE);
        manager.cancel(ID);
    }
}
