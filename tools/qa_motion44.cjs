// Run with a browser engine and an optional release entry point.
const assert = require('node:assert/strict');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const pw = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const engine = process.argv[2] || 'chromium';
const entry = pathToFileURL(path.resolve(process.argv[3] || 'index.html')).href;

async function testMotion(page) {
  // Inject the target after pitch analysis. A noisy attack must not be able to
  // bypass the movement bounds, even if the detector accepts every reading.
  const rows = await page.evaluate(() => {
    const needle = document.querySelector('#gauge-needle');
    const result = [];
    for (const hz of [60, 90, 120, 144]) {
      const dt = 1 / hz;
      const stats = {hz, maxSpeed:0, maxAccel:0, maxFrame:0, drawError:0};
      const reset = () => {
        Tuner.stopLoop();
        Tuner.displayFreq = 110;
      };
      const frame = (target, elapsed = dt) => {
        const speed = Tuner.needleSpeed, angle = Tuner.needleAngle;
        Tuner.updateNeedle(target / 1.8, elapsed);
        const drawn = parseFloat(needle.style.transform.slice(7));
        stats.drawError = Math.max(stats.drawError, Math.abs(drawn - Tuner.needleAngle));
        stats.maxSpeed = Math.max(stats.maxSpeed, Math.abs(Tuner.needleSpeed));
        stats.maxAccel = Math.max(stats.maxAccel, Math.abs(speed - Tuner.needleSpeed) / elapsed);
        if (elapsed === dt) stats.maxFrame = Math.max(stats.maxFrame, Math.abs(angle - Tuner.needleAngle));
        return Tuner.needleAngle;
      };
      const hold = (target, ms) => Array.from({length:Math.round(ms * hz / 1000)}, () => frame(target));

      reset();
      const step = hold(45, 500);
      stats.at100ms = step[Math.round(hz / 10) - 1];
      stats.at300ms = step[Math.round(hz * .3) - 1];
      stats.stepSteady = step.at(-1) === 45 && step.every((a, i) => a >= (step[i - 1] || 0) && a <= 45);
      stats.smallCorrection = hold(48, 100).at(-1);

      reset();
      const attack = hold(-49, 64);
      const turn = hold(-5, 96);
      stats.braking = turn[0] < attack.at(-1) && turn.at(-1) > Math.min(...turn);
      stats.peakExcursion = -Math.min(...attack, ...turn);
      stats.at160ms = turn.at(-1);
      stats.settled = hold(-5, 300).at(-1);

      // Drop frames at cruising speed, not just on the initial acceleration.
      reset();
      hold(90, 110);
      stats.irregularFrame = 0;
      const angle = () => parseFloat(needle.style.transform.slice(7));
      for (const ms of [8, 25, 12, 33, 16, 120, 9, 25]) {
        const before = angle();
        frame(90, ms / 1000);
        stats.irregularFrame = Math.max(stats.irregularFrame, Math.abs(angle() - before));
      }

      reset();
      hold(90, 600);
      stats.stallJump = 90 - frame(-90, .8);
      stats.rangeEnd = hold(-90, 1000).at(-1);
      Tuner.clearReading();
      hold(-90, 700);
      stats.idle = [Tuner.needleAngle, Tuner.needleSpeed, needle.classList.contains('idle')];
      result.push(stats);
    }
    Tuner.stopLoop();
    return result;
  });
  console.log(engine, JSON.stringify(rows));
  for (const r of rows) {
    assert(r.drawError <= .0051 && r.maxSpeed <= 235.001 && r.maxAccel <= 10000.01);
    assert(r.maxFrame <= 240 / r.hz);
    assert(r.stepSteady && r.at100ms > 19 && r.at100ms < 21 && r.at300ms > 44.5);
    assert(r.smallCorrection > 47.5 && r.smallCorrection <= 48);
    assert(r.braking && r.peakExcursion < 17 && Math.abs(r.at160ms + 5) < 4);
    assert.equal(r.settled, -5);
    assert(r.irregularFrame > 3 && r.irregularFrame < 5);
    assert(r.stallJump > 0 && r.stallJump < 5 && r.rangeEnd === -90);
    assert.deepEqual(r.idle, [0,0,true]);
  }
}

async function testTargets(page) {
  const targets = await page.evaluate(() => {
    Tuner.stopLoop();
    Tuner.setPreset('Standard');
    Tuner.displayFreq = 110;
    const read = (a4, lock) => {
      Tuner.a4 = a4;
      Tuner.lockedString = lock;
      TunerAssist.renderReading();
      for (let i = 0; i < 120; i++) Tuner.updateNeedle(Tuner.displayCents, 1/120);
      return [Tuner.displayCents, Tuner.needleAngle, Tuner.displayFreq];
    };
    return [read(440, -1), read(442, -1), read(440, 0), read(440, 1)];
  });
  const cents = 1200 * Math.log2(440/442);
  for (const [i, expected] of [0, cents, 500, 0].entries()) {
    const [current, angle, hz] = targets[i];
    assert.equal(hz, 110);
    assert(Math.abs(current - expected) < .001);
    assert(Math.abs(angle - Math.min(expected * 1.8, 90)) < .01);
  }
}

(async () => {
  const browser = await pw[engine].launch({headless:true, executablePath:process.env[engine.toUpperCase() + '_PATH']});
  try {
    const page = await browser.newPage({viewport:{width:390, height:820}, isMobile:true, hasTouch:true});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(entry);
    await page.waitForFunction(() => document.documentElement.dataset.coreReady === 'true' && App._readyV34 && !App._suppressSaveV34);
    await page.locator('#start-mask').waitFor({state:'hidden'});
    await testMotion(page);
    await testTargets(page);
    assert.deepEqual(errors, []);
    console.log('PASS needle motion, idle return, A4 and string lock');
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
