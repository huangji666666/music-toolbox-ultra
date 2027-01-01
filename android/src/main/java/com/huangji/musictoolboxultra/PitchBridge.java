package com.huangji.musictoolboxultra;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.pm.PackageManager;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.AudioRouting;
import android.media.MediaRecorder;
import android.media.audiofx.AutomaticGainControl;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import android.os.SystemClock;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebView;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;
import java.util.stream.Collectors;

/** The web permission flow grants access. The tuner only consumes that grant. */
final class PitchBridge {
    private static native long newDetector(int rate);
    private static native boolean readPitch(long handle, short[] pcm, int count, float gain,
                                            float rmsFloor, boolean hybrid, float[] output);
    private static native void freeDetector(long handle);

    private final Activity activity;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ThreadPoolExecutor worker = new ThreadPoolExecutor(0, 1, 5, TimeUnit.SECONDS,
            new LinkedBlockingQueue<>(), runnable -> new Thread(runnable, "Ultra pitch"));
    private final ThreadPoolExecutor encoder = new ThreadPoolExecutor(0, 1, 5, TimeUnit.SECONDS,
            new LinkedBlockingQueue<>(), runnable -> new Thread(runnable, "Ultra diagnostic PCM"));
    private final String observer;
    private WebMessagePort channel;
    private WebView page;
    private boolean paused;
    private Session current;

    PitchBridge(Activity activity) {
        this.activity = activity;
        try (BufferedReader input = new BufferedReader(new InputStreamReader(
                activity.getResources().openRawResource(R.raw.pitch_state), StandardCharsets.UTF_8))) {
            observer = input.lines().collect(Collectors.joining("\n"));
        } catch (IOException error) {
            throw new IllegalStateException(error);
        }
    }

    void attach(WebView view) {
        if (page == view || view.getUrl() == null || !LocalSite.home(Uri.parse(view.getUrl()))) return;
        detach();
        page = view;
        WebMessagePort[] pair = view.createWebMessageChannel();
        channel = pair[0];
        channel.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
            @Override
            public void onMessage(WebMessagePort source, WebMessage message) {
                if (source != channel || message.getData() == null) return;
                try {
                    handle(new JSONObject(message.getData()));
                } catch (JSONException ignored) {
                    // Invalid commands never change capture state.
                }
            }
        });
        view.evaluateJavascript(observer, ignored -> {
            if (channel != pair[0]) return;
            view.postWebMessage(new WebMessage("ultra:pitch", new WebMessagePort[]{pair[1]}),
                    Uri.parse(LocalSite.HOME));
            sendPermission();
        });
    }

    private boolean allowed() {
        return activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
    }

    private void sendPermission() {
        if (channel != null) {
            channel.postMessage(new WebMessage("{\"op\":\"permission\",\"granted\":" + allowed() + "}"));
        }
    }

    private void handle(JSONObject command) throws JSONException {
        int id = command.getInt("id");
        String op = command.getString("op");
        if ("stop".equals(op)) {
            if (current != null && current.id == id) cancel();
            return;
        }
        if (op.startsWith("capture")) {
            int token = command.getInt("token");
            if (current == null || current.id != id || paused || !page.isShown() || !allowed()) {
                captureError(id, token);
                return;
            }
            current.captureCommand(op, token, command);
            return;
        }
        if (!"start".equals(op) && !"configure".equals(op)) return;
        Options options = new Options(command);
        if ("configure".equals(op)) {
            if (current != null && current.id == id) current.options = options;
            return;
        }
        if (paused || !page.isShown() || !allowed()) {
            finished(channel, id, allowed() ? "hidden" : "permission");
            return;
        }
        cancel();
        current = new Session(channel, id, options);
        worker.execute(current);
    }

    private void cancel() {
        if (current != null) {
            current.cancelled = true;
            current.clip = null;
        }
        current = null;
    }

    private void captureError(int id, int token) {
        channel.postMessage(new WebMessage("{\"op\":\"captureError\",\"id\":" + id
                + ",\"token\":" + token + "}"));
    }

    void pause() {
        paused = true;
        cancel();
    }

    void resume() {
        paused = false;
        sendPermission();
    }

    void detach() {
        cancel();
        if (channel != null) channel.close();
        channel = null;
        page = null;
    }

    private void finished(WebMessagePort port, int id, String reason) {
        if (port != channel) return;
        if (current != null && current.id == id) current = null;
        channel.postMessage(new WebMessage("{\"op\":\"closed\",\"id\":" + id
                + ",\"reason\":\"" + reason + "\"}"));
    }

    private static final class Options {
        final String profile;
        final float gain;
        final float floor;
        final boolean hybrid;
        final int intervalMs;

        Options(JSONObject data) throws JSONException {
            profile = data.getString("profile");
            gain = (float) data.getDouble("gain");
            floor = (float) data.getDouble("floor");
            hybrid = data.getBoolean("hybrid");
            intervalMs = data.getInt("interval");
            if (intervalMs != 32 && intervalMs != 250 && intervalMs != 500) {
                throw new JSONException("Invalid analysis interval");
            }
            if (!(gain >= 0 && gain <= 32 && floor >= 0 && floor <= 1)) {
                throw new JSONException("Invalid gain or threshold");
            }
        }
    }

    /** Only one session reads the recorder. PCM is returned only on explicit capture. */
    private final class Session implements Runnable {
        final WebMessagePort port;
        final int id;
        final AtomicBoolean posting = new AtomicBoolean();
        volatile Options options;
        volatile boolean cancelled;
        volatile AudioRecord recorder;
        volatile PitchClip clip;
        int cursor = -1;
        JSONObject initialInput;
        long sequence;

        Session(WebMessagePort port, int id, Options options) {
            this.port = port;
            this.id = id;
            this.options = options;
        }

        // Audio policy and microphone queries can block. Keep them off both the input
        // and UI threads, in the same FIFO as the diagnostic clip's encoding.
        private void describeInput(Consumer<JSONObject> receive) {
            AudioRecord rec = recorder;
            if (current != this || rec == null) return;
            encoder.execute(() -> {
                if (cancelled || recorder != rec) return;
                JSONObject input = PitchInput.describe(rec);
                main.post(() -> {
                    if (current == this && channel == port && recorder == rec) receive.accept(input);
                });
            });
        }

        private void publishInput() {
            describeInput(input -> port.postMessage(new WebMessage("{\"op\":\"input\",\"id\":" + id
                    + ",\"input\":" + input + "}")));
        }

        private void captureCommand(String op, int token, JSONObject data) throws JSONException {
            PitchClip take = clip;
            if ("capture".equals(op)) {
                AudioRecord rec = recorder;
                if (take != null || rec == null) {
                    captureError(id, token);
                    return;
                }
                cursor = -1;
                try {
                    PitchClip next = new PitchClip(token, rec.getSampleRate(), data.optDouble("seconds"));
                    describeInput(input -> {
                        if (clip == next) initialInput = input;
                    });
                    clip = next;
                } catch (RuntimeException invalid) {
                    captureError(id, token);
                }
                return;
            }
            if (take == null || take.token != token) return;
            if ("captureStop".equals(op)) take.stop = true;
            if ("captureCancel".equals(op)) clip = null;
            if ("capturePull".equals(op) && cursor >= 0 && data.getInt("offset") == cursor) {
                int offset = cursor;
                cursor = -1;
                encoder.execute(() -> {
                    if (clip != take) return;
                    String chunk = take.encodeChunk(offset);
                    main.post(() -> deliver(take, offset, chunk));
                });
            }
        }

        private boolean canDeliver(PitchClip take) {
            if (current != this || clip != take || channel != port) return false;
            if (paused || !page.isShown() || !allowed()) {
                clip = null;
                captureError(id, take.token);
                return false;
            }
            return true;
        }

        private void captured(PitchClip take) {
            if (clip == take) describeInput(input -> deliverMetadata(take, input));
        }

        private void deliverMetadata(PitchClip take, JSONObject finalInput) {
            if (!canDeliver(take)) return;
            cursor = 0;
            if (take.count == 0) clip = null;
            String data = "{\"op\":\"captured\",\"id\":" + id + ",\"token\":" + take.token
                    + ",\"rate\":" + take.rate + ",\"metadata\":{\"sampleCount\":" + take.count
                    + ",\"sampleStart\":" + take.sampleStart + ",\"firstReadMs\":" + take.firstReadNanos / 1e6
                    + ",\"lastReadMs\":" + take.lastReadNanos / 1e6 + ",\"input\":" + initialInput
                    + ",\"finalInput\":" + finalInput + "}}";
            port.postMessage(new WebMessage(data));
        }

        private void deliver(PitchClip take, int offset, String chunk) {
            if (!canDeliver(take)) return;
            cursor = offset + PitchClip.CHUNK_SAMPLES;
            if (cursor >= take.count) clip = null;
            port.postMessage(new WebMessage("{\"op\":\"captureChunk\",\"id\":" + id
                    + ",\"token\":" + take.token + ",\"offset\":" + offset
                    + ",\"pcm\":\"" + chunk + "\"}"));
        }

        @SuppressLint("MissingPermission")
        private AudioRecord open() {
            if (!allowed()) throw new SecurityException("microphone");
            AudioManager audio = (AudioManager) activity.getSystemService(Context.AUDIO_SERVICE);
            int source = MediaRecorder.AudioSource.VOICE_RECOGNITION;
            if ("system".equals(options.profile)) source = MediaRecorder.AudioSource.VOICE_COMMUNICATION;
            else if ("standard".equals(options.profile) && "true".equals(
                    audio.getProperty(AudioManager.PROPERTY_SUPPORT_AUDIO_SOURCE_UNPROCESSED))) {
                source = MediaRecorder.AudioSource.UNPROCESSED;
            }
            for (int rate : new int[]{48000, 44100}) {
                int min = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO,
                        AudioFormat.ENCODING_PCM_16BIT);
                if (min <= 0) continue;
                AudioRecord rec = new AudioRecord(source, rate, AudioFormat.CHANNEL_IN_MONO,
                        AudioFormat.ENCODING_PCM_16BIT, Math.max(min, rate / 5));
                if (rec.getState() == AudioRecord.STATE_INITIALIZED) return rec;
                rec.release();
            }
            throw new IllegalStateException("no supported input");
        }

        @Override
        public void run() {
            String reason = "stopped";
            try {
                if (!cancelled) capture();
            } catch (SecurityException denied) {
                reason = "permission";
            } catch (RuntimeException | UnsatisfiedLinkError unavailable) {
                reason = "input";
            }
            String result = cancelled ? "stopped" : reason;
            main.post(() -> finished(port, id, result));
        }

        private void capture() {
            System.loadLibrary("ultra_pitch");
            Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO);
            AudioRecord rec = open();
            AutomaticGainControl autoGain = null;
            AudioRouting.OnRoutingChangedListener routing = ignored -> publishInput();
            long detector = 0;
            try {
                if (cancelled) return;
                int rate = rec.getSampleRate();
                detector = newDetector(rate);
                if (detector == 0) throw new IllegalStateException("sample rate");
                if ("iphone".equals(options.profile) && AutomaticGainControl.isAvailable()) {
                    autoGain = AutomaticGainControl.create(rec.getAudioSessionId());
                    if (autoGain != null) autoGain.setEnabled(true);
                }
                float[] value = new float[3];
                short[] block = new short[4096];
                rec.startRecording();
                if (rec.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) {
                    throw new IllegalStateException("input unavailable");
                }
                recorder = rec;
                rec.addOnRoutingChangedListener(routing, main);
                main.post(this::publishInput);
                int filled = 0, remaining = rate / 50;
                long sampleEnd = 0;
                long lastFrame = SystemClock.elapsedRealtime();
                while (!cancelled) {
                    // At 250/500 ms only the latest complete analysis window
                    // matters. Drain older PCM without transferring it over JNI.
                    int discard = remaining - block.length;
                    int request = discard > 0 ? Math.min(discard, block.length) : remaining;
                    PitchClip take = clip;
                    int n = rec.read(block, filled, request, AudioRecord.READ_NON_BLOCKING);
                    if (n < 0) throw new IllegalStateException("input disconnected");
                    long readNanos = System.nanoTime();
                    // Even at slow analysis intervals a capture includes every input sample.
                    if (take != null && take.append(block, filled, n, sampleEnd, readNanos)) {
                        main.post(() -> captured(take));
                    }
                    sampleEnd += n;
                    if (n == 0) {
                        if (SystemClock.elapsedRealtime() - lastFrame > 1200) {
                            throw new IllegalStateException("input stalled");
                        }
                        // Nonblocking reads bound stop latency even if the input stalls.
                        SystemClock.sleep(Math.max(3, Math.min(20, request * 1000 / rate - 2)));
                        continue;
                    }
                    remaining -= n;
                    if (discard > 0) continue;
                    filled += n;
                    if (remaining > 0) continue;
                    Options config = options;
                    if (!readPitch(detector, block, filled, config.gain, config.floor, config.hybrid, value)) {
                        throw new IllegalStateException("invalid analysis block");
                    }
                    lastFrame = SystemClock.elapsedRealtime();
                    filled = 0;
                    remaining = rate * config.intervalMs / 1000;
                    emit(rate, config, value[0], value[1], value[2], sampleEnd, readNanos);
                }
            } finally {
                recorder = null;
                rec.removeOnRoutingChangedListener(routing);
                if (detector != 0) freeDetector(detector);
                if (autoGain != null) autoGain.release();
                rec.release();
            }
        }

        private void emit(int rate, Options config, float hz, float confidence, float rms,
                          long sampleEnd, long readNanos) {
            long seq = ++sequence;
            if (!posting.compareAndSet(false, true)) return;
            long analyzedNanos = System.nanoTime();
            main.post(() -> {
                posting.set(false);
                if (current != this || cancelled || channel != port) return;
                String data = "{\"op\":\"frame\",\"id\":" + id + ",\"rate\":" + rate
                        + ",\"sequence\":" + seq + ",\"sampleEnd\":" + sampleEnd
                        + ",\"readMs\":" + readNanos / 1e6 + ",\"analyzedMs\":" + analyzedNanos / 1e6
                        + ",\"postedMs\":" + System.nanoTime() / 1e6
                        + ",\"gain\":" + config.gain + ",\"hybrid\":" + config.hybrid + ",\"freq\":" + hz
                        + ",\"confidence\":" + confidence + ",\"rms\":" + rms + "}";
                port.postMessage(new WebMessage(data));
            });
        }
    }
}
