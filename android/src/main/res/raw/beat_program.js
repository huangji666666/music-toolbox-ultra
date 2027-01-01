// This script runs only in the packaged Android document. The shared transport
// still owns the score, the audio assets, the controls and the visualizer.
window.addEventListener('message', function bind(event) {
    if (event.data !== 'ultra:beat' || event.source || event.ports?.length !== 1) return;
    window.removeEventListener('message', bind);
    const port = event.ports[0], M = Metro, A = AudioEngine, W = DrumWorkshop;
    const original = {
        scheduler: M._scheduler, runRamp: M._runRamp, end: M._endPlayback,
        stop: M.stop, toggle: M.toggle, toggleRamp: M.toggleRamp, start: M.start,
        tick: W.tick, stopDrum: W.stop, playDrum: W.play
    };
    let session = null, nextId = 0;
    // A tap can precede onPageFinished on a slow first install. Let a web
    // scheduler that already emitted its first click finish its own session.
    let webTransport = W.playing ? 'drum' : M.playing ? 'metro' : M.ramp.running ? M.ramp.mode : '';
    const enabled = () => localStorage.getItem('mtu_native_beat_v42') !== '0';
    const background = () => localStorage.getItem('mtu_bg_beat_v42') !== '0';
    const compatible = () => A.engine === 'sample' && !A.reverbGainNode?.gain.value;
    const notify = () => window.dispatchEvent(new Event('ultra-beat-state'));
    const gain = drum => !drum && M.visualPanel?.querySelector('[data-sound]')?.checked === false
        ? 0 : Math.round(A.masterGain * 1000);
    window.UltraBeat = Object.freeze({
        get active() { return !!session; },
        get background() { return !!session?.background; },
        get paused() { return !!session?.paused; },
        get kind() { return session?.kind || webTransport; },
        get position() { return session?.position; }
    });

    // Capture the actual voice choices (including layers and mode-dependent
    // levels) synchronously. No AudioNodes or playback timers are created.
    function standardBeat(beat, levels, notes) {
        const click = A.playClick, presence = A._playAccentPresence;
        const strength = M._accentPattern()[beat];
        try {
            A.playClick = (at, accent, sound, level) => notes.push({at, accent, sound, level});
            A._playAccentPresence = (at, level) => notes.push({at, level, synth: '_playAccentPresence'});
            M._playMainBeat(beat, beat, strength >= .95, strength >= .72 && strength < .95, levels[beat]);
        } finally {
            A.playClick = click;
            A._playAccentPresence = presence;
        }
        const count = M.sub === 1 && M.swingEnabled ? 2 : M.sub;
        for (let i = 1; i < count; ++i) {
            const swing = M.swingEnabled && count % 2 === 0 && i % 2 === 1;
            notes.push({at: beat + M._swingPosition(i, 1 / count, count),
                sound: M.subSound(swing), level: M._subdivisionLevel(swing)});
        }
    }

    // Times are fractions of a *pulse*, not quarter notes. E.g. 2/2 at 120
    // BPM schedules two main attacks per second, exactly like the web clock.
    function score(drum) {
        const work = M.workPlayback, notes = [], visuals = [];
        if (drum || work) {
            const unit = drum ? M.signatures[W.state.signature] : work;
            const beats = drum ? W.state.bars * unit.pulses : work.beats.length;
            for (const e of drum ? W.queue : work.events) {
                notes.push({at: e.t / unit.quartersPerBeat, sound: e.sound, level: e.volume});
            }
            if (work && !drum) {
                work.beats.forEach((row, k) => {
                    const bar = Math.floor(k / M.ts), beat = k % M.ts, levels = work.levels[bar];
                    const hits = row.map(e => ({at: e.t / unit.quartersPerBeat - k, row: e.row, level: e.volume}));
                    visuals.push({beat, level: levels[beat], levels, hits});
                });
            }
            return {drums: true, notes, visuals, beats};
        }
        const levels = M._pulseLevels();
        for (let beat = 0; beat < M.ts; ++beat) {
            const visual = {beat, level: levels[beat], levels};
            if (M.customMode || M.accentProfile === 'custom') {
                visual.hits = M._gridHits(beat, 0, 1);
                for (const hit of visual.hits) notes.push({...hit, at: beat + hit.at});
            } else standardBeat(beat, levels, notes);
            visuals.push(visual);
        }
        return {drums: false, notes, visuals, beats: M.ts};
    }

    function pcm(data) {
        const packed = new Int16Array(data.length);
        for (let i = 0; i < data.length; ++i)
            packed[i] = Math.max(-32768, Math.min(32767, Math.round(data[i] * 32768)));
        const bytes = new Uint8Array(packed.buffer);
        let binary = '';
        for (let i = 0; i < bytes.length; i += 16384)
            binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
        return btoa(binary);
    }

    // Render each distinct timbre only once with the existing trim, fade,
    // playback rate and optional synthesized body. The device clock resamples
    // these short PCM clips if the route has a different native sample rate.
    async function renderClip(voice, rate) {
        const {buffer, synth, speed, fade, level} = voice;
        const seconds = synth ? .16 : (buffer.duration - (A.beatOffsets.get(buffer) || 0)) / speed;
        const ctx = new OfflineAudioContext(1, Math.max(1, Math.ceil(seconds * rate)), rate);
        if (synth) {
            A[synth].call({ctx, masterGainNode: ctx.destination, startTimedSource: A.startTimedSource}, 0, level);
        } else {
            const source = ctx.createBufferSource(), bus = ctx.createGain();
            source.buffer = buffer;
            source.playbackRate.value = speed;
            source.connect(bus).connect(ctx.destination);
            A.scheduleSample(source, bus, 0, 1, null, {fade, exponential: fade === .025});
        }
        return pcm((await ctx.startRendering()).getChannelData(0));
    }

    function bank(plan) {
        const indices = new Map(), voices = [], events = [];
        function add(at, key, voice, volume) {
            if (!indices.has(key)) {
                indices.set(key, voices.length);
                voices.push(voice);
            }
            events.push(at, indices.get(key), volume);
        }
        for (const note of plan.notes) {
            const {at, sound, level, accent, synth} = note;
            if (synth) {
                add(at, synth + level, note, 1);
                continue;
            }
            const meta = window.MTU_ACCENT_SAMPLE_META[sound];
            const name = A._clickAsset(sound);
            const buffer = A.sampleBuffers.get(name);
            if (!buffer) throw Error('缺少节拍音色：' + name);
            const speed = plan.drums || meta || !accent ? 1 : 1.025;
            const fade = plan.drums ? 0 : meta ? .005 : .025;
            let volume;
            if (plan.drums) volume = level * (meta?.balance ?? 1) * .45;
            else if (meta) volume = Math.min(1, level) * (meta.balance ?? 1);
            else {
                const boost = ['808kick', 'bd_808', 'drum_heavy_kick'].includes(sound);
                volume = Math.min(1.15, level * (accent ? 1 : .82) * (boost ? 1.28 : 1));
                if (boost || /^metro_(19|2[0-3])$/.test(sound)) {
                    const body = Math.min(.3, level * .27);
                    add(at, 'body' + body, {synth: '_playKickBody', level: body}, 1);
                }
            }
            add(at, name + ':' + speed, {buffer, speed, fade}, volume);
        }
        return {voices, events};
    }

    function configuration(s) {
        if (s.drum || M.workPlayback) return '';
        return JSON.stringify([M.signature, M._grouping(), M.sub, M.swingEnabled, M.swing,
            M.accentMode, M.accentProfile, M.beatVoiceMode, M.kitId, M.slots, M.trackSounds,
            M.customMode && [M.gridResolution, M.custom.pattern],
            M.accentProfile === 'custom' && [M.customAccent, M.customAccentDetails]]);
    }

    function settings(s) {
        return {bpm: s.ramp ? M.ramp.current : s.drum ? W.state.bpm : M.bpm,
            gain: gain(s.drum), interval: s.ramp ? M.ramp.interval : 0};
    }

    function send(s, verb, argument = '') {
        port.postMessage(verb + ' ' + s.id + (argument ? ' ' + argument : ''));
    }

    function detach(s, stop) {
        if (session !== s) return;
        session = null;
        clearInterval(s.watcher);
        clearTimeout(s.startTimer);
        if (stop && s.sent) send(s, 'stop');
        queueMicrotask(notify);
    }

    function web(s) {
        detach(s, true);
        if (document.hidden || window.UltraAndroid?.paused) return finish(s);
        webTransport = s.kind;
        const now = A.ctx.currentTime;
        if (s.drum) {
            W.origin = now + .075;
            original.tick.call(W);
        } else if (s.ramp) {
            M.ramp.nextBeatTime = now + .06;
            M.ramp.nextChangeAt = M.ramp.nextBeatTime + s.remaining;
            original.runRamp.call(M, s.generation);
        } else {
            M.nextTime = now + .075;
            original.scheduler.call(M);
        }
        toast('当前输出使用兼容节拍器，请保持前台播放');
    }

    function watchStart(s) {
        s.startTimer = setTimeout(() => {
            if (session === s && !s.position && !s.paused && !document.hidden) {
                finish(s);
                toast('音频设备未响应，请重新播放');
            }
        }, 7000);
    }

    async function submit(s) {
        const rev = ++s.revision;
        try {
            const plan = score(s.drum), rate = A.ctx.sampleRate;
            const {voices, events} = bank(plan);
            if (voices.length > 64 || events.length > 3 * 65536) throw Error('节奏超出原生容量');
            const samples = [];
            // Keep decode/render concurrency bounded even on a 32-bit handset.
            for (let i = 0; i < voices.length; i += 4) {
                samples.push(...await Promise.all(voices.slice(i, i + 4).map(v => renderClip(v, rate))));
                if (session !== s || s.revision !== rev) return;
            }
            const current = settings(s);
            const program = {rev, kind: s.kind, drums: plan.drums, beats: plan.beats, rate,
                bpm: current.bpm, gain: current.gain, samples, events};
            if (s.ramp) {
                const lite = s.kind === 'lite';
                Object.assign(program, {start: lite ? M.ramp.baseline : M.ramp.start,
                    target: lite ? 300 : M.ramp.target, step: lite ? 1 : M.ramp.step,
                    interval: current.interval, remaining: Math.min(s.remaining, current.interval)});
            }
            const data = JSON.stringify(program);
            if (data.length > 14 * 1024 * 1024 - 64) throw Error('节奏超出原生容量');
            if (!s.sent) {
                s.settings = current;
                watchStart(s);
            }
            s.visuals.set(rev, plan.visuals);
            send(s, s.sent ? 'score' : s.background ? 'background' : 'play', data);
            s.sent = true;
        } catch (error) {
            if (session !== s || s.revision !== rev) return;
            if (!s.sent) web(s);
            else toast('当前音色未就绪，继续使用上一组音色');
        }
    }

    function refresh() {
        const s = session;
        if (!s || document.hidden || window.UltraAndroid?.paused) return;
        if (!enabled() || (!background() && s.background) || !compatible()) {
            finish(s);
            return;
        }
        // A bound Service is asynchronous on the first launch. Do not mark
        // new settings as applied until the first snapshot confirms binding.
        if (s.sent && !s.position) return;
        if (s.sent) {
            const next = settings(s), previous = s.settings;
            const tempo = !s.ramp && next.bpm !== previous.bpm ? Math.round(next.bpm * 1000) : 0;
            const interval = previous.interval === next.interval ? 0 : Math.round(next.interval);
            if (tempo || interval || next.gain !== previous.gain) {
                send(s, 'settings', [tempo, next.gain, interval].join(','));
                s.settings = next;
            }
        }
        const signature = configuration(s);
        if (signature !== s.signature) {
            s.signature = signature;
            void submit(s);
        }
    }

    function start(kind, generation) {
        if (webTransport || !enabled() || !compatible()) {
            if (!webTransport && enabled() && !compatible())
                toast('合成引擎或混响使用兼容节拍器，请保持前台播放');
            webTransport = kind;
            return false;
        }
        const ramp = kind === 'range' || kind === 'lite';
        const s = session = {id: ++nextId, kind, drum: kind === 'drum', ramp, generation,
            background: background(), paused: false, revision: 0, visuals: new Map(),
            remaining: ramp ? Math.max(.001, M.ramp.nextChangeAt - M.ramp.nextBeatTime) : 0};
        s.signature = configuration(s);
        notify();
        void submit(s);
        // A fallback for asynchronous kit/track edits; no beat is timed here.
        if (session === s) s.watcher = setInterval(refresh, 180);
        return true;
    }

    function finish(s, reason) {
        if (session === s) detach(s, !reason);
        if (s.drum) W.stop();
        else if (s.ramp) {
            const done = reason === 'complete';
            if (done) M.ramp.current = s.kind === 'lite' ? 300 : M.ramp.target;
            if (reason === 'end') M.closeRamp();
            else M.pauseRamp(done);
        } else M.stop();
    }

    function showBeat(s, p) {
        const now = A.ctx.currentTime, time = now - p.age;
        if (s.drum) {
            W.origin = time - p.beat * p.duration;
            return;
        }
        if (s.ramp) {
            const r = M.ramp;
            r.current = p.bpm;
            r.nextBeatTime = time + p.duration;
            r.nextChangeAt = now + p.remaining;
            r.beat = (p.beat + 1) % M.ts;
            M._rampUpdateUI();
        } else {
            M.currentBeat = (p.beat + 1) % M.ts;
            M.nextTime = time + p.duration;
        }
        const visual = s.visuals.get(p.revision)?.[p.beat];
        if (!visual || s.lastSerial === p.serial) return;
        s.lastSerial = p.serial;
        for (const rev of s.visuals.keys()) if (rev < p.revision) s.visuals.delete(rev);
        const event = {...visual, time, duration: p.duration};
        if (visual.hits) event.hits = visual.hits.map(hit => ({...hit, at: time + hit.at * p.duration}));
        if (M.workPlayback) M.workPlayback.bar = Math.floor((p.beat + 1) / M.ts) % M.workPlayback.bars;
        M._visualEvents.push(event);
        if (M._visualEvents.length > 16) M._visualEvents.shift();
        const light = () => {
            if (session !== s || s.paused || s.lastSerial !== p.serial) return;
            document.querySelectorAll('.v-dot').forEach((dot, i) => {
                dot.classList.remove('beat-1', 'beat-mid', 'beat-weak');
                if (i === event.beat)
                    dot.classList.add(event.level >= .85 ? 'beat-1' : event.level >= .65 ? 'beat-mid' : 'beat-weak');
            });
        };
        if (p.age < 0) setTimeout(light, -p.age * 1000);
        else light();
    }

    function markPaused(s, paused) {
        if (s.paused === paused) return;
        s.paused = paused;
        s.lastSerial = null;
        if (s.drum) {
            W.playing = !paused;
            cancelAnimationFrame(W.frame);
            W.transport();
            if (paused) {
                const button = document.getElementById('drum-play');
                if (button) {
                    button.textContent = '▶ 继续';
                    button.setAttribute('aria-label', '继续当前编排');
                }
            } else W.animate();
            return;
        }
        M._visualEvents.length = 0;
        document.querySelectorAll('.v-dot').forEach(dot => dot.classList.remove('beat-1', 'beat-mid', 'beat-weak'));
        if (s.ramp) {
            M.ramp.running = !paused;
            if (paused) {
                M.ramp.remaining = Math.max(.001, M.ramp.nextChangeAt - A.ctx.currentTime);
                s.range = [M.ramp.mode, M.ramp.start, M.ramp.target, M.ramp.step].join(':');
            } else delete M.ramp.remaining;
            M._rampUpdateUI(paused ? '已暂停 · 点击继续' : '');
        } else {
            M.playing = !paused;
            document.getElementById('play-btn').innerHTML = paused ? M._playIcon : M._pauseIcon;
        }
    }

    port.onmessage = event => {
        const s = session;
        if (!s) return;
        const [op, id, value] = event.data.split(' ');
        if (s.id !== Number(id) && op !== 'disconnected') return;
        switch (op) {
        case 'authorizing': clearTimeout(s.startTimer); break;
        case 'authorized': watchStart(s); break;
        case 'state': {
            clearTimeout(s.startTimer);
            const [beat, age, duration, tempo, remaining, revision, serial, rate, underruns] = value.split(',').map(Number);
            const initial = !s.position;
            s.position = Object.freeze({beat, age, duration, bpm: tempo / 1000,
                remaining: remaining / 1000, revision, serial, rate, underruns});
            if (!document.hidden && !window.UltraAndroid?.paused) {
                markPaused(s, false);
                showBeat(s, s.position);
                if (initial) refresh();
            }
            break;
        }
        case 'pause': {
            markPaused(s, true);
            if (s.ramp && value) {
                const [tempo, remaining] = value.split(',').map(Number);
                M.ramp.current = tempo / 1000;
                M.ramp.remaining = Math.max(.001, remaining / 1000);
                M._rampUpdateUI('已暂停 · 点击继续');
            }
            break;
        }
        case 'resume': markPaused(s, false); break;
        case 'foreground':
            s.background = false;
            toast('系统未允许后台播放，切到后台时将停止');
            break;
        case 'unsupported': web(s); break;
        default:
            finish(s, op);
            if (op === 'denied') toast('其他应用正在使用音频，请稍后重试');
            if (op === 'error' || op === 'disconnected') toast('音频输出已中断，请重新播放');
        }
    };

    M._scheduler = function() {
        if (this.playing && !start('metro')) original.scheduler.call(this);
    };
    M._runRamp = function(generation) {
        if (this.ramp.running && generation === this.ramp.generation && !start(this.ramp.mode, generation))
            original.runRamp.call(this, generation);
    };
    W.tick = function() {
        if (!this.playing) return;
        if (!start('drum')) original.tick.call(this);
        else if (session?.drum) this.origin = Infinity;
    };

    // Android still suspends Web Audio and releases the microphone on pause.
    // Only a session started with background playback enabled may continue.
    const keepPlaying = () => session?.background && (document.hidden || window.UltraAndroid?.paused);
    M.stop = function() {
        if (!keepPlaying()) return original.stop.call(this);
    };
    M._endPlayback = function() {
        if (session && !session.drum) detach(session, true);
        if (webTransport !== 'drum') webTransport = '';
        return original.end.call(this);
    };
    W.stop = function() {
        if (session?.drum) {
            if (keepPlaying()) return;
            detach(session, true);
        }
        if (webTransport === 'drum') webTransport = '';
        return original.stopDrum.call(this);
    };

    function resume(s) {
        send(s, 'resume');
        document.getElementById('metro-ramp-modal')?.remove();
    }
    W.play = function() {
        if (session?.paused && session.drum) return resume(session);
        return original.playDrum.call(this);
    };
    M.toggleRamp = function() {
        const s = session;
        if (s?.ramp && s.paused) {
            this._rampReadFields();
            const range = [this.ramp.mode, this.ramp.start, this.ramp.target, this.ramp.step].join(':');
            if (range === s.range) return resume(s);
            detach(s, true);
        }
        return original.toggleRamp.call(this);
    };
    M.toggle = function() {
        if (session?.paused && session.kind === 'metro') return resume(session);
        return original.toggle.call(this);
    };
    M.start = function() {
        if (session?.paused && session.kind === 'metro') return resume(session);
        return original.start.call(this);
    };

    // AAudio consumes changes on beat boundaries. Send direct edits promptly;
    // async completions are picked up by the active session's sparse watcher.
    for (const [owner, key] of [[M, 'setBpm'], [W, 'adjustBpm'], [A, 'setMasterGain'],
        [M, 'adjustLiteInterval'], [M, 'saveCustom']]) {
        const base = owner[key];
        owner[key] = function(...args) {
            const result = base.apply(this, args);
            if (session) queueMicrotask(refresh);
            return result;
        };
    }
    window.addEventListener('mtu-beat-preference', refresh);
    document.addEventListener('change', () => { if (session) queueMicrotask(refresh); });
    document.addEventListener('visibilitychange', () => {
        const s = session;
        if (!s) return;
        if (document.hidden) {
            if (!s.background) finish(s);
        } else {
            s.lastSerial = null;
            refresh();
            if (session === s) send(s, 'sync');
        }
    });
});
