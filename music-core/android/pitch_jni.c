#include <jni.h>
#include "ultra_pitch.h"

JNIEXPORT jlong JNICALL
Java_com_huangji_musictoolboxultra_PitchBridge_newDetector(
    JNIEnv *env, jclass cls, jint sample_rate) {
    return (jlong)(intptr_t)ultra_pitch_v1_create((uint32_t)sample_rate);
}

JNIEXPORT jboolean JNICALL
Java_com_huangji_musictoolboxultra_PitchBridge_readPitch(
    JNIEnv *env, jclass cls, jlong handle, jshortArray input, jint count,
    jfloat gain, jfloat rms_floor, jboolean hybrid, jfloatArray output) {
    if (count < 1 || count > 4096 || !input || !output ||
        (*env)->GetArrayLength(env, input) < count ||
        (*env)->GetArrayLength(env, output) < 3) return JNI_FALSE;
    // Keep Android's GC free to run during analysis: never pin the Java array.
    int16_t pcm[4096];
    (*env)->GetShortArrayRegion(env, input, 0, count, pcm);
    if ((*env)->ExceptionCheck(env)) return JNI_FALSE;
    UltraPitchReading r;
    if (!ultra_pitch_v1_process((UltraPitchDetector *)(intptr_t)handle, pcm,
        (uint32_t)count, gain, rms_floor, hybrid, &r)) return JNI_FALSE;
    jfloat result[] = {r.hz, r.confidence, r.rms};
    (*env)->SetFloatArrayRegion(env, output, 0, 3, result);
    return (*env)->ExceptionCheck(env) ? JNI_FALSE : JNI_TRUE;
}

JNIEXPORT void JNICALL
Java_com_huangji_musictoolboxultra_PitchBridge_freeDetector(
    JNIEnv *env, jclass cls, jlong handle) {
    ultra_pitch_v1_destroy((UltraPitchDetector *)(intptr_t)handle);
}
