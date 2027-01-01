// node tools/qa_pegs39.cjs [chromium|webkit] [standalone HTML or index.html]
const assert = require('node:assert/strict');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {version} = require('../version.json');
const engine = process.argv[2] || 'chromium';
const entry = process.argv[3] || path.join(__dirname, '..', `Music-Toolbox-Ultra-v${version}-Standalone.html`);

// Sample the rendered path, undoing the side view's foreshortening. Positive angles
// are clockwise on screen. Repeated pitch updates must not restart a revolution.
async function sample({duration, midi}) {
  const frames = [];
  const start = performance.now();
  let nextPitch = start;
  do {
    await new Promise(requestAnimationFrame);
    const now = performance.now();
    if (midi != null && now >= nextPitch) {
      Tuner.acceptPitch({freq: midiToFreq(midi, 440), confidence: 1}, now);
      nextPitch = now + 100;
    }
    frames.push(Array.from(document.querySelectorAll('[data-head-string]'), peg => {
      const knob = peg.querySelector('.head-peg-knob');
      const pointer = peg.querySelector('.head-peg-pointer');
      const box = knob.getBoundingClientRect();
      const matrix = knob.getScreenCTM();
      const tip = pointer.getPointAtLength(pointer.getTotalLength()).matrixTransform(pointer.getScreenCTM());
      const x = (tip.x - box.left) * 2 / box.width - 1;
      const y = (tip.y - box.top) * 2 / box.height - 1;
      return {
        outline: [box.left, box.top, box.width, box.height, matrix.b, matrix.c],
        radius: Math.hypot(x, y), angle: Math.atan2(y, x)
      };
    }));
  } while (performance.now() - start < duration);
  return frames;
}

(async () => {
  const browser = await require('playwright')[engine].launch({executablePath: process.env[engine.toUpperCase() + '_PATH']});
  try {
    const page = await browser.newPage({viewport: {width: 390, height: 844}, deviceScaleFactor: 2, hasTouch: true, isMobile: true});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      localStorage.setItem('music_toolbox_danmaku_hidden_v21', '1');
      if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => AudioEngine.ctx.createMediaStreamDestination().stream;
    });
    await page.goto(pathToFileURL(path.resolve(entry)).href);
    await page.waitForSelector('#start-mask', {state: 'hidden'});
    await page.waitForFunction(() => document.documentElement.dataset.coreReady === 'true' && App._readyV34 && !App._suppressSaveV34);
    if (await page.evaluate(() => !!(navigator.mediaDevices && (window.AudioContext || window.webkitAudioContext)))) {
      await page.locator('#tuner-mic-retry').click();
      await page.waitForFunction(() => AudioEngine.micStream?.active && Tuner.animId);
    } else {
      assert.equal(engine, 'webkit');
      console.log('WebKit: visual fixture, pitches injected directly into Tuner.acceptPitch');
      await page.evaluate(() => AudioEngine.showMicRetry(false));
    }
    await page.evaluate(() => Tuner.stopLoop());
    const read = (duration = 0, midi) => page.evaluate(sample, {duration, midi});
    const initial = (await read())[0];
    assert.equal(initial.length, 6);
    const fixed = (peg, base) => peg.outline.every((v, i) => Math.abs(v - base.outline[i]) < .01);

    const peg = page.locator('[data-head-string="0"]');
    const [left, top, width, height] = initial[0].outline;
    const x = left + width / 2, y = top + height / 2;
    await page.mouse.move(x, y - 6);
    await page.mouse.down();
    await page.mouse.move(x - 4, y, {steps: 5});
    const dragged = (await read())[0][0];
    await page.mouse.up();
    if (!fixed(dragged, initial[0])) errors.push('Dragging rotated the oval');
    assert.ok(Math.abs(dragged.angle - initial[0].angle) > .5, 'Dragging must turn the pointer');
    await page.mouse.dblclick(x, y);
    await peg.focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await peg.getAttribute('aria-valuenow'), '8');
    await page.keyboard.press('Home');
    await page.waitForTimeout(240);
    assert.ok(Math.abs((await read())[0][0].angle - initial[0].angle) < .01, 'Home resets the pointer');

    async function verify(label, midi, index = -1, direction = 0, duration = 380, guide = direction) {
      if (midi == null) await page.evaluate(() => Tuner.clearReading());
      else await page.evaluate(m => Tuner.acceptPitch({freq: midiToFreq(m, 440), confidence: 1}, performance.now()), midi);
      await page.waitForTimeout(240);
      const frames = await read(duration, midi);
      const instruction = await page.locator('#tuner-range-reading').textContent();
      if (guide) assert.match(instruction, guide > 0 ? /↻ 顺时针/ : /↺ 逆时针/, label);
      else assert.doesNotMatch(instruction, /[↻↺]/, label);
      if (process.env.SHOTS && ['E2 flat', 'Capo 12 E5 sharp', 'Locked E2 with A2 input'].includes(label)) {
        await page.screenshot({path:path.join(process.env.SHOTS, `peg-${engine}-${label.replaceAll(' ','-')}.png`),scale:'css'});
      }
      assert.ok(frames.length >= 3 && frames[0].length, `${label}: missing animation frames or pegs`);
      const turns = frames[0].map((base, i) => {
        let turn = 0, travel = 0, previous = base.angle;
        for (const frame of frames) {
          const current = frame[i];
          assert.ok(fixed(current, base), `${label}: moving outline ${i}`);
          const delta = current.angle - previous;
          const step = Math.atan2(Math.sin(delta), Math.cos(delta));
          turn += step;
          travel += Math.abs(step);
          previous = current.angle;
          assert.ok(current.radius > .45 && current.radius <= 1 && Math.abs(current.radius - base.radius) < .06,
            `${label}: tip is not following the oval ${i}, radius ${current.radius}`);
        }
        if (index !== i) assert.ok(travel < .01, `${label}: unexpected movement ${i}`);
        else if (turn * direction < duration * .0005 || travel - Math.abs(turn) > .02) errors.push(`${label}: turn ${turn}, travel ${travel}`);
        return Math.round(turn * 180 / Math.PI);
      });
      console.log(label, turns);
    }
    await verify('E2 flat', 39.8, 0, -1, 1800);
    await verify('E2 sharp', 40.2, 0, 1);
    await verify('B3 flat', 58.8, 4, 1);
    await verify('B3 sharp', 59.2, 4, -1);
    await verify('Silence', null);
    await verify('In tune at +5 cents', 40.05);
    await verify('Over one semitone', 38);
    await page.evaluate(() => {GlobalCapo.fret = 12; GlobalCapo.setMode('full', 'tuner');});
    await verify('Capo 12 E5 flat', 75.8, 5, 1);
    await verify('Capo 12 E5 sharp', 76.2, 5, -1);
    await page.evaluate(() => GlobalCapo.setMode('none', 'tuner'));
    await page.locator('#strings-container .s-btn').first().click();
    await verify('Locked E2 with A2 input', 44.8);
    const visible = await page.evaluate(() => {
      const box = id => document.getElementById(id).getBoundingClientRect();
      const warning = box('snap-warning');
      return warning.width > 0 && box('note-display').width > 0 &&
        warning.top >= Math.max(box('tuner-gauge-svg').bottom, box('note-display').bottom)
        && document.getElementById('snap-warning').textContent.includes('勿继续拧紧');
    });
    assert(visible, 'Warning below the needle and pitch');
    await verify('Locked E2 flat', 39.8, 0, -1);
    assert.equal(await page.locator('#snap-warning').isVisible(), false);
    await page.evaluate(() => AppShell.setMotion('reduced'));
    await verify('Reduced motion', 39.8, -1, 0, 380, -1);
    await page.evaluate(() => AppShell.setMotion('auto'));
    await page.locator('#top-mode-switch button').nth(2).click();
    assert.equal((await read())[0].length, 4);
    await verify('Ukulele A4 flat', 68.8, 3, 1);
    await page.emulateMedia({reducedMotion: 'reduce'});
    await verify('System reduced motion', 68.8, -1, 0, 380, 1);
    assert.deepEqual(errors, []);
    console.log('PASS', engine, 'fixed ellipses and projected turning instructions');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
