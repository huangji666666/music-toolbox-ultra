package com.huangji.musictoolboxultra;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.net.Uri;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebView;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.stream.Collectors;

/** Only continuous playback needs a focus lease; tuning must not silence a backing track. */
final class PlaybackFocus implements AudioManager.OnAudioFocusChangeListener {
    private final AudioManager audio;
    private final AudioFocusRequest request;
    private final String observer;
    private WebMessagePort port;
    private WebView page;
    private boolean focused;
    private boolean interrupted;

    PlaybackFocus(Context context) {
        audio = context.getSystemService(AudioManager.class);
        request = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
                .setWillPauseWhenDucked(true)
                .setOnAudioFocusChangeListener(this)
                .build();
        try (BufferedReader input = new BufferedReader(new InputStreamReader(
                context.getResources().openRawResource(R.raw.playback_state), StandardCharsets.UTF_8))) {
            observer = input.lines().collect(Collectors.joining("\n"));
        } catch (java.io.IOException error) {
            throw new IllegalStateException(error);
        }
    }

    void attach(WebView view) {
        if (page == view) return;
        page = view;
        WebMessagePort[] pair = view.createWebMessageChannel();
        port = pair[0];
        port.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
            @Override
            public void onMessage(WebMessagePort source, WebMessage message) {
                if (pair[0] != port || !view.isShown()) return;
                if ("play".equals(message.getData()) && !focused) {
                    focused = audio.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
                    if (!focused) interrupt();
                } else if ("idle".equals(message.getData()) && !interrupted) {
                    release();
                }
            }
        });
        view.evaluateJavascript(observer, ignored -> {
            if (port != pair[0]) return;
            view.postWebMessage(new WebMessage("ultra:playback", new WebMessagePort[]{pair[1]}),
                    Uri.parse(LocalSite.HOME));
        });
    }

    // No subsequent GAIN is promised after rejection or permanent loss.
    private void interrupt() {
        release();
        // Permanent loss can also follow a transient interruption. Restore the
        // output path in that case, without restarting the previous transport.
        page.evaluateJavascript("window.UltraAndroid?.interrupt(); window.UltraAndroid?.resume()", null);
    }

    @Override
    public void onAudioFocusChange(int change) {
        if (!focused || page == null) return;
        if (change == AudioManager.AUDIOFOCUS_GAIN) {
            if (interrupted) {
                release();
                page.evaluateJavascript("window.UltraAndroid && window.UltraAndroid.resume()", null);
            }
        } else if (change == AudioManager.AUDIOFOCUS_LOSS) {
            interrupt();
        } else if (!interrupted) {
            interrupted = true;
            page.evaluateJavascript("window.UltraAndroid && window.UltraAndroid.pause()", null);
        }
    }

    void release() {
        if (focused) audio.abandonAudioFocusRequest(request);
        focused = false;
        interrupted = false;
    }

    void detach() {
        release();
        if (port != null) port.close();
        port = null;
        page = null;
    }
}
