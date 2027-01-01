// Compile with PitchClip.java, then run com.huangji.musictoolboxultra.qa_pitch43_pcm.
package com.huangji.musictoolboxultra;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Base64;

public final class qa_pitch43_pcm {
    private static void require(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    private static short value(long sample) {
        return (short) ((sample * 23) ^ (sample >> 4));
    }

    private static void check(int rate, int interval, double seconds) {
        PitchClip clip = new PitchClip(1, rate, seconds);
        long first = 1_234_567_890_000L;
        long sample = first;
        int remaining = rate / 50, filled = 0;
        short[] block = new short[4096];
        int n = 0;
        while (true) {
            int discard = remaining - block.length;
            int request = discard > 0 ? Math.min(discard, block.length) : remaining;
            n = Math.min(request, 53 + n % 1600);
            for (int i = 0; i < n; ++i) block[filled+i] = value(sample+i);
            boolean complete = clip.append(block, filled, n, sample, sample * 1000);
            sample += n;
            if (complete) break;
            remaining -= n;
            if (discard > 0) continue;
            filled += n;
            if (remaining == 0) {
                remaining = rate * interval / 1000;
                filled = 0;
            }
            require(sample - first < rate * (seconds + 1), "recording never completed");
        }
        require(!clip.append(block, 0, 10, sample, sample * 1000), "capture completed twice");
        require(clip.count == Math.round(rate * seconds), "length");
        require(clip.sampleStart == first && clip.firstReadNanos == first * 1000, "start alignment");
        for (int i=0; i<clip.count; i+=PitchClip.CHUNK_SAMPLES) {
            byte[] raw = Base64.getDecoder().decode(clip.encodeChunk(i));
            ByteBuffer data = ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN);
            int end = Math.min(clip.count, i + PitchClip.CHUNK_SAMPLES);
            for (int j=i; j<end; ++j) require(data.getShort()==value(first+j), "lost sample");
            require(!data.hasRemaining(), "extra sample");
        }
        System.out.println("PASS "+rate+" Hz / "+interval+" ms / "+clip.count+" samples");
    }

    public static void main(String[] args) {
        for (int rate : new int[]{44100,48000}) {
            for (int interval : new int[]{32,250,500}) check(rate,interval,1.25);
            check(rate,32,60);
        }
        PitchClip clip = new PitchClip(5,48000,30);
        short[] shortInput = {32767,-32768,-1,0};
        PitchClip tail = new PitchClip(6,48000,3d/48000);
        require(tail.append(shortInput,0,4,0,9000) && tail.count == 3,"fractional resume");
        require(!clip.append(shortInput,0,4,700,9000), "premature finish");
        clip.stop = true;
        require(clip.append(shortInput,0,0,704,13000) && clip.count == 4, "early stop");
        require(clip.lastReadNanos == 9000, "last read timestamp");
        require(clip.encodeChunk(0).equals("/38AgP//AAA="), "PCM16LE encoding");
        for (double duration : new double[]{Double.NaN,0,-1,60+1d/48000}) {
            try {
                new PitchClip(1,48000,duration);
                throw new AssertionError("duration must be rejected");
            } catch (IllegalArgumentException expected) {}
        }
        System.out.println("PASS bounded length, early stop, PCM16LE");
    }
}
