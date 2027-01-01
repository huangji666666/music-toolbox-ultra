/* Compare the real Web Audio engine and the native engine on identical signed PCM.
 * Run from the release root. Optional argument: path of a previous index.html. */
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium} = require('playwright');

const samples = 4096;
const size = 5 + samples * 2;
const rows = [];
let state = 7321;
function noise() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2147483648 - 1;
}

function add(rate, kind, hz, synth, maxCents = 1) {
    const data = Buffer.alloc(size);
    data.writeUInt32LE(rate, 0);
    for (let i = 0; i < samples; i++) {
        const phase = 2 * Math.PI * hz * i / rate;
        const x = Math.round(synth(phase, i));
        assert.ok(x >= -32768 && x <= 32767, 'Fixture clipped');
        data.writeInt16LE(x, 5 + 2 * i);
    }
    rows.push({rate, kind, hz, maxCents, data});
}

for (const rate of [44100,48000]) {
    for (let midi = 21; midi <= 108; midi++) {
        const hz = 440 * 2 ** ((midi - 69) / 12);
        add(rate, 'pure', hz, t => 15300 * Math.sin(t + 0.39));
    }
    for (const hz of [30.868,41.203,82.407,110,146.832,195.998,246.942,329.628,659.255]) {
        add(rate, 'harmonic2', hz, t => 4200 * Math.sin(t) + 16300 * Math.sin(2*t) + 550 * Math.sin(3*t), 2);
        add(rate, 'harmonic3', hz, t => 5500 * Math.sin(t) + 480 * Math.sin(2*t) + 15600 * Math.sin(3*t), 2);
        const shifted = hz * 2 ** (-11.5 / 1200);
        add(rate, 'decay', shifted, (t,i) => Math.exp(-i * 2 / rate) *
            (13000 * Math.sin(t) + 4800 * Math.sin(2*t) + 3000 * Math.cos(3*t)) + 100 * noise(), 2);
    }
    add(rate, 'silence', 0, () => 0);
    add(rate, 'noise', 0, () => 8000 * noise());
    add(rate, 'dc', 0, () => 154);
}

async function web() {
    const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH, headless:true});
    try {
        const page = await browser.newPage();
        await page.goto(pathToFileURL(path.resolve(process.argv[2] || 'index.html')).href);
        return await page.evaluate(async ({raw,size,samples}) => {
            const bytes = Uint8Array.from(atob(raw), c => c.charCodeAt(0));
            const view = new DataView(bytes.buffer);
            const output = [];
            const engine = Object.create(AudioEngine);
            engine.captureProfile = 'standard';
            engine.fftSize = samples;
            engine.freqBuf = new Uint8Array(samples / 2);
            for (let offset = 0; offset < bytes.length; offset += size) {
                const rate = view.getUint32(offset, true);
                const context = new OfflineAudioContext(1, samples, rate);
                const input = context.createBuffer(1, samples, rate);
                const pcm = input.getChannelData(0);
                for (let i=0; i<samples; i++) pcm[i] = view.getInt16(offset+5+2*i, true) / 32768;
                const source = context.createBufferSource();
                source.buffer = input;
                engine.analyser = context.createAnalyser();
                engine.analyser.fftSize = samples;
                engine.analyser.smoothingTimeConstant = engine.captureProfiles.standard.smoothing;
                source.connect(engine.analyser).connect(context.destination);
                source.start();
                await context.startRendering();
                const sampled = new Float32Array(samples);
                engine.analyser.getFloatTimeDomainData(sampled);
                if (!sampled.every((v,i) => v === pcm[i])) throw Error('PCM differs between inputs');
                for (const hybrid of [false,true]) {
                    output.push(engine.periodicPitch(sampled, rate, 26, 4500, hybrid));
                }
            }
            return output;
        }, {raw:Buffer.concat(rows.map(r => r.data)).toString('base64'),size,samples});
    } finally {
        await browser.close();
    }
}

async function main() {
    const input = rows.flatMap(({data}) => {
        const hybrid = Buffer.from(data);
        hybrid[4] = 1;
        return [data,hybrid];
    });
    const result = spawnSync('cargo',['run','--frozen','--release','--quiet','--manifest-path',
        'music-core/Cargo.toml','--example','compare'],{input:Buffer.concat(input),encoding:'utf8'});
    if (result.error) throw result.error;
    assert.equal(result.status,0,result.stderr);
    const native = result.stdout.trim().split(/\r?\n/).map(line => line.split(' ').map(Number));
    const baseline = await web();
    assert.equal(native.length, rows.length * 2);
    assert.equal(native.length, baseline.length);
    const summary = {cases:native.length, maxPureDifferenceCents:0, maxErrorCents:0, maxWebErrorCents:0,
        referenceOutOfTolerance:0, silenceOrNoise:0};
    const problems = [];
    const checkWeb = !process.argv[2] || path.resolve(process.argv[2]) === path.resolve('index.html');
    for (let i=0;i<native.length;i++) {
        const row = rows[Math.floor(i/2)];
        const [freq,confidence,rms,valid] = native[i];
        const reference = baseline[i];
        const detail = {rate:row.rate,kind:row.kind,hz:row.hz,hybrid:Boolean(i%2),freq,reference};
        // Synthetic fundamental is the ground truth. A baseline octave error
        // must not be reproduced merely to make the estimators agree.
        const oldError = row.hz > 0 && reference.valid ?
            Math.abs(1200 * Math.log2(reference.freq / row.hz)) : Infinity;
        if (Number.isFinite(oldError)) summary.maxWebErrorCents = Math.max(summary.maxWebErrorCents,oldError);
        if (![reference.freq,reference.rms,reference.confidence].every(Number.isFinite) ||
                (row.hz > 0 && oldError > row.maxCents) || (!row.hz && reference.valid)) {
            summary.referenceOutOfTolerance++;
            if (checkWeb) problems.push({...detail,engine:'web'});
        }
        if (![freq,confidence,rms,valid].every(Number.isFinite) ||
                Math.abs(rms - reference.rms) > 1e-6 || (valid === 1) !== (row.hz > 0)) {
            problems.push(detail);
            continue;
        }
        if (valid) {
            const difference = Math.abs(1200 * Math.log2(freq / reference.freq));
            const error = Math.abs(1200 * Math.log2(freq / row.hz));
            summary.maxErrorCents = Math.max(summary.maxErrorCents,error);
            if (row.kind === 'pure') {
                summary.maxPureDifferenceCents = Math.max(summary.maxPureDifferenceCents,difference);
            }
            if ((row.kind === 'pure' && difference > 0.01) ||
                    error > row.maxCents || error > oldError + 0.01) problems.push(detail);
        } else {
            summary.silenceOrNoise++;
            if (freq !== 0 || confidence !== 0) problems.push(detail);
        }
    }
    console.log(JSON.stringify({...summary,failed:problems.length},null,2));
    if (problems.length) console.table(problems.map(p=>({...p,reference:p.reference.freq})));
    assert.equal(problems.length,0);
    if (checkWeb) assert.equal(summary.referenceOutOfTolerance,0);
}
main().catch(error=>{console.error(error);process.exitCode=1;});
