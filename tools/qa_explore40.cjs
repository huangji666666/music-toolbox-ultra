// node tools/qa_explore40.cjs chromium|webkit [standalone file]
const assert = require('node:assert/strict');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium, webkit} = require('playwright');
const engine = process.argv[2] || 'chromium';
const target = process.argv[3] || path.join(__dirname, `../Music-Toolbox-Ultra-v${require('../version.json').version}-Standalone.html`);

(async () => {
  const browser = await ({chromium, webkit})[engine].launch({executablePath:process.env[engine.toUpperCase()+'_PATH']});
  try {
    const page = await browser.newPage({viewport:{width:1447, height:859}, hasTouch:true});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(6000);
    await page.addInitScript(() => {
      localStorage.setItem('music_toolbox_danmaku_hidden_v21','1');
      if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = () => new Promise(()=>{});
    });
    const enter = async () => {
      await page.waitForSelector('#start-mask',{state:'hidden'});await page.waitForFunction(()=>document.documentElement.dataset.coreReady==='true');
      await page.locator('nav [data-page=chord]').click();
      await page.locator('.chord-page-tabs button').last().click();
    };
    const panel = page.locator('#chord-explore-page');
    const area = page.locator('#explore-fretboard');
    const note = (string,fret) => area.locator(`.board-note[data-string="${string}"][data-fret="${fret}"]`);
    const orientation = dir => page.locator(`#explore-orientation [data-direction=${dir}]`).click();
    const state = () => page.evaluate(()=>({
      selected:ChordExplore.selectedNotes, muted:[...ChordExplore.disabledStrings],
      midis:ChordExplore.activeNotes().map(n=>n.midi), match:ChordExplore.lastGuesses[0]?.name,
      played:ChordExplore.arrangement.map(c=>c.midis)
    }));
    const layout = async (direction, full=true) => {
      await page.waitForFunction(dir=>
        document.querySelector('#explore-fretboard').dataset.direction===dir &&
        Math.abs(document.querySelector('nav').getBoundingClientRect().bottom-innerHeight)<2,
        direction);
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      const boxes = await panel.evaluate(el=>{
        const rect = selector=>document.querySelector(selector).getBoundingClientRect();
        const svg=rect('#explore-fretboard svg'), board=rect('#explore-fretboard');
        const tabs=rect('.chord-page-tabs'), buttons=rect('.explore-board-tools'), nav=rect('nav');
        return {
          overflow:el.scrollWidth-el.clientWidth, svg, board, navTop:nav.top,
          clear:tabs.top>=0 && buttons.top>=tabs.bottom-1 && buttons.bottom<=nav.top+1 &&
            (buttons.bottom<=board.top+1 || buttons.right<=board.left+1),
          fits:svg.right<=board.right+1 && svg.left>=board.left-1 && svg.bottom<=nav.top+1
        };
      });
      assert.equal(boxes.overflow,0,JSON.stringify(boxes));
      assert(boxes.clear,JSON.stringify(boxes));
      if (full) assert(boxes.fits,JSON.stringify(boxes));
    };
    await page.goto(pathToFileURL(path.resolve(target)).href);
    await enter();
    await layout('horizontal');
    assert.equal(await area.locator('.board-note').count(),78);
    assert((await note(0,0).boundingBox()).y > (await note(5,0).boundingBox()).y);
    await note(0,3).click();
    await page.waitForFunction(()=>ChordExplore.selectedNotes[0]?.midi===43);
    await note(1,0).dblclick();
    assert.deepEqual((await state()).midis,[43,50,55,59,64]);
    await page.locator('#chord-guess-list').click();
    await page.locator('.guess-gallery-row button').first().click();
    const held = await state();
    assert.deepEqual(held.played,[held.midis]);
    await orientation('vertical');
    await layout('vertical',false);
    assert.deepEqual(await state(),held);
    assert((await note(0,0).boundingBox()).x < (await note(5,0).boundingBox()).x);
    await note(1,0).dblclick();
    assert.deepEqual((await state()).midis,[43,45,50,55,59,64]);
    await note(2,1).tap();
    await page.waitForFunction(()=>ChordExplore.activeNotes()[2].midi===51);
    assert.deepEqual(await note(2,1).locator('.pitch').allTextContents(),['D#','Eb']);
    const chosen = await state();
    await page.setViewportSize({width:390,height:844});
    await orientation('auto');
    await layout('vertical');
    await page.setViewportSize({width:844,height:390});
    await layout('horizontal');
    assert.deepEqual(await state(),chosen);
    await page.locator('.explore-expand-btn').tap();
    await page.locator('[data-zoom="0.1"]').tap();
    assert.equal(await page.locator('.explore-zoom-control output').textContent(),'110%');
    await area.evaluate(el=>el.scrollLeft=el.scrollWidth);
    const left = await area.evaluate(el=>el.scrollLeft);
    assert(left>0);
    await note(5,24).tap();
    await page.waitForFunction(()=>ChordExplore.activeNotes()[5].midi===88);
    assert(Math.abs(await area.evaluate(el=>el.scrollLeft)-left)<2);
    await page.locator('.explore-expand-btn').tap();
    assert.equal(await note(5,24).count(),0);
    assert.deepEqual(await state(),chosen);
    await page.locator('[data-zoom="-0.1"]').tap();
    await page.evaluate(()=>{ChordExplore.setCapoMode('full');ChordExplore.setCapo(3);});
    assert.equal(await note(1,3).count(),0);
    assert.equal(await note(1,4).count(),1);
    assert.equal((await state()).midis[1],48);
    await page.evaluate(()=>{
      ChordExplore.setCapoMode('spider');
      ChordExplore.setSpiderMode(0,'press');ChordExplore.setSpiderFret(0,4);
      ChordExplore.setSpiderMode(1,'harmonic');ChordExplore.setSpiderFret(1,7);
    });
    assert.equal(await note(0,3).count(),0);
    assert.equal(await note(2,3).count(),1);
    assert.deepEqual((await state()).midis,[44,64,50,55,59,64]);
    await page.evaluate(()=>{ChordExplore.setCapoMode('none');ChordExplore.setTuning('Uke High G');});
    await layout('horizontal');
    assert.deepEqual((await state()).midis,[67,60,64,69]);
    await page.setViewportSize({width:320,height:568});
    await page.evaluate(()=>ChordExplore.setTuning('8-String'));
    await layout('vertical',false);
    assert.equal(await area.locator('.board-note').count(),104);
    for (const [width,height] of [[667,375],[568,320]]) {
      await page.setViewportSize({width,height});
      await layout('horizontal',false);
      const controls = await page.locator('.explore-board-tools button').evaluateAll(buttons=>
        buttons.every(b=>{
          const r=b.getBoundingClientRect();
          return b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
        }));
      assert(controls,`Unreachable controls at ${width} x ${height}`);
    }
    await page.setViewportSize({width:320,height:568});
    await layout('vertical',false);
    await orientation('horizontal');
    await layout('horizontal',false);
    await page.reload();
    await enter();
    await layout('horizontal',false);
    assert.equal(await page.locator('#explore-orientation [aria-pressed=true]').getAttribute('data-direction'),'horizontal');
    assert.deepEqual(errors,[]);
    console.log(engine,'PASS · explore layout, notes, mute, recognition, arrangement, rotation, 24 frets, zoom, capo, alternate tuning, reload');
  } finally {
    await browser.close();
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
