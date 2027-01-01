#ifndef ULTRA_PITCH_H
#define ULTRA_PITCH_H
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct UltraPitchDetector UltraPitchDetector;

typedef struct {
    float hz;
    float confidence;
    float rms;
    uint32_t valid;
    uint64_t frames;
} UltraPitchReading;

/* One owner on one analysis thread. The caller owns PCM and result storage.
 * Input: signed mono PCM16, sample rate in Hz, time in frames from creation.
 * Return NULL for unsupported rates. Destroy once, after the last read. */
UltraPitchDetector *ultra_pitch_v1_create(uint32_t sample_rate);
void ultra_pitch_v1_destroy(UltraPitchDetector *engine);

/* One block of at most 4096 frames per call. Hybrid = 0: YIN; 1: YIN + HPS.
 * Returns 1 on success, including silence (valid=0), or 0 on invalid input.
 * A silent reading must not be interpreted as an API failure. */
int32_t ultra_pitch_v1_process(
    UltraPitchDetector *engine, const int16_t *pcm, uint32_t count,
    float gain, float rms_floor, uint32_t hybrid, UltraPitchReading *result);

#ifdef __cplusplus
}
#endif
#endif
