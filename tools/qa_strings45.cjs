// node tools/qa_strings45.cjs chromium|webkit [index.html or standalone]
const assert = require('node:assert/strict');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const pw = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const engine = process.argv[2] || 'chromium';
const entry = pathToFileURL(path.resolve(process.argv[3] || 'index.html')).href;

async function settle(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

async function check(page, preset, expected, plain, capture) {
  await settle(page);
  const result = await page.evaluate(() => {
    const $ = sel => document.querySelector(sel);
    const rect = el => el.getBoundingClientRect();
    const head = rect($('#tuner-headstock')), keys = rect($('.tuner-range-keys'));
    const rack = [...document.querySelectorAll('#strings-container .s-btn')];
    const buttons = rack.map(el => {
      const r = rect(el), no = parseInt(el.getAttribute('aria-label'), 10);
      const i = rack.length - no;
      const path = $('#tuner-links path[data-string="'+i+'"]');
      const midi = +path.dataset.midi;
      const dot = $('.tuner-range-target[data-midi="'+midi+'"]');
      const toScreen = s => path.getPointAtLength(s).matrixTransform(path.getScreenCTM());
      const start = toScreen(0), end = toScreen(path.getTotalLength());
      const inBox = (p, b) => p.x >= b.left-.5 && p.x <= b.right+.5 && p.y >= b.top-.5 && p.y <= b.bottom+.5;
      const label = el.querySelector('.string-index');
      return {
        no, x:r.x, y:r.y, midi,
        visible:label.offsetWidth > 0 && parseInt(label.textContent, 10) === no,
        fits:r.width >= 44 && r.height >= 44 && el.scrollWidth <= el.clientWidth+1 &&
          r.left >= head.left && r.right <= head.right && r.bottom <= head.bottom+1,
        linked:inBox(start,r) && inBox(end,rect(dot)) && dot.textContent.split('·').map(Number).includes(no)
          && !!$('.tuner-range-keys [data-range-midi="'+midi+'"]')
      };
    }).sort((a,b) => a.y-b.y || a.x-b.x);
    return {buttons, hasArt:!!$('.headstock-svg')?.getClientRects().length,
      overflow:$('#page-tuner').scrollWidth-$('#page-tuner').clientWidth, keyboardVisible:keys.width>0};
  });
  const order = result.buttons.map(b => b.no);
  assert.equal(result.hasArt, !plain, preset);
  assert(result.overflow <= 1 && result.keyboardVisible, preset);
  assert.deepEqual(order, expected, preset);
  for (const b of result.buttons) assert(b.visible && b.fits && b.linked, preset+' '+JSON.stringify(b));
  if (capture && process.env.SHOTS) await page.screenshot({path:path.join(process.env.SHOTS,engine+'-strings-'+capture+'.png'),scale:'css'});
}

async function tapAndCheck(page, count, no, midi) {
  const button = page.locator('#strings-container .s-btn[aria-label^="'+no+'弦 "]');
  await button.tap();
  await settle(page);
  const hit = await page.evaluate(() => [
    Tuner.lockedString, document.querySelector('#strings-container .locked .string-index').textContent,
    +document.querySelector('#tuner-links path.current[data-string]').dataset.midi,
    +document.querySelector('.tuner-range-target.current').dataset.midi,
    +document.querySelector('.wave-key.linked-key').dataset.rangeMidi, ...window.hits.pop()
  ]);
  assert.deepEqual(hit,[count-no,no+'弦',midi,midi,midi,midi,'tuner','string-'+(count-no)]);
  await button.tap();
  assert.deepEqual(await page.evaluate(() => [Tuner.lockedString,window.hits.length]),[-1,0]);
}

(async () => {
  const browser = await pw[engine].launch({headless:true, executablePath:process.env[engine.toUpperCase()+'_PATH']});
  try {
    const page = await browser.newPage({viewport:{width:390,height:780},hasTouch:true,isMobile:true});
    const errors = [];
    page.on('pageerror',err=>errors.push(err.message));
    await page.addInitScript(()=>localStorage.setItem('music_toolbox_danmaku_hidden_v21','1'));
    await page.goto(entry);
    await page.waitForFunction(()=>document.documentElement.dataset.coreReady==='true'&&App._readyV34&&!App._suppressSaveV34);
    await page.locator('#start-mask').waitFor({state:'hidden'});
    await page.evaluate(()=>{
      window.hits=[];
      AudioEngine.playInstrumentOnce=(m,d,v,voice,id)=>window.hits.push([m,voice,id]);
      Tuner.setPreset('7-String');
    });
    await check(page,'7-String',[1,2,3,4,5,6,7],true,'7');
    const detected = await page.evaluate(()=>{
      const readings = [64,35,59].map(midi=>{
        Tuner.displayFreq=midiToFreq(midi,Tuner.a4);
        TunerAssist.renderReading();
        return [document.querySelector('.s-btn.active .string-index').textContent,
          +document.querySelector('#tuner-links path.current[data-string]').dataset.midi];
      });
      Tuner.clearReading();
      return readings;
    });
    assert.deepEqual(detected,[['1弦',64],['7弦',35],['2弦',59]]);
    await tapAndCheck(page,7,1,64);
    await tapAndCheck(page,7,7,35);
    await page.setViewportSize({width:320,height:568});
    await page.evaluate(()=>{
      Tuner.setPreset('8-String');
      GlobalCapo.fret=4;
      GlobalCapo.setMode('full','tuner');
    });
    await page.locator('#tuner-swap').tap();
    await check(page,'8-String capo',[1,2,3,4,5,6,7,8],true,'capo');
    for (const [i,midi] of [64,59,55,50,45,40,35,30].entries()) await tapAndCheck(page,8,i+1,midi+4);
    await page.evaluate(()=>{
      GlobalCapo.setMode('spider','tuner');
      GlobalCapo.setSpiderMode(0,'press');
      GlobalCapo.setSpiderFret(0,5);
    });
    await check(page,'8-String spider unison',[1,2,3,4,5,6,7,8],true);
    await tapAndCheck(page,8,8,35);
    await tapAndCheck(page,8,7,35);
    await page.evaluate(()=>{GlobalCapo.setMode('none','tuner');Tuner.setPreset('Standard');});
    await check(page,'Standard',[4,3,5,2,6,1],false);
    async function art(value) {
      await page.locator('.tuner-settings-fold > summary').tap();
      await page.locator('#tuner-headstock-display').selectOption(value);
      await page.keyboard.press('Escape');
    }
    await art('off');
    await check(page,'hidden guitar',[1,2,3,4,5,6],true,'hidden');
    await tapAndCheck(page,6,1,64);
    await page.evaluate(()=>Tuner.setPreset('Uke High G'));
    await check(page,'hidden ukulele',[1,2,3,4],true);
    await tapAndCheck(page,4,4,67);
    await art('on');
    for(const preset of ['Uke High G','Bass 4-String','Bass 5-String','Standard']){
      await page.evaluate(p=>Tuner.setPreset(p),preset);
      const five=preset==='Bass 5-String';
      await check(page,preset,five?[1,2,3,4,5]:preset==='Standard'?[4,3,5,2,6,1]:[3,2,4,1],five);
    }
    await page.evaluate(()=>{
      Tuner.setPreset('8-String');
      AppShell.setLayout('side');
      GlobalCapo.fret=4;
      GlobalCapo.setMode('full','tuner');
      App.setTheme('dark');
    });
    await page.locator('#tuner-swap').tap();
    for(const [width,height] of [[844,390],[768,1024],[1440,860]]){
      await page.setViewportSize({width,height});
      await check(page,'8-String at '+width,[1,2,3,4,5,6,7,8],true,width);
    }
    await page.locator('#tuner-swap').tap();
    await check(page,'8-String side swapped',[1,2,3,4,5,6,7,8],true);
    await tapAndCheck(page,8,2,63);
    await page.evaluate(()=>Tuner.setPreset('__chrom__'));
    await settle(page);
    assert.equal(await page.locator('#tuner-links path[data-string]').count(),0);
    assert(await page.locator('#strings-container').isVisible());
    assert.deepEqual(errors,[]);
    console.log(engine,'string order, coverage, anchors, lock and preview passed');
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
