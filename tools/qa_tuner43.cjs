// Run against the actual entry point, e.g. node tools/qa_tuner43.cjs webkit index.html
const assert = require('node:assert/strict');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const pw = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const engine = process.argv[2] || 'chromium';
const entry = pathToFileURL(path.resolve(process.argv[3] || 'index.html')).href;

async function testNeedle(page) {
  const stats = await page.evaluate(() => {
    const send = (m, t) => Tuner.acceptPitch({freq:midiToFreq(m,Tuner.a4),valid:true,rms:.03,confidence:.99},t);
    const frames = n => {for(let i=0;i<n;i++) Tuner.updateNeedle(Tuner.displayCents,1/120);};
    const reset = () => {Tuner.stopLoop(); Tuner.lockedString=-1;};
    const rows=[];
    for (const gap of [32,96,250,500]) {
      reset();
      const angles=[], notes=[];
      let t=1000;
      for(let i=0;i<22;i++) {
        send(i%2 ? 64.51 : 64.49,t);
        frames(Math.round(.12*gap));
        notes.push(Tuner.displayMidi);
        angles.push(Tuner.needleAngle);
        t+=gap;
      }
      const tail=angles.slice(-6);
      rows.push({gap, range:Math.max(...tail)-Math.min(...tail), notes:[...new Set(notes)]});
    }
    reset();
    send(64.49,1000);
    send(64.52,1050);
    send(64.52,1100);
    const before=Tuner.displayMidi;
    send(64.52,1300);
    const after=Tuner.displayMidi;
    send(40,1400);
    const nextString=Tuner.confirmedStringIdx;
    const steps=[];
    for(const hz of [60,90,120,144]) {
      reset();
      send(64.25,2000);
      const angles=[];
      for(let j=0;j<hz*.5;j++) {
        Tuner.updateNeedle(Tuner.displayCents,1/hz);
        angles.push(Tuner.needleAngle);
      }
      steps.push({hz, first:angles[0], at100ms:angles[Math.round(hz*.1)-1],
        monotone:angles.every((v,i)=>v>=(angles[i-1]||0)&&v<=45.001), end:angles.at(-1)});
    }
    Tuner.clearReading();
    frames(200);
    const idle=[Tuner.needleAngle];
    frames(960);
    idle.push(Tuner.needleAngle);
    send(64,3000);
    frames(1);
    Tuner.stopLoop();
    const atRest=document.querySelector('#gauge-needle').classList.contains('idle');
    return {rows,before,after,nextString,steps,idle,atRest};
  });
  console.log(engine,JSON.stringify(stats));
  for(const row of stats.rows) {
    assert.deepEqual(row.notes,[64]);
    assert(row.range<1.5);
  }
  assert.deepEqual([stats.before,stats.after,stats.nextString],[64,65,0]);
  for(const step of stats.steps){
    assert(step.first>0 && step.first<8);
    assert(step.monotone && Math.abs(step.end-45)<.01);
    assert(Math.abs(step.at100ms-20)<1);
  }
  assert.deepEqual(stats.idle,[0,0]);
  assert(stats.atRest);
  const crest=page.locator('#gauge-needle .needle-crest');
  const moving=await crest.evaluate(el=>{
    const anim=el.getAnimations()[0];
    anim.pause();
    const y=t=>{anim.currentTime=t;return el.getCTM().f;};
    const positions=[y(250),y(1400)];
    anim.play();
    return positions;
  });
  assert(moving[0]>moving[1]);
  await page.emulateMedia({reducedMotion:'reduce'});
  const reduced=await page.evaluate(()=>[
    matchMedia('(prefers-reduced-motion: reduce)').matches,
    getComputedStyle(document.querySelector('.needle-sheen')).display,
    getComputedStyle(document.querySelector('.needle-crest')).animationName
  ]);
  assert.deepEqual(reduced,[true,'none','none']);
  await page.emulateMedia({reducedMotion:'no-preference'});
}

async function checkLayout(page,width,first,mode) {
  await page.setViewportSize({width,height:width<600?780:840});
  await page.evaluate(({first,mode})=>{
    if(document.querySelector('#tuner-instruments').dataset.first!==first)document.querySelector('#tuner-swap').click();
    App.setTheme(first==='piano'?'light':'dark');
    Tuner.setPreset('Standard');
    GlobalCapo.fret=mode==='capo'?12:0;
    GlobalCapo.setMode(mode==='capo'?'full':'none','tuner');
    if(mode==='dense'||mode==='unison'){
      Tuner.customTuning= mode==='dense'?['F2','F#2','G2','G#2','A2','A#2']:['G4','C4','E4','E4'];
      Tuner.setPreset('__custom__');
    }
  },{first,mode});
  await page.evaluate(async()=>{await document.fonts.ready; await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
  const data=await page.evaluate(first=>{
    const $=s=>document.querySelector(s);
    const rect=el=>el.getBoundingClientRect();
    const x=el=>rect(el).left+rect(el).width/2;
    const badges=[...document.querySelectorAll('.tuner-range-target')];
    const range=rect($('.tuner-range-track'));
    const pts = badges.map(b=>{
      const m=+b.dataset.midi;
      const key=$('[data-range-midi="'+m+'"]');
      const tri=$('#tuner-links [data-tip="'+m+'"]');
      const tip=tri.points.getItem(0).matrixTransform(tri.getScreenCTM());
      const leader=$('.key-leader[data-joint="'+m+'"]');
      const start=leader.getPointAtLength(0).matrixTransform(leader.getScreenCTM());
      Tuner.displayFreq=midiToFreq(m,Tuner.a4);
      TunerAssist.renderReading();
      const ptr=$('#tuner-range-pointer');
      const e=rect(ptr);
      return {m,badge:b.textContent,left:rect(b).left,right:rect(b).right,top:rect(b).top,
        inBounds:rect(b).left>=range.left-.1&&rect(b).right<=range.right+.1,
        clear:first==='piano'?e.bottom<rect(b).top:e.top>rect(b).bottom,
        current:b.classList.contains('current')&&leader.classList.contains('current')&&tri.classList.contains('current'),
        tip:Math.abs(tip.x-x(key)), anchor:Math.abs(start.x-x(b)),
        ring:Math.abs(x(ptr)-x(key)),edge:Math.abs(e.top+e.height/2-tip.y),
        displacement:x(b)-x(key)};
    });
    const scroller=$('#page-tuner');
    return {pts,values:Tuner.targetStrings.map(s=>s.midi),overflow:scroller.scrollWidth-scroller.clientWidth};
  },first);
  const desc=engine+' '+width+' '+first+' '+mode;
  assert.equal(data.overflow,0,desc+' horizontal overflow');
  assert.equal(data.pts.length,new Set(data.values).size,desc);
  assert.equal(data.pts.length,{standard:6,capo:6,dense:6,unison:3}[mode]);
  for(const [i,o] of data.pts.entries()) {
    const detail=desc+' '+JSON.stringify(o);
    assert(o.inBounds&&o.clear&&o.current,detail);
    assert(Math.max(o.tip,o.anchor,o.ring,o.edge)<=1,detail);
    assert(Math.abs(o.top-data.pts[0].top)<.5,detail);
    if(i)assert(o.left>data.pts[i-1].right,detail);
  }
  if(mode==='standard'&&width<400){
    const center=data.pts.reduce((sum,o)=>sum+o.displacement,0)/data.pts.length;
    assert(Math.abs(center)<.25,desc+' mean drift '+center);
  }
  const max=Math.max(...data.pts.flatMap(p=>[p.tip,p.anchor,p.ring,p.edge]));
  console.log(desc,'max anchor error',max.toFixed(3),'px; label offsets',data.pts.map(o=>o.displacement.toFixed(2)).join(','));
  if(process.env.SHOTS && width<=390)await page.locator('#tuner-range').screenshot({path:path.join(process.env.SHOTS,[engine,width,first,mode].join('-')+'.png')});
}

async function sweepKeybed(page) {
  const sweep=await page.evaluate(()=>{
    const center=el=>{const rect=el.getBoundingClientRect(); return rect.x+rect.width/2;};
    const pointer=document.querySelector('#tuner-range-pointer');
    const scroller=document.querySelector('#page-tuner');
    const keys=[...document.querySelectorAll('#tuner-range [data-range-midi]')];
    let error=0, overflow=0;
    for(const key of keys) {
      Tuner.displayFreq=midiToFreq(+key.dataset.rangeMidi,Tuner.a4);
      TunerAssist.renderReading();
      error=Math.max(error,Math.abs(center(pointer)-center(key)));
      overflow=Math.max(overflow,scroller.scrollWidth-scroller.clientWidth);
    }
    Tuner.stopLoop();
    return {count:keys.length,error,overflow};
  });
  console.log(engine,'A0–C8',sweep);
  assert.equal(sweep.count,88);
  assert(sweep.error<=1);
  assert.equal(sweep.overflow,0);
}

(async()=>{
  const browser=await pw[engine].launch({headless:true,executablePath:process.env[engine.toUpperCase()+'_PATH']});
  try{
    const page=await browser.newPage({viewport:{width:320,height:780},deviceScaleFactor:2,isMobile:true,hasTouch:true});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(()=>localStorage.setItem('music_toolbox_danmaku_hidden_v21','1'));
    await page.goto(entry);
    await page.waitForFunction(()=>document.documentElement.dataset.coreReady==='true'&&App._readyV34&&!App._suppressSaveV34);
    await page.locator('#start-mask').waitFor({state:'hidden'});
    await testNeedle(page);
    await sweepKeybed(page);
    for(const width of [320,390,768,1447]){
      await checkLayout(page,width,'piano','standard');
      await checkLayout(page,width,'head','standard');
      if(width<400)for(const mode of ['capo','dense','unison'])await checkLayout(page,width,'head',mode);
    }
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
