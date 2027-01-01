// Test the production dial on controlled display clocks. MTU_TEST_ZIP is
// optional: read the target and frame timestamps in memory, never save the take.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const pw = require('playwright');

async function recorded(file) {
    if (!file) return [];
    const lib = {exports:{}};
    const js = fs.readFileSync('assets/jszip-3.10.1.min.js','utf8');
    require('node:vm').runInThisContext('(function(module,exports){'+js+'\n})')(lib,lib.exports);
    const zip = await lib.exports.loadAsync(fs.readFileSync(file));
    const rows = (await zip.file('animation.csv').async('string')).trim().split(/\r?\n/);
    assert(rows.shift().startsWith('ms,angleDeg,targetDeg,displayHz,cents,'));
    return rows.map(row => row.split(',').slice(0,5).map(Number));
}

async function playback(page, data) {
    return page.evaluate(trace => {
        // Count turns only after a 0.5 degree excursion, skipping silent gaps.
        function turns(frames) {
            let dir = 0, peak, count = 0;
            for (const [value, active] of frames) {
                if (!active) { dir = 0; peak = undefined; continue; }
                if (peak === undefined) peak = value;
                if (dir && (value - peak) * dir > 0) peak = value;
                if (Math.abs(value - peak) < .5) continue;
                const next = Math.sign(value - peak);
                if (dir && next !== dir) count++;
                dir = next;
                peak = value;
            }
            return count;
        }

        function drive(cents, dt, active = true) {
            Tuner.displayFreq = active ? 110 : 0;
            Tuner.updateNeedle(cents, dt);
            return Tuner.needleAngle;
        }

        const results = [];
        for (const hz of [60, 120]) {
            const dt = 1 / hz;
            Tuner.stopLoop();
            const angles = [];
            for (let i = 0; i < hz * 2; i++) {
                const cents = 6 + (Math.floor(i * 30 / hz) % 2 ? 2 : -2);
                const x = drive(cents, dt);
                if (i >= hz) angles.push(x);
            }
            const pp = Math.max(...angles) - Math.min(...angles);
            const center = angles.reduce((a,b) => a+b,0) / angles.length;
            for (let i = 0; i < hz; i++) drive(25, dt);
            const idle = [];
            for (let i = 0; i < hz; i++) idle.push(drive(0, dt, false));
            let crossings = 0, sign = 1;
            for (const value of idle) if (Math.abs(value) > .2 && Math.sign(value) !== sign) {
                sign = -sign;
                crossings++;
            }
            const sweep = [];
            for (let i = 0; i < hz; i++) {
                const cents = 22 * Math.floor(i * 30 / hz) / 30;
                const x = drive(cents, dt);
                if (i % (hz / 60) === hz / 60 - 1) sweep.push(x);
            }
            const stop = drive(0, dt, false);
            const before = Tuner.needleSpeed;
            const after = drive(-18, dt);
            results.push({hz, pp, center, overshoot:-Math.min(...idle), crossings, rest:idle.at(-1),
                sweep, interruptSpeed:Math.abs(Tuner.needleSpeed - before) / dt, interruptJump:Math.abs(after-stop)});
        }
        Tuner.stopLoop();
        let replay;
        if (trace.length) {
            const original = [], candidate = [];
            let prev = 0;
            for (const [ms, angle, , freq, cents] of trace) {
                const active = freq > 0;
                original.push([angle, active]);
                candidate.push([drive(cents, (ms-prev)/1000, active), active]);
                prev = ms;
            }
            replay = {frames:trace.length, turnsBefore:turns(original), turnsNow:turns(candidate)};
        }
        Tuner.stopLoop();
        return {results, replay};
    }, data);
}

async function geometry(page) {
    for (const [width, height] of [[320,568],[390,760],[844,390],[820,1180],[1447,859]]) {
        await page.setViewportSize({width,height});
        await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
        const worst = await page.evaluate(() => {
            const dial = document.getElementById('tuner-gauge-svg');
            const hand = document.querySelector('#gauge-needle svg');
            const project = (element,x,y) => {
                const point = element.createSVGPoint();
                point.x = x; point.y = y;
                return point.matrixTransform(element.getScreenCTM());
            };
            let error = 0;
            for (const degrees of [-90,-45,0,30,90]) {
                Tuner.needleAngle = degrees;
                Tuner.drawGauge();
                for (const r of [0,85]) {
                    const actual = project(hand,130,130-r);
                    const phi = degrees * Math.PI / 180;
                    const expected = project(dial,130+r*Math.sin(phi),130-r*Math.cos(phi));
                    error = Math.max(error, Math.hypot(actual.x-expected.x,actual.y-expected.y));
                }
            }
            Tuner.stopLoop();
            return error;
        });
        console.log('dial',width,height,'max error',worst.toFixed(3),'CSS px');
        assert(worst < 1);
    }
}

(async () => {
    const engine = process.argv[2] || 'chromium';
    const browser = await pw[engine].launch({headless:true,executablePath:process.env[engine.toUpperCase()+'_PATH']});
    try {
        const page = await browser.newPage({viewport:{width:390,height:760},isMobile:true,deviceScaleFactor:2});
        await page.goto(pathToFileURL(path.resolve(process.argv[3] || 'index.html')).href);
        await page.waitForFunction(() => document.documentElement.dataset.coreReady==='true' && App._readyV34 && !App._suppressSaveV34);
        await page.waitForSelector('#start-mask',{state:'hidden'});
        const {results, replay} = await playback(page, await recorded(process.env.MTU_TEST_ZIP));
        for (const {sweep, ...row} of results) console.log(row,'sweepEnd',sweep.at(-1));
        if (replay) console.log('Recorded vs replay',replay);
        for (const r of results) {
            assert(r.pp < .5 && Math.abs(r.center-10.8)<.1);
            assert(r.overshoot > .3 && r.overshoot < 3 && r.crossings===1 && r.rest===0);
            assert(r.sweep.at(-1)>32 && r.sweep.every((v,i) => !i || v>=r.sweep[i-1]));
            assert(r.interruptSpeed<=10000 && r.interruptJump<=235/r.hz);
        }
        const [a,b] = results;
        assert(Math.max(...a.sweep.map((x,i) => Math.abs(x-b.sweep[i]))) < .2);
        await page.emulateMedia({reducedMotion:'reduce'});
        // WebKit delivers the change to existing MediaQueryLists at a rendering
        // update. Wait for it before driving two seconds in a single JS task.
        await page.waitForFunction(() => Tuner.reducedNeedleMotion.matches);
        const reduced = await playback(page, []);
        assert(reduced.results.every(r => r.overshoot === 0 && r.rest === 0));
        await geometry(page);
    } finally { await browser.close(); }
})().catch(e => {console.error(e); process.exitCode=1;});
