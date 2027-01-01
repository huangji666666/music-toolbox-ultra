#include "BeatClock.h"

#include <aaudio/AAudio.h>
#include <jni.h>

using namespace ultra;

namespace {

struct Output {
    AAudioStream* stream = nullptr;
    std::unique_ptr<BeatClock> clock;
    std::atomic<bool> disconnected{false};
    int rate = 0;
    int previousUnderruns = 0;

    // Called from BeatPlayer.poll, never the real-time render callback. Keep
    // the two-burst latency on healthy outputs and adapt only this stream.
    int checkOutput() {
        const int underruns = AAudioStream_getXRunCount(stream);
        if (underruns > previousUnderruns) {
            previousUnderruns = underruns;
            const int burst = AAudioStream_getFramesPerBurst(stream);
            const int size = AAudioStream_getBufferSizeInFrames(stream);
            const int capacity = AAudioStream_getBufferCapacityInFrames(stream);
            if (burst > 0 && size > 0 && size < capacity)
                AAudioStream_setBufferSizeInFrames(stream, size + std::min(burst, capacity - size));
        }
        return underruns;
    }

    ~Output() {
        if (stream) {
            AAudioStream_requestStop(stream);
            AAudioStream_close(stream);
        }
    }
    static aaudio_data_callback_result_t play(AAudioStream*, void* data, void* output, int32_t batch) {
        static_cast<Output*>(data)->clock->render(static_cast<float*>(output),batch);
        return AAUDIO_CALLBACK_RESULT_CONTINUE;
    }
    static void error(AAudioStream*, void* data, aaudio_result_t) {
        static_cast<Output*>(data)->disconnected.store(true);
    }
    bool open(Score&& score, Tempo params, int level) {
        AAudioStreamBuilder* builder = nullptr;
        if (AAudio_createStreamBuilder(&builder) != AAUDIO_OK) return false;
        AAudioStreamBuilder_setPerformanceMode(builder, AAUDIO_PERFORMANCE_MODE_LOW_LATENCY);
        AAudioStreamBuilder_setFormat(builder, AAUDIO_FORMAT_PCM_FLOAT);
        AAudioStreamBuilder_setChannelCount(builder,2);
        AAudioStreamBuilder_setDataCallback(builder,play,this);
        AAudioStreamBuilder_setErrorCallback(builder,error,this);
        auto result = AAudioStreamBuilder_openStream(builder,&stream);
        AAudioStreamBuilder_delete(builder);
        if(result != AAUDIO_OK || !stream) return false;
        rate = AAudioStream_getSampleRate(stream);
        if(rate<=0 || AAudioStream_getChannelCount(stream)!=2 ||
            AAudioStream_getFormat(stream)!=AAUDIO_FORMAT_PCM_FLOAT) return false;
        const auto burst = AAudioStream_getFramesPerBurst(stream);
        if(burst>0) AAudioStream_setBufferSizeInFrames(stream,burst*2);
        clock=std::make_unique<BeatClock>(std::move(score),rate,params,rate/60);
        clock->setLevel(level);
        return AAudioStream_requestStart(stream)==AAUDIO_OK;
    }
};

Output* get(jlong ptr) { return reinterpret_cast<Output*>(ptr); }

// JNI inputs have been checked in BeatNative. No JNI calls run on the callback.
bool readScore(JNIEnv* env, Score& score, jint beats, jint rate, jint revision, jboolean drums,
               jobjectArray clips, jdoubleArray events) {
    score.beats=beats;
    score.sampleRate=rate;
    score.revision=revision;
    score.drums=drums;
    for (int i=0,size=env->GetArrayLength(clips);i<size;++i) {
        auto bytes=static_cast<jbyteArray>(env->GetObjectArrayElement(clips,i));
        if (!bytes) return false;
        int length=env->GetArrayLength(bytes);
        score.clips.emplace_back(length/2);
        env->GetByteArrayRegion(bytes,0,length,reinterpret_cast<jbyte*>(score.clips.back().data()));
        env->DeleteLocalRef(bytes);
        if(env->ExceptionCheck()) return false;
    }
    const int length=env->GetArrayLength(events);
    if (length) {
        std::vector<jdouble> buffer(length);
        env->GetDoubleArrayRegion(events,0,length,buffer.data());
        if(env->ExceptionCheck()) return false;
        score.hits.reserve(length/3);
        for(int i=0;i<length;i+=3)
            score.hits.push_back({buffer[i],static_cast<int>(buffer[i+1]),static_cast<float>(buffer[i+2])});
    }
    return true;
}
}

#define JNI_METHOD(type,method) extern "C" JNIEXPORT type JNICALL Java_com_huangji_musictoolboxultra_BeatNative_##method

JNI_METHOD(jlong, loadScore)(JNIEnv* env, jclass, jlong ptr, jint beats, jint rate, jint revision,
                             jboolean drums, jobjectArray clips, jdoubleArray events,
                             jdouble bpm, jdouble target, jdouble step, jdouble interval, jdouble remaining,
                             jint gain) {
    Score score;
    if(!readScore(env,score,beats,rate,revision,drums,clips,events)) return 0;
    if(ptr) {
        get(ptr)->clock->replace(std::move(score));
        return ptr;
    }
    auto output=std::make_unique<Output>();
    if(!output->open(std::move(score),{bpm,target,step,interval,remaining},gain)) return 0;
    return reinterpret_cast<jlong>(output.release());
}

JNI_METHOD(void, adjust)(JNIEnv*,jclass,jlong ptr,jint bpm,jint level,jint interval) {
    auto& clock=*get(ptr)->clock;
    if(bpm>0) clock.setBpm(bpm);
    if(level>=0) clock.setLevel(level);
    if(interval>0) clock.setInterval(interval);
}

JNI_METHOD(jboolean, playing)(JNIEnv*,jclass,jlong ptr,jboolean resume) {
    auto* stream=get(ptr)->stream;
    if(resume) return AAudioStream_requestStart(stream)==AAUDIO_OK;
    if(AAudioStream_requestPause(stream)!=AAUDIO_OK) return false;
    auto state=AAudioStream_getState(stream);
    if(state==AAUDIO_STREAM_STATE_PAUSING)
        AAudioStream_waitForStateChange(stream,state,&state,300000000);
    return state==AAUDIO_STREAM_STATE_PAUSED;
}

JNI_METHOD(jboolean, sample)(JNIEnv* env,jclass,jlong ptr,jintArray output) {
    auto* device=get(ptr);
    if(device->disconnected.load()) return false;
    auto& clock=*device->clock;
    const auto p=clock.position();
    clock.collect();
    const auto buffered=std::clamp<int64_t>(AAudioStream_getFramesWritten(device->stream) -
        AAudioStream_getFramesRead(device->stream),0,device->rate/4);
    const jint snapshot[]={p.beat,p.age,p.duration,p.milliBpm,p.remaining,p.revision,p.done,p.serial,
        device->rate,int(buffered),device->checkOutput()};
    env->SetIntArrayRegion(output,0,11,snapshot);
    return !env->ExceptionCheck();
}

JNI_METHOD(void, release)(JNIEnv*,jclass,jlong ptr) {
    delete get(ptr);
}
