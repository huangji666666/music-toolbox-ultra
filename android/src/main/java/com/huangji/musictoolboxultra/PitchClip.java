package com.huangji.musictoolboxultra;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Base64;

/** Single-writer PCM snapshot. The audio worker only copies newly read samples. */
final class PitchClip {
    static final int CHUNK_SAMPLES = 24 * 1024;

    final int token;
    final int rate;
    private final short[] pcm;
    volatile boolean stop;
    private boolean sealed;
    int count;
    long sampleStart;
    long firstReadNanos;
    long lastReadNanos;

    PitchClip(int token, int rate, double seconds) {
        if (token <= 0 || (rate != 48000 && rate != 44100) || !(seconds >= 1d / rate && seconds <= 60)) {
            throw new IllegalArgumentException("Invalid capture");
        }
        this.token = token;
        this.rate = rate;
        pcm = new short[(int) Math.round(rate * seconds)];
    }

    /** Returns true exactly once, including when stopped while waiting for input. */
    boolean append(short[] block, int offset, int length, long sample, long readNanos) {
        if (sealed) return false;
        if (count == 0) sampleStart = sample;
        if (!stop && length > 0) {
            if (count == 0) firstReadNanos = readNanos;
            lastReadNanos = readNanos;
            int take = Math.min(length, pcm.length - count);
            System.arraycopy(block, offset, pcm, count, take);
            count += take;
        }
        sealed = stop || count == pcm.length;
        return sealed;
    }

    /** Called on the encoder thread only after publication of the sealed clip. */
    String encodeChunk(int offset) {
        if (!sealed || offset < 0 || offset >= count) throw new IllegalStateException("Invalid PCM range");
        int length = Math.min(CHUNK_SAMPLES, count - offset);
        ByteBuffer bytes = ByteBuffer.allocate(2 * length).order(ByteOrder.LITTLE_ENDIAN);
        bytes.asShortBuffer().put(pcm, offset, length);
        return Base64.getEncoder().encodeToString(bytes.array());
    }
}
