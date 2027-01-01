#pragma once
#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <memory>
#include <vector>

namespace ultra {

struct Hit {
    double beat;
    int clip;
    float gain;
};

struct Score {
    int beats = 0;
    int sampleRate = 0;
    int revision = 0;
    bool drums = false;
    std::vector<std::vector<int16_t>> clips;
    std::vector<Hit> hits;
};

struct Tempo {
    double bpm, target, step, interval, remaining;
};

struct Position {
    int beat = -1, age = 0, duration = 0, milliBpm = 0;
    int remaining = 0, revision = 0, done = 0, serial = 0;
};

// One control thread owns score storage and one audio callback consumes it.
// A score change lands on the next beat; the control thread frees the old
// score only once all its ringing voices are silent.
class BeatClock {
    struct Bank {
        explicit Bank(Score&& source) : score(std::move(source)) {}
        Score score;
        std::atomic<int> ringing{0};
    };
    struct Voice {
        Bank* bank;
        const std::vector<int16_t>* sample;
        double index, step;
        float amplitude;
    };
    static constexpr size_t maxVoices = 128;
    std::array<Voice, maxVoices> voices{};
    size_t count = 0, cursor = 0;
    int rate, index = -1, serial = 0;
    double beatStart = 0, beatLength = 0, nextHit = 0;
    double bpm, target, delta, interval, changeAt, nextBeat;
    int64_t frame = 0;
    bool complete = false;
    Bank* active;
    std::atomic<Bank*> next{nullptr}, previous{nullptr};
    std::vector<std::unique_ptr<Bank>> tails;
    std::atomic<int> tempo{0}, stepMs{0}, level{1000};

    // A snapshot is published once per output block, never per sample.
    std::atomic<unsigned> sequence{0};
    std::array<std::atomic<int>,8> fields{};

    void publish() {
        const int remaining = delta == 0 ? 0 : int(std::max(0., changeAt - frame) * 1000. / rate);
        sequence.fetch_add(1);
        fields[0] = index; fields[1] = int(frame - beatStart);
        fields[2] = int(beatLength + .5); fields[3] = int(bpm * 1000. + .5);
        fields[4] = remaining; fields[5] = active->score.revision;
        fields[6] = complete; fields[7] = serial;
        sequence.fetch_add(1);
    }

    void findHit() {
        const auto& hits = active->score.hits;
        nextHit = cursor < hits.size() && hits[cursor].beat < index + 1
            ? beatStart + (hits[cursor].beat - index) * beatLength
            : nextBeat;
    }

    void beginBeat() {
        if (!previous.load()) {
            if (auto* updated = next.exchange(nullptr)) {
                auto* old = active;
                active = updated;
                previous.store(old);
            }
        }
        if (delta == 0) {
            const int value = tempo.exchange(0);
            if (value > 0) bpm = value / 1000.;
        }
        index = (index + 1) % active->score.beats;
        serial = serial == INT32_MAX ? 1 : serial + 1;
        beatStart = nextBeat;
        beatLength = 60. * rate / bpm;
        nextBeat += beatLength;
        const auto& hits = active->score.hits;
        cursor = std::lower_bound(hits.begin(),hits.end(),index,
            [](const Hit& hit, int beat){ return hit.beat < beat; }) - hits.begin();
        findHit();
    }

    void removeVoice(size_t pos) {
        voices[pos].bank->ringing.fetch_sub(1);
        voices[pos] = voices[--count];
    }

    void trigger(const Hit& hit) {
        if (count == maxVoices) {
            // Drop the tail closest to silence in a dense roll, not a new attack.
            size_t end = 0;
            for (size_t i=1;i<count;++i) {
                if (voices[i].sample->size()-voices[i].index <
                    voices[end].sample->size()-voices[end].index) end=i;
            }
            removeVoice(end);
        }
        active->ringing.fetch_add(1);
        voices[count++] = {active,&active->score.clips[hit.clip],0.,
            double(active->score.sampleRate)/rate,hit.gain/32768.f};
    }

public:
    BeatClock(Score&& score, int outputRate, Tempo params, int lead=0) :
        rate(outputRate), bpm(params.bpm), target(params.target), delta(params.step),
        interval(params.interval * rate), changeAt(lead + params.remaining * rate),
        nextBeat(lead), active(new Bank(std::move(score))) { publish(); }

    // Destruction is only legal after the stream has closed.
    ~BeatClock() {
        delete next.load(); delete previous.load(); delete active;
    }
    void setBpm(int milliBpm) { tempo.store(milliBpm); }
    void setInterval(int ms) { stepMs.store(ms); }
    void setLevel(int gain) { level.store(gain); }
    void collect() {
        if (auto* old = previous.exchange(nullptr)) tails.emplace_back(old);
        tails.erase(std::remove_if(tails.begin(),tails.end(),
            [](const auto& b){return b->ringing.load()==0;}),tails.end());
    }
    void replace(Score&& score) {
        collect();
        delete next.exchange(new Bank(std::move(score)));
    }
    Position position() const {
        for (;;) {
            unsigned before=sequence.load();
            if (before&1u) continue;
            Position p{fields[0],fields[1],fields[2],fields[3],fields[4],fields[5],fields[6],fields[7]};
            if (before==sequence.load()) return p;
        }
    }

    // Stereo float interleaved. The frame clock never waits for Java, timers,
    // file access, allocation, UI animations or notification rendering.
    void render(float* out, int frames) {
        const float gain = level.load() * .001f;
        const int ms=stepMs.exchange(0);
        if(ms>0 && delta>0) {
            interval=rate * (ms/1000.);
            changeAt=frame+interval;
        }
        for(int n=0;n<frames;++n) {
            if(!complete && delta>0 && frame>=changeAt) {
                const double distance=target-bpm;
                bpm+=std::copysign(std::min(std::abs(distance),delta),distance);
                complete=std::abs(target-bpm)<1e-7;
                changeAt+=interval;
            }
            float value=0;
            if(!complete) {
                if(frame+.5>=nextBeat) beginBeat();
                while(index>=0 && frame+.5>=nextHit && nextHit<nextBeat) {
                    trigger(active->score.hits[cursor++]);
                    findHit();
                }
                for(size_t i=0;i<count;) {
                    auto& voice=voices[i];
                    const auto& data=*voice.sample;
                    const size_t j=static_cast<size_t>(voice.index);
                    const float a=data[j],b=j+1<data.size()?data[j+1]:0;
                    value+=(a+(b-a)*float(voice.index-j))*voice.amplitude;
                    voice.index+=voice.step;
                    if(voice.index>=data.size()) removeVoice(i);
                    else ++i;
                }
                const float peak=std::abs(value);
                if(active->score.drums && peak>.32f)
                    value=std::copysign(.32f+.08f*std::tanh((peak-.32f)/.08f),value);
                value*=gain;
                const float loud=std::abs(value);
                if(loud>.78f) value=std::copysign(.78f+.2f*std::tanh((loud-.78f)*5.f),value);
                ++frame;
            }
            *out++=value;
            *out++=value;
        }
        publish();
    }
};

} // namespace ultra
