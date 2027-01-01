package com.huangji.musictoolboxultra;

import android.util.Base64;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** All calls into an individual stream are serialized on the service's worker. */
final class BeatNative implements AutoCloseable {
    private long handle;
    private final int[] fields = new int[11];

    static final class Program {
        final String kind;
        final int rate, beats, revision, gain;
        final boolean drums;
        final double bpm, start, target, step, interval, remaining;
        final byte[][] samples;
        final double[] events;

        Program(String data) throws JSONException {
            JSONObject json = new JSONObject(data);
            kind = json.getString("kind");
            boolean ramp = "range".equals(kind) || "lite".equals(kind);
            require(ramp || "metro".equals(kind) || "drum".equals(kind));
            drums = json.getBoolean("drums");
            rate = json.getInt("rate");
            beats = json.getInt("beats");
            revision = json.getInt("rev");
            gain = json.getInt("gain");
            require(rate >= 8000 && rate <= 192000 && beats >= 1 && beats <= 32 * 13);
            require(gain >= 0 && gain <= 4000 && revision > 0);
            bpm = json.getDouble("bpm");
            start = ramp ? json.getDouble("start") : bpm;
            target = ramp ? json.getDouble("target") : bpm;
            step = ramp ? json.getDouble("step") : 0;
            interval = ramp ? json.getDouble("interval") : 0;
            remaining = ramp ? json.getDouble("remaining") : 0;
            require(bpm >= 30 && bpm <= 300 && start >= 30 && start <= 300);
            if (ramp) {
                require(target >= 30 && target <= 300 && step >= 1 && step <= 30);
                require(interval >= 1 && interval <= 600 && remaining > 0 && remaining <= interval);
            }

            JSONArray clips = json.getJSONArray("samples");
            require(clips.length() <= 64);
            samples = new byte[clips.length()][];
            int total = 0;
            for (int i = 0; i < samples.length; ++i) {
                byte[] bytes = Base64.decode(clips.getString(i), Base64.NO_WRAP);
                total += bytes.length;
                require(bytes.length >= 2 && bytes.length % 2 == 0 && total <= 8388608);
                samples[i] = bytes;
            }
            JSONArray hits = json.getJSONArray("events");
            require(hits.length() % 3 == 0 && hits.length() <= 3 * 65536);
            events = new double[hits.length()];
            for (int i = 0; i < events.length; i += 3) {
                double at = hits.getDouble(i), clip = hits.getDouble(i + 1), level = hits.getDouble(i + 2);
                require(at >= 0 && at < beats && (i == 0 || at >= events[i - 3]));
                require(clip == (int) clip && clip >= 0 && clip < samples.length && level >= 0 && level <= 8);
                events[i] = at;
                events[i + 1] = clip;
                events[i + 2] = level;
            }
        }

        private static void require(boolean condition) throws JSONException {
            if (!condition) throw new JSONException("节拍数据不完整");
        }
    }

    static final class Position {
        final int beat, milliBpm, remaining, revision, serial, rate, underruns;
        final double age, duration;
        final boolean complete;

        Position(int[] snapshot) {
            rate = snapshot[8];
            beat = snapshot[0];
            age = (snapshot[1] - snapshot[9]) / (double) rate;
            duration = snapshot[2] / (double) rate;
            milliBpm = snapshot[3];
            remaining = snapshot[4];
            revision = snapshot[5];
            complete = snapshot[6] != 0;
            serial = snapshot[7];
            underruns = snapshot[10];
        }
    }

    void submit(Program p) {
        if (handle == 0) System.loadLibrary("ultra_beat");
        long stream = loadScore(handle, p.beats, p.rate, p.revision, p.drums, p.samples, p.events,
                p.bpm, p.target, p.step, p.interval, p.remaining, p.gain);
        if (stream == 0) throw new IllegalStateException("当前输出设备未能开启 AAudio");
        handle = stream;
    }

    void update(int tempo, int level, int seconds) {
        if (handle != 0) adjust(handle, tempo, level, seconds * 1000);
    }

    boolean setPlaying(boolean resume) {
        return handle != 0 && playing(handle, resume);
    }

    Position poll() {
        return handle != 0 && sample(handle, fields) ? new Position(fields) : null;
    }

    @Override
    public void close() {
        if (handle != 0) release(handle);
        handle = 0;
    }

    private static native long loadScore(long handle, int beats, int rate, int revision, boolean drums,
                                         byte[][] clips, double[] events, double bpm, double target,
                                         double step, double interval, double remaining, int gain);
    private static native void adjust(long handle, int milliBpm, int level, int intervalMillis);
    private static native boolean playing(long handle, boolean resume);
    private static native boolean sample(long handle, int[] output);
    private static native void release(long handle);
}
