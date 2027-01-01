// Render the actual click and drum buses. Timestamps alone miss silence inside a sample.
const assert = require('node:assert/strict');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {version} = require('../version.json');
const file = process.argv[2] || path.join(__dirname, '..', `Music-Toolbox-Ultra-v${version}-Standalone.html`);

async function renderKit(rate) {
  const engine = AudioEngine, drums = DrumWorkshop;
  const library = Object.keys(MTU_ACCENT_SAMPLE_META);
  const legacy = Object.keys(EMBEDDED_AUDIO_ASSETS).filter(name => /^(metro_|bd_|drum_|elec_|hat_|perc_)/.test(name));
  const sounds = library.concat(legacy);
  const at = .075, frame = Math.round(rate * at);
  engine.ctx = new OfflineAudioContext(2, rate, rate);
  engine.masterGainNode = engine.ctx.createGain();
  await drums.prepareSounds(sounds.map(sound => ({sound})));

  function attack(buffer, start) {
    const channels = Array.from({length: buffer.numberOfChannels}, (_, i) => buffer.getChannelData(i));
    let peak = 0;
    for (const data of channels) for (const x of data) peak = Math.max(peak, Math.abs(x));
    if (peak < .0001) throw Error('silent render');
    const first = Math.min(...channels.map(data => {
      const i = data.findIndex(x => Math.abs(x) >= peak * .05);
      return i < 0 ? Infinity : i;
    }));
    return (first - start) * 1000 / rate;
  }
  async function render(play, length) {
    const ctx = engine.ctx = new OfflineAudioContext(2, frame + length + Math.ceil(.02 * rate), rate);
    engine.masterGainNode = ctx.createGain();
    engine.masterGainNode.connect(ctx.destination);
    play();
    return ctx.startRendering();
  }
  const timings = {};
  for (const name of sounds) {
    const sample = engine.sampleBuffers.get(name);
    if (!sample || sample.sampleRate !== rate) throw Error(`Missing ${name} at ${rate}`);
    const click = await render(() => engine.playClick(at, false, name, .65), sample.length);
    const drum = await render(() => drums.trigger({sound: name, volume: .6}, at), sample.length);
    timings[name] = {raw: attack(sample, 0), click: attack(click, frame), drum: attack(drum, frame)};
  }
  const mixtures = [];
  for (const [kick, other] of [['drum_dry_kick','drum_t06_hat'], ['accent_cc0_03','accent_cc0_49'],
    ['accent_cc0_03','accent_cc0_21'], ['drum_classic_kick','drum_t04_hat'], ['drum_classic_kick','drum_t05_hat'],
    ['drum_cedar_kick','drum_cedar_hat'], ['drum_brush_kick','drum_brush_hat'], ['drum_pulse_kick','drum_pulse_hat']]) {
    const state = drums.defaultState();
    state.signature = '4/4';
    state.tracks.forEach((track, i) => {
      track.notes = i < 2 ? [{t: 0, d: .25, n: 1, v: 96, manual: true}] : [];
      if (i < 2) track.sound = i ? other : kick;
    });
    Metro.ts = 4;
    Metro.workPlayback = drums.preparePlayback(state);
    const mix = await render(() => Metro._scheduleBeat(0, at, .5), rate);
    const hits = Metro._visualEvents.at(-1).hits;
    if (hits.length !== 2 || hits.some(hit => hit.at !== at)) throw Error('first beat mismatch');
    mixtures.push({kick, other, before: timings[other].raw - timings[kick].raw,
      after: timings[other].drum - timings[kick].drum, mix: attack(mix, frame)});
  }
  return {rate, delay: drums.output.delay * 1000, count: sounds.length, timings, mixtures};
}

async function renderWithoutCalibration() {
  const ctx = AudioEngine.ctx = new OfflineAudioContext(2, 24000, 48000);
  AudioEngine.masterGainNode = ctx.createGain();
  AudioEngine.masterGainNode.connect(ctx.destination);
  const tracks = [{sound: 'accent_cc0_03'}];
  const original = window.OfflineAudioContext;
  try {
    window.OfflineAudioContext = class extends original {
      startRendering() { return Promise.reject(new Error('Offline calibration unavailable')); }
    };
    await DrumWorkshop.prepareSounds(tracks);
    await DrumWorkshop.prepareSounds(tracks);
  } finally {
    window.OfflineAudioContext = original;
  }
  DrumWorkshop.trigger({...tracks[0], volume: .6}, .075);
  const data = (await ctx.startRendering()).getChannelData(0);
  return {output: DrumWorkshop.output, first: data.findIndex(x => Math.abs(x) > .001)};
}

(async () => {
  const browser = await require('playwright').chromium.launch({executablePath: process.env.CHROMIUM_PATH});
  try {
    for (const rate of [44100, 48000]) {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.goto(pathToFileURL(path.resolve(file)).href);
      const result = await page.evaluate(renderKit, rate);
      const rows = Object.entries(result.timings);
      const worst = key => rows.reduce((a,b) => a[1][key] >= b[1][key] ? a : b);
      console.log(rate, result.count, 'filter delay in ms', result.delay, 'raw/click/drum maxima', ...['raw','click','drum'].map(worst));
      console.table(result.mixtures);
      assert.deepEqual(errors, []);
      assert.equal(result.count, 191); // 144 WAV hits + 47 legacy percussion samples
      const outliers = rows.filter(([,r]) => r.click < -.03 || r.click > 1 || r.drum < -.03 || r.drum > 1);
      assert.deepEqual(outliers, [], 'onsets outside 1 ms of beat');
      assert(result.mixtures.every(m => Math.abs(m.after) <= 1 && m.mix <= 1 && m.mix >= -.03));
      await page.close();
    }
    const page = await browser.newPage();
    await page.goto(pathToFileURL(path.resolve(file)).href);
    const fallback = await page.evaluate(renderWithoutCalibration);
    assert.deepEqual(fallback.output, {oversample: 'none', delay: 0});
    assert(fallback.first >= 3600 && fallback.first <= 3648, 'first hit missing after calibration failure');
    console.log('PASS calibration fallback', fallback);
  } finally {await browser.close();}
})().catch(e => {console.error(e); process.exitCode = 1;});
