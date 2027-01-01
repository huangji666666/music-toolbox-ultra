package com.huangji.musictoolboxultra;

import android.media.AudioDeviceInfo;
import android.media.AudioRecord;
import android.media.AudioRecordingConfiguration;
import android.media.MediaRecorder;
import android.media.MicrophoneInfo;
import android.media.audiofx.AudioEffect;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;

/** Reports the active recording path, without device addresses or accessory names. */
final class PitchInput {
    private PitchInput() {}

    static JSONObject describe(AudioRecord recorder) {
        JSONObject result = new JSONObject();
        JSONArray microphones = new JSONArray();
        try {
            result.put("activeMicrophones", microphones);
            if (recorder == null) return result;
            result.put("sampleRate", recorder.getSampleRate())
                    .put("channels", recorder.getChannelCount())
                    .put("bufferFrames", recorder.getBufferSizeInFrames())
                    .put("source", source(recorder.getAudioSource()));
            AudioDeviceInfo route = recorder.getRoutedDevice();
            if (route != null) {
                result.put("deviceType", route.getType()).put("route", routeName(route.getType()));
            }
            if (Build.VERSION.SDK_INT >= 29) {
                AudioRecordingConfiguration config = recorder.getActiveRecordingConfiguration();
                if (config != null) {
                    result.put("hardwareRate", config.getFormat().getSampleRate())
                            .put("hardwareChannels", config.getFormat().getChannelCount())
                            .put("activeSource", source(config.getAudioSource()))
                            .put("silenced", config.isClientSilenced());
                    JSONArray effects = new JSONArray();
                    for (AudioEffect.Descriptor effect : config.getEffects()) {
                        if (AudioEffect.EFFECT_TYPE_AGC.equals(effect.type)) effects.put("AGC");
                        else if (AudioEffect.EFFECT_TYPE_AEC.equals(effect.type)) effects.put("AEC");
                        else if (AudioEffect.EFFECT_TYPE_NS.equals(effect.type)) effects.put("NS");
                        else effects.put("other");
                    }
                    result.put("effects", effects);
                }
            }
        } catch (RuntimeException | JSONException unavailable) {
            // A route can disappear while it is being queried. Keep known fields.
        }
        if (Build.VERSION.SDK_INT >= 28 && recorder != null) {
            try {
                for (MicrophoneInfo mic : recorder.getActiveMicrophones()) {
                    JSONObject info = new JSONObject().put("location", location(mic.getLocation()))
                            .put("directionality", directionality(mic.getDirectionality()));
                    // Android reports coordinates in metres relative to the device, not the screen.
                    MicrophoneInfo.Coordinate3F p = mic.getPosition();
                    if (p != null && !p.equals(MicrophoneInfo.POSITION_UNKNOWN)
                            && Float.isFinite(p.x) && Float.isFinite(p.y) && Float.isFinite(p.z)) {
                        info.put("position", new JSONArray().put(p.x).put(p.y).put(p.z));
                    }
                    microphones.put(info);
                }
            } catch (IOException | RuntimeException | JSONException unavailable) {
                // Some drivers expose only the route. Never infer microphone placement from it.
            }
        }
        return result;
    }

    private static String location(int value) {
        switch (value) {
            case MicrophoneInfo.LOCATION_MAINBODY: return "MAINBODY";
            case MicrophoneInfo.LOCATION_MAINBODY_MOVABLE: return "MAINBODY_MOVABLE";
            case MicrophoneInfo.LOCATION_PERIPHERAL: return "PERIPHERAL";
            default: return "UNKNOWN";
        }
    }

    private static String directionality(int value) {
        switch (value) {
            case MicrophoneInfo.DIRECTIONALITY_OMNI: return "OMNI";
            case MicrophoneInfo.DIRECTIONALITY_BI_DIRECTIONAL: return "BI_DIRECTIONAL";
            case MicrophoneInfo.DIRECTIONALITY_CARDIOID: return "CARDIOID";
            case MicrophoneInfo.DIRECTIONALITY_HYPER_CARDIOID: return "HYPER_CARDIOID";
            case MicrophoneInfo.DIRECTIONALITY_SUPER_CARDIOID: return "SUPER_CARDIOID";
            default: return "UNKNOWN";
        }
    }

    private static String source(int type) {
        switch (type) {
            case MediaRecorder.AudioSource.VOICE_RECOGNITION: return "VOICE_RECOGNITION";
            case MediaRecorder.AudioSource.VOICE_COMMUNICATION: return "VOICE_COMMUNICATION";
            case MediaRecorder.AudioSource.UNPROCESSED: return "UNPROCESSED";
            case MediaRecorder.AudioSource.MIC: return "MIC";
            default: return Integer.toString(type);
        }
    }

    private static String routeName(int type) {
        switch (type) {
            case AudioDeviceInfo.TYPE_BUILTIN_MIC: return "内置麦克风";
            case AudioDeviceInfo.TYPE_BLE_HEADSET:
            case AudioDeviceInfo.TYPE_BLUETOOTH_SCO: return "蓝牙麦克风";
            case AudioDeviceInfo.TYPE_WIRED_HEADSET: return "有线耳麦";
            case AudioDeviceInfo.TYPE_USB_HEADSET:
            case AudioDeviceInfo.TYPE_USB_DEVICE:
            case AudioDeviceInfo.TYPE_USB_ACCESSORY: return "USB 音频输入";
            case AudioDeviceInfo.TYPE_LINE_ANALOG:
            case AudioDeviceInfo.TYPE_LINE_DIGITAL: return "线路输入";
            default: return "其他音频输入";
        }
    }
}
