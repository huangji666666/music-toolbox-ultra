// Portable transport regression tests. No NDK, audio device or Java required.
#include "../android/src/main/cpp/BeatClock.h"
#include <cassert>
#include <iostream>
#include <thread>
using namespace ultra;

static Score impulses(int rate, int beats = 2, int revision = 1, int value = 8192) {
    Score score{beats, rate, revision, false, {{int16_t(value)}}, {}};
    for (int i=0; i<beats; ++i) score.hits.push_back({double(i), 0, 1});
    return score;
}

static Tempo fixed(double bpm) { return {bpm,bpm,0,0,0}; }

static void grid(int rate, int bpm, int meter, int cycles) {
    Score score = impulses(rate,meter);
    for (int beat=0; beat<meter; ++beat) {
        score.hits.push_back({beat + 2./3, 0, .5f});
        if (beat==0) score.hits.push_back({0, 0, 1.f});
    }
    std::sort(score.hits.begin(), score.hits.end(),
              [](const Hit& a, const Hit& b) { return a.beat < b.beat; });
    constexpr int lead=13;
    BeatClock clock(std::move(score), rate, fixed(bpm), lead);
    std::array<float,2*512> out;
    const int end = std::lround(cycles * meter * 60. * rate/bpm) + lead;
    int hits=0;
    for (int i=0; i<end;) {
        const int frames=std::min(end-i, i%2==0?191:512);
        clock.render(out.data(),frames);
        for (int frame=0; frame<frames; ++frame) {
            const float sample = out[2*frame];
            assert(sample==out[2*frame+1]);
            if (sample==0) continue;
            const int beat=hits/2;
            const double expected=(beat + (hits%2 ? 2./3 : 0.)) * 60. * rate/bpm + lead;
            assert(std::abs(i + frame - expected) <= .50001);
            assert(sample==(hits%2 ? .125f : beat%meter ? .25f : .5f));
            ++hits;
        }
        i+=frames;
    }
    assert(hits==cycles*meter*2);
    assert(clock.position().serial==cycles*meter);
    std::cout << rate << " Hz, " << bpm << " BPM: " << hits
              << " swung attacks within half a frame; no drift\n";
}

static void ramp(int rate, int sign) {
    const int target=120+sign*5;
    BeatClock clock(impulses(rate,4), rate, {120.,double(target),2,1,.5});
    std::vector<float> out(rate*2);
    clock.render(out.data(),rate/2);
    assert(clock.position().milliBpm==120000);
    clock.render(out.data(),1);
    assert(clock.position().milliBpm==(120+2*sign)*1000);
    assert(clock.position().duration==std::lround(60.*rate/(120+2*sign)));
    assert(clock.position().remaining==999);
    clock.render(out.data(),rate);
    assert(clock.position().milliBpm==(120+4*sign)*1000);
    assert(!clock.position().done);
    clock.render(out.data(),rate);
    assert(clock.position().milliBpm==target*1000 && clock.position().done);
    clock.render(out.data(),rate);
    assert(std::all_of(out.begin(),out.end(),[](float x){return x==0;}));
}

static void swapAndControls() {
    const int rate=48000;
    std::vector<float> out(rate*2);
    auto first=impulses(rate);
    first.clips[0].resize(rate,8192);
    BeatClock clock(std::move(first), rate, fixed(120));
    clock.render(out.data(),rate/4);
    clock.setBpm(240000);
    clock.replace(impulses(rate, 2, 2, 100));
    clock.replace(impulses(rate/2, 2, 3, 16384)); // newest wins
    clock.render(out.data(),rate/4);
    assert(clock.position().revision==1 && clock.position().milliBpm==120000);
    clock.render(out.data(),3);
    assert(clock.position().revision==3 && clock.position().milliBpm==240000);
    assert(out[0]==.75f && out[2]==.5f && out[4]==.25f); // old tail + resampled new clip
    clock.collect();
    clock.setLevel(0);
    clock.render(out.data(),rate/4-3);
    assert(out[0]==0);
    clock.setLevel(500);
    clock.render(out.data(),1);
    assert(out[0]==.375f && clock.position().serial==3);
    clock.render(out.data(),rate);
    clock.collect();

    BeatClock lite(impulses(rate),rate,{120,300,1,5,5});
    lite.render(out.data(),rate);
    assert(lite.position().remaining==4000);
    lite.setInterval(2000);
    lite.render(out.data(),rate);
    const auto paused=lite.position();
    // Hardware pause stops calling render(). Reads cannot advance the clock.
    for(int i=0;i<10;++i) assert(lite.position().remaining==paused.remaining);
    lite.render(out.data(),rate);
    lite.render(out.data(),1);
    assert(lite.position().milliBpm==121000);
}

static void threadStress() {
    BeatClock clock(impulses(48000),48000,fixed(250));
    std::atomic<bool> run{true};
    std::thread audio([&] {
        float out[2*128];
        while(run.load()) clock.render(out,128);
    });
    for(int i=1;i<=20000;++i) {
        clock.replace(impulses(48000,7,i));
        const auto p=clock.position();
        assert(p.revision<=i && p.beat<7);
        clock.collect();
    }
    run.store(false);
    audio.join();
}

int main() {
    for (int rate: {44100,48000}) {
        grid(rate,120,2,12);
        grid(rate,137,7,257);
        ramp(rate,1);
        ramp(rate,-1);
    }
    swapAndControls();
    threadStress();
    std::cout << "PASS frame clock, sample-rate conversion, tails, mute, tempo, ramps, concurrent score swap\n";
}
