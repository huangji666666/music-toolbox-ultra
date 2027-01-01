/* Android-only input driver. The page still owns note names, lock/capo,
 * reference A4, the dial, rendering, save/restore and the permission UI. */
window.addEventListener('message', function bind(event) {
    'use strict';
    if (event.data !== 'ultra:pitch' || event.source || event.ports?.length !== 1) return;
    window.removeEventListener('message', bind);
    const port = event.ports[0];
    const audio = AudioEngine;
    const openWeb = audio._openMicrophone.bind(audio);
    const releaseWeb = audio.releaseMicrophone.bind(audio);
    const send = data => port.postMessage(JSON.stringify(data));
    let permitted = false, serial = 0, session = null, forceWeb = false, unavailable = false;
    const visible = () => !document.hidden && !window.UltraAndroid?.paused && App.currentPage === 'tuner';
    function enabled() {
        try { return localStorage.getItem('mtu_native_pitch_v42') !== '0'; }
        catch { return true; }
    }
    const active = () => !!session?.rate && !session.stopping;
    window.UltraPitch = Object.freeze({
        get active() { return active(); },
        get sampleRate() { return active() ? session.rate : 0; },
        get input() { return active() ? session.input : undefined; },
        get supported() { return !unavailable; },
        capture,
        stopCapture
    });

    // User-initiated only. This never requests permission or opens a recorder.
    function capture(seconds, onCaptured) {
        if (!active() || !visible() || !enabled() || !permitted)
            return Promise.reject(new Error('请先启用原生调音'));
        if (!Number.isFinite(seconds) || seconds < 1 / session.rate || seconds > 60)
            return Promise.reject(new RangeError('采样长度应为 1 个采样点至 60 秒'));
        const s = session;
        if (s.take) return Promise.reject(new Error('已有采样正在进行'));
        const take = s.take = {token:++serial,offset:0,limit:Math.round(s.rate*seconds),startedMs:performance.now(),onCaptured};
        take.promise = new Promise((resolve,reject) => {
            take.resolve = resolve;
            take.reject = reject;
        });
        take.timer = setTimeout(() => abortTake(s,'采样超时，请重试'),seconds * 1000 + 10000);
        send({op:'capture',id:s.id,token:take.token,seconds});
        return take.promise;
    }

    function stopCapture() {
        const take = session?.take;
        if (!take) return;
        if (!take.stopping && !take.samples) {
            take.stopping = true;
            send({op:'captureStop',id:session.id,token:take.token});
        }
        return take.promise;
    }

    function abortTake(s, message) {
        const take = s.take;
        if (!take) return;
        clearTimeout(take.timer);
        s.take = null;
        take.reject(new Error(message));
        if (!s.stopping && session === s) send({op:'captureCancel',id:s.id,token:take.token});
    }

    // Pull one chunk at a time after recording, bounding the native/WebView queue.
    function receiveTake(s, data) {
        const take = s.take;
        if (!take || data.token !== take.token) return;
        if (!visible() || s.stopping) return abortTake(s,'录制已中断');
        if (data.op === 'captured') {
            const count = data.metadata.sampleCount;
            if (take.samples || data.rate !== s.rate || !Number.isInteger(count) || count < 0 || count > take.limit)
                return abortTake(s,'采样长度不正确');
            take.samples = new Int16Array(count);
            take.metadata = {...data.metadata,startedMs:take.startedMs};
            take.onCaptured?.(count / data.rate);
        } else if (data.op === 'captureChunk' && take.samples && data.offset === take.offset) {
            const bytes = atob(data.pcm);
            if (!bytes.length || bytes.length % 2 || take.offset + bytes.length / 2 > take.samples.length)
                return abortTake(s,'采样数据不完整');
            for (let i=0; i<bytes.length; i+=2)
                take.samples[take.offset++] = bytes.charCodeAt(i) | (bytes.charCodeAt(i+1) << 8);
        } else return abortTake(s,'无法读取原生采样');
        if (take.offset < take.samples.length) {
            // A slow WebView can need several seconds for a full minute of PCM.
            // Bound the wait for the next reply, not the total transfer time.
            clearTimeout(take.timer);
            take.timer = setTimeout(() => abortTake(s,'读取采样超时，请重试'),10000);
            send({op:'capturePull',id:s.id,token:take.token,offset:take.offset});
        } else {
            clearTimeout(take.timer);
            s.take = null;
            take.resolve({samples:take.samples,rate:s.rate,metadata:take.metadata});
        }
    }

    function configure(s, op = 'configure') {
        const profile = audio.captureProfile;
        const capture = audio.captureProfiles[profile];
        const gain = audio.inputGain * capture.inputBoost;
        const floor = Tuner.analysisFloor();
        const hybrid = TunerAssist.active !== 'yin' && !s.probe;
        const interval = Tuner.analysisIntervalMs === 100 ? 32 : Tuner.analysisIntervalMs;
        if (op === 'configure' && s.gain === gain && s.hybrid === hybrid &&
                s.profile === profile && s.interval === interval && s.floor === floor) return;
        s.floor = floor;
        s.interval = interval;
        s.gain = gain;
        s.hybrid = hybrid;
        s.profile = profile;
        send({op,id:s.id,profile,gain,hybrid,interval,floor});
    }

    function startNative() {
        audio.init().catch(() => toast('音频输出暂不可用'));
        const s = session = {id:++serial,rate:0};
        const ready = new Promise(resolve => s.ready = resolve);
        s.closed = new Promise(resolve => s.close = resolve);
        configure(s, 'start');
        return ready;
    }

    function stopNative() {
        if (!session || session.stopping) return;
        session.stopping = true;
        abortTake(session,'录制已中断');
        send({op:'stop',id:session.id});
    }

    async function fallback() {
        const ok = await openWeb();
        if (ok && visible()) {
            audio.captureBackend = '网页回退 · ' + audio.captureBackend;
            TunerAssist.sync();
        }
        return ok;
    }

    audio.releaseMicrophone = function(restorePlayback = true) {
        stopNative();
        releaseWeb(restorePlayback);
    };

    audio._openMicrophone = async function() {
        if (session) {
            if (active() && visible() && enabled()) return true;
            const epoch = audio._micEpoch;
            stopNative();
            await session.closed;
            if (epoch !== audio._micEpoch) return false;
        }
        if (!visible() || !enabled()) return openWeb();
        if (forceWeb) return fallback();
        // No new Android permission path. A first grant comes from the normal
        // WebView user action. Close its track before AudioRecord is started.
        if (!permitted) {
            if (!await openWeb()) return false;
            permitted = true;
        }
        if (!visible() || !enabled()) return !!audio.micStream?.active;
        if (audio.micStream) {
            releaseWeb(false);
            audio._micRequestEpoch = audio._micEpoch;
        }
        const epoch = audio._micEpoch;
        const result = await startNative();
        if (epoch !== audio._micEpoch || !visible()) return false;
        if (result === 'ready') return true;
        if (result !== 'input') return false;
        return fallback();
    };

    // Only the current session may publish data. On device errors the Java
    // worker acknowledges release before WebView can use the input again.
    function finish(s, reason) {
        const wasActive = !!s.rate;
        if (reason === 'input' && !s.stopping) unavailable = true;
        session = null;
        abortTake(s,'麦克风已断开，录制中断');
        s.close();
        s.ready(reason);
        if (wasActive) {
            Tuner.stopLoop();
            audio.captureBackend = '';
            audio.updateDeviceStatus();
            TunerAssist.sync();
        }
        if (s.stopping || !visible()) return;
        if (reason === 'permission') {
            permitted = false;
            audio.micError = 'NotAllowedError';
            window.UltraEntry?.micFailed(audio.micError);
            audio.showMicRetry(true);
        } else if (reason === 'input' && wasActive) {
            forceWeb = true;
            audio.ensureMicrophone().finally(() => { forceWeb = false; });
        }
    }

    function accept(s, frame, now) {
        const assist = TunerAssist;
        const probe = s.probe && !frame.hybrid;
        if (probe) s.probe = false;
        // Native timestamps and the WebView clock have different origins.
        frame.ageMs = (frame.postedMs - frame.readMs) + (now - frame.receivedMs);
        const reading = Tuner.processReading(frame,now,probe);
        if (!reading.valid && assist.mode === 'auto' && assist.active !== 'yin' && assist.signalSince &&
                now - assist.signalSince > 2500 && now - assist.lastProbe > 250 && now - assist.lastSwitch > 20000) {
            assist.lastProbe = now;
            s.probe = true;
        }
        configure(s);
    }

    function render(timestamp) {
        if (!active() || !visible()) return;
        Tuner.animId = requestAnimationFrame(render);
        const dt = Math.max(.001,(timestamp - Tuner.lastFrameTime) / 1000);
        Tuner.lastFrameTime = timestamp;
        Tuner.updateNeedle(Tuner.displayFreq ? Tuner.displayCents : 0,dt);
    }

    function firstFrame(s, rate) {
        unavailable = false;
        s.rate = rate;
        Tuner.resetSensitivity();
        audio.captureBackend = 'Rust 原生 · ' + rate + ' Hz';
        audio.micError = '';
        audio.showMicRetry(false);
        audio.updateDeviceStatus();
        window.UltraEntry?.micGranted();
        TunerAssist.sync();
        cancelAnimationFrame(Tuner.animId);
        Tuner.lastFrameTime = performance.now();
        Tuner.animId = requestAnimationFrame(render);
        s.ready('ready');
    }

    async function syncPreference() {
        if (audio._micPromise) await audio._micPromise;
        if (!visible() || (enabled() && unavailable)) return;
        // A preference or permission status alone cannot start an idle mic.
        if ((session && !enabled()) || (enabled() && permitted && audio.micStream?.active)) {
            await audio.ensureMicrophone();
        }
    }
    window.addEventListener('mtu-pitch-preference',() => {
        unavailable = false;
        syncPreference();
    });
    new MutationObserver(() => {
        if (session && !session.stopping && !visible()) audio.releaseMicrophone();
    }).observe(document.getElementById('page-tuner'), {attributes:true,attributeFilter:['class']});

    port.onmessage = event => {
        const data = JSON.parse(event.data);
        if (data.op === 'permission') {
            permitted = data.granted === true;
            if (!permitted && session) {
                audio.releaseMicrophone();
                window.UltraEntry?.micFailed('NotAllowedError');
                audio.showMicRetry(true);
            } else if (permitted && !unavailable) syncPreference();
            return;
        }
        const s = session;
        if (s?.id !== data.id) return;
        if (data.op === 'closed') return finish(s,data.reason);
        if (data.op === 'input') { s.input = data.input; return; }
        if (data.op.startsWith('capture')) return receiveTake(s,data);
        if (data.op !== 'frame' || s.stopping || !visible()) return;
        data.receivedMs = performance.now();
        if (!s.rate) firstFrame(s,data.rate);
        // Confirm notes on the capture clock; display motion has its own rAF.
        accept(s,data,performance.now());
    };
});
