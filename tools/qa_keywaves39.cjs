// node tools/qa_keywaves39.cjs [chromium|webkit] [standalone HTML or local site URL]
const assert = require('node:assert/strict');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {PNG} = require('pngjs');
const {version} = require('../version.json');
const engine = process.argv[2] || 'chromium';
const entry = process.argv[3] || path.join(__dirname, '..', `Music-Toolbox-Ultra-v${version}-Standalone.html`);

async function checkKeys(keys, name, expected) {
  await keys.evaluate(el => el.scrollIntoView({block: 'center', behavior: 'instant'}));
  const up = await keys.evaluate(el => el.closest('#tuner-instruments').dataset.first === 'piano');
  const geometry = await keys.evaluate(el => {
    const box = el.getBoundingClientRect();
    return Array.from(el.querySelectorAll('button'), key => {
      const r = key.getBoundingClientRect();
      const x = r.left + r.width / 2;
      return {
        midi: Number(key.dataset.rangeMidi), active: key.classList.contains('wave-key'), black: key.classList.contains('black'),
        hit: document.elementFromPoint(x, r.top + r.height / 2) === key,
        x: (x - box.left) / box.width, y: (r.top - box.top) / box.height, h: r.height / box.height
      };
    });
  });
  assert.equal(geometry.length, 88);
  assert.deepEqual(geometry.filter(k => k.active).map(k => k.midi), expected);
  const frames = [];
  for (const t of [0, 500, 1000, 1500]) {
    await keys.evaluate((el, t) => {
      for (const a of el.getAnimations({subtree: true})) {
        if (a.animationName === 'key-ink') {
          a.pause();
          a.currentTime = t;
        }
      }
    }, t);
    const file = process.env.SHOTS && path.join(process.env.SHOTS, `wave-${engine}-${name}-${t}.png`);
    frames.push(PNG.sync.read(await keys.screenshot({path: file})));
  }
  // A white key must animate above and below its neighbours' ends. An idle
  // black key must keep its colour even when one or both neighbours animate.
  const {width, height} = frames[0];
  for (const key of geometry) {
    assert(key.hit, `${name} MIDI ${key.midi} hit target`);
    for (const fraction of [.24, .76]) {
      const x = Math.floor(width * key.x), y = Math.floor(height * (key.y + fraction * key.h));
      const i = (y * width + x) * 4;
      const brightness = frames.map(f => f.data[i] + f.data[i + 1] + f.data[i + 2]);
      const label = `${name} MIDI ${key.midi}, height ${fraction}, frames ${brightness}`;
      if (key.active) {
        const peak = up === (fraction < .5) ? 1 : 3;
        const change = brightness[peak] - brightness[4 - peak];
        assert(key.black ? change > 45 : change < -45, label);
      } else {
        assert(Math.max(...brightness) - Math.min(...brightness) < 6, label);
      }
    }
  }
  console.log(`${name}: ${expected.length} active, ${88 - expected.length} still, 88 hit targets`);
}

(async () => {
  const browser = await require('playwright')[engine].launch({executablePath: process.env[engine.toUpperCase() + '_PATH']});
  try {
    const page = await browser.newPage({viewport: {width: 390, height: 844}, deviceScaleFactor: 3, isMobile: true, hasTouch: true});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      localStorage.setItem('music_toolbox_danmaku_hidden_v21', '1');
      if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = () => new Promise(() => {});
    });
    await page.goto(/^https?:/.test(entry) ? entry : pathToFileURL(path.resolve(entry)).href);
    await page.locator('#start-mask').waitFor({state: 'hidden'});
    await page.waitForFunction(() => document.documentElement.dataset.coreReady === 'true' && App._readyV34 && !App._suppressSaveV34);
    await page.evaluate(() => Tuner.stopLoop());
    const keys = page.locator('.tuner-range-keys');
    await keys.locator('.wave-key').nth(5).waitFor();
    await checkKeys(keys, 'standard', [40, 45, 50, 55, 59, 64]);
    await page.evaluate(() => { GlobalCapo.setMode('full', 'tuner'); GlobalCapo.setFret(2); });
    await keys.locator('.black.wave-key').nth(2).waitFor();
    await checkKeys(keys, 'capo2', [42, 47, 52, 57, 61, 66]);
    await page.locator('#tuner-swap').click();
    await page.evaluate(() => {
      App.setTheme('dark');
      document.getElementById('glass-enabled').click();
      GlobalCapo.setMode('none', 'tuner');
      Tuner.customTuning = ['F2', 'F#2', 'G2', 'G#2', 'A2', 'A#2'];
      Tuner.setPreset('__custom__');
    });
    await keys.locator('.wave-key[data-range-midi="41"]').waitFor();
    await checkKeys(keys, 'adjacent', [41, 42, 43, 44, 45, 46]);
    await page.locator('#strings-container .s-btn').nth(1).click();
    await page.waitForFunction(() => document.querySelectorAll('.wave-key').length === 1);
    await checkKeys(keys, 'locked', [42]);
    await page.locator('#strings-container .s-btn').nth(1).click();
    await keys.locator('.wave-key').nth(5).waitFor();
    await page.evaluate(() => Tuner.acceptPitch({freq: midiToFreq(42.05, 440), confidence: 1}, performance.now()));
    await keys.locator('.linked-key[data-range-midi="42"]').waitFor({timeout: 3000});
    await page.evaluate(() => AppShell.setMotion('reduced'));
    assert(await keys.locator('.wave-key').evaluateAll(keys => keys.every(k => {
      const s = getComputedStyle(k);
      return s.animationName === 'none' && s.backgroundImage !== 'none';
    })));
    if (engine === 'chromium') {
      await keys.locator('[data-range-midi="44"]').click();
      await keys.locator('.auditioning[data-range-midi="44"]').waitFor({timeout: 4000});
    }
    assert.deepEqual(errors, []);
    console.log(`${engine} OK`);
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
