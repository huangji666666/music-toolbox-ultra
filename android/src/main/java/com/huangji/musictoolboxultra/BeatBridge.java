package com.huangji.musictoolboxultra;

import android.app.Activity;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.net.Uri;
import android.os.IBinder;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebView;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.stream.Collectors;

/** One private port per bundled page. Audio buffers never go through a general JS bridge. */
final class BeatBridge implements ServiceConnection {
    private final Activity activity;
    private final DeviceBridge device;
    private WebMessagePort port;
    private WebView page;
    private BeatService service;
    private boolean bound, visible, authorizing;
    private String pending;

    BeatBridge(Activity host, DeviceBridge device) {
        activity = host;
        this.device = device;
    }

    void attach(WebView view) {
        if (view == page) return;
        detach();
        String script;
        try (BufferedReader source = new BufferedReader(new InputStreamReader(
                activity.getResources().openRawResource(R.raw.beat_program), StandardCharsets.UTF_8))) {
            script = source.lines().collect(Collectors.joining("\n"));
        } catch (IOException failure) {
            throw new IllegalStateException(failure);
        }
        page = view;
        WebMessagePort[] pair = view.createWebMessageChannel();
        port = pair[0];
        port.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
            @Override
            public void onMessage(WebMessagePort source, WebMessage message) {
                if (source != port || page != view) return;
                String command = message.getData();
                if (command == null || command.length() > 14 * 1024 * 1024) return;
                if (command.startsWith("play ") || command.startsWith("background ")) {
                    if (!visible || !view.isShown()) {
                        reply("stop " + BeatService.idOf(command));
                        return;
                    }
                    pending = command;
                    if (command.startsWith("background ") && device.requestNotifications(false)) {
                        authorizing = true;
                        reply("authorizing " + BeatService.idOf(command));
                        return;
                    }
                    startPending();
                    return;
                } else if (command.startsWith("stop ")) {
                    pending = null;
                }
                if (service != null) service.command(command);
            }
        });
        view.evaluateJavascript(script, ignored -> {
            if (port == pair[0]) view.postWebMessage(new WebMessage("ultra:beat",
                    new WebMessagePort[]{pair[1]}), Uri.parse(LocalSite.HOME));
        });
    }

    void notificationResult() {
        if (!authorizing) return;
        authorizing = false;
        if (pending == null) return;
        reply("authorized " + BeatService.idOf(pending));
        // The service falls back to foreground playback if permission was denied.
        startPending();
    }

    private void startPending() {
        if (authorizing || pending == null) return;
        if (service != null) {
            service.command(pending);
            pending = null;
        } else if (!bound) {
            try {
                bound = activity.bindService(new Intent(activity, BeatService.class), this, Context.BIND_AUTO_CREATE);
            } catch (SecurityException denied) {
                bound = false;
            }
            if (!bound) reject();
        }
    }

    private void reject() {
        if (pending != null) reply("unsupported " + BeatService.idOf(pending));
        pending = null;
    }

    void reply(String data) {
        if (port != null) port.postMessage(new WebMessage(data));
    }

    @Override
    public void onServiceConnected(ComponentName component, IBinder binder) {
        if (!bound) return;
        service = ((BeatService.Link) binder).instance();
        service.client = this;
        service.visibility(visible);
        startPending();
    }

    @Override
    public void onServiceDisconnected(ComponentName component) {
        service = null;
        pending = null;
        reply("disconnected 0");
    }

    void pause() {
        visible = false;
        if (pending != null) {
            reply("stop " + BeatService.idOf(pending));
            pending = null;
        }
        if (service != null) service.visibility(false);
    }

    void resume() {
        visible = true;
        if (service != null) service.visibility(true);
    }

    void detach() {
        if (service != null && service.client == this) {
            service.client = null;
            service.finishPlayback("stop");
        }
        if (bound) activity.unbindService(this);
        bound = false;
        authorizing = false;
        service = null;
        pending = null;
        if (port != null) port.close();
        port = null;
        page = null;
    }

    void destroy() {
        detach();
    }
}
