const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const engine=process.argv[2]||'chromium';
const {pathToFileURL}=require('node:url');
const file=fs.readdirSync('.').find(f=>f.endsWith('-Standalone.html'));
(async()=>{
 const browser=await require('playwright')[engine].launch({executablePath:process.env[engine.toUpperCase()+'_PATH'],...(engine==='chromium'?{args:['--enable-unsafe-swiftshader']}:{})});
 try{
 const page=await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:2});
 const errors=[];page.on('pageerror',e=>errors.push(String(e)));
 await page.addInitScript(()=>{
   localStorage.setItem('music_toolbox_danmaku_hidden_v21','1');
   if(navigator.mediaDevices)navigator.mediaDevices.getUserMedia=async()=>AudioEngine.ctx.createMediaStreamDestination().stream;
 });
 await page.goto(pathToFileURL(path.resolve(file)).href);await page.waitForSelector('#start-mask',{state:'hidden'});await page.waitForFunction(()=>document.documentElement.dataset.coreReady==='true');await page.waitForFunction(()=>App._readyV34&&!App._suppressSaveV34);await page.waitForTimeout(900);
 if(await page.evaluate(()=>!!(navigator.mediaDevices&&(window.AudioContext||window.webkitAudioContext)))){
   await page.locator('#tuner-mic-retry').click();
   await page.waitForFunction(()=>AudioEngine.micStream?.active&&Tuner.animId);
 } else {
   // The Windows WebKit QA binary has no audio backend. Drive presentation only.
   assert.equal(engine,'webkit');
   console.log('WebKit: visual fixture, pitches injected directly into Tuner.acceptPitch');
   await page.evaluate(()=>AudioEngine.showMicRetry(false));
 }
 const shot=async label=>{if(process.env.SHOTS)await page.screenshot({path:path.join(process.env.SHOTS,engine+'-'+label+'.png'),scale:'css'})};
 const read=m=>page.evaluate(m=>{Tuner.stopLoop();Tuner.clearReading();if(m!==null){Tuner.acceptPitch({freq:midiToFreq(m,Tuner.a4),confidence:1},performance.now());Tuner.updateNeedle(Tuner.displayCents,1)}
 const el=id=>document.getElementById(id),box=id=>el(id).getBoundingClientRect(),n=box('note-display'),c=box('cents-display'),h=box('tuner-smart-hint');
 return {pitch:el('note-display').textContent+el('note-display').dataset.octave,cents:Tuner.displayCents,tuned:Tuner.isTuned,display:el('cents-display').textContent,hint:el('tuner-smart-hint').textContent,track:el('tuner-range-reading').textContent,top:n.top,bottom:n.bottom,info:h.top,left:n.x,width:n.width,clipped:c.right>innerWidth||c.left<0||c.bottom>h.top+1};},m);
 for(const [width,height] of [[375,667],[390,844],[468,841],[844,390],[820,1180],[1440,900]]){
  await page.setViewportSize({width,height});await page.waitForTimeout(520);
  const toolbar=await page.evaluate(()=>Array.from(document.querySelectorAll('.tuner-picker-row > *')).map(e=>{const r=e.getBoundingClientRect();return [r.left,r.right,r.top]}));
  assert(toolbar.every((x,i)=>!i||x[0]>=toolbar[i-1][1]&&Math.abs(x[2]-toolbar[0][2])<2));
  const blank=await read(null),d=await read(38),sharp=await read(39.134);
  assert([blank,d,sharp].every(r=>r.width>0&&r.bottom>r.top),'音名必须在启用麦克风后实际显示');
  console.log(width,JSON.stringify({blank:blank.top,active:d.top,sharp:sharp.top,clipped:sharp.clipped}));
  assert(!d.clipped&&!sharp.clipped);assert(Math.abs(sharp.top-d.top)<1);assert(Math.abs(blank.top-d.top)<1);assert.equal(d.pitch,'D2');assert(d.tuned&&Math.abs(d.cents)<.01);assert.match(d.hint,/6 弦 E2.*偏低 200/);assert.equal(sharp.pitch,'D#2');assert(!sharp.tuned&&Math.abs(sharp.cents-13.4)<.01);
  await read(38);await page.waitForTimeout(330);await shot('D2-'+width);
 }
 await page.setViewportSize({width:390,height:844});await page.waitForTimeout(300);
 for(const [m,t] of [[38.05,true],[37.95,true],[37.94,false],[38.26,false],[40.04,true],[41,true]]){
  const r=await read(m);assert.equal(r.tuned,t);assert(Math.abs(r.cents-(m-Math.round(m))*100)<.001);
 }
 await read(38);await page.locator('.s-btn').first().click();assert(await page.evaluate(()=>Tuner.lockedString===0&&Math.abs(Tuner.displayCents+200)<.01&&!Tuner.isTuned));await page.locator('.s-btn').first().click();assert(await page.evaluate(()=>Tuner.lockedString===-1&&Tuner.isTuned));
 await page.evaluate(()=>Tuner.setA4(442));assert(await page.evaluate(()=>Math.abs(Tuner.displayCents-1200*Math.log2(440/442))<.01));
 assert((await read(38)).tuned);await page.evaluate(()=>{Tuner.setA4(440);GlobalCapo.fret=2;GlobalCapo.setMode('full','tuner')});assert.match((await read(38)).hint,/6 弦 F#2.*偏低 400/);
 await page.evaluate(()=>{GlobalCapo.setMode('none','tuner');Tuner.customTuning=['D2','A2','D3','G3','A3','D4'];Tuner.presetName='__custom__';Tuner.renderStrings()});assert.match((await read(38)).hint,/6 弦 D2.*已准/);
 await page.evaluate(()=>{Tuner.presetName='__chrom__';Tuner.renderStrings()});assert((await read(38)).tuned);assert.match((await read(38)).hint,/半音阶/);const idle=await read(null);assert(!idle.tuned&&idle.pitch==='--');
 await page.evaluate(()=>App.goPage('practice'));await page.waitForTimeout(900);await shot('practice');
 const bounds=await page.evaluate(()=>Array.from(document.querySelectorAll('.sight-zoom-tools>* , .sight-library-info')).map(e=>{const r=e.getBoundingClientRect();return[r.left,r.right]}));console.log('zoom',bounds);assert(bounds.every((x,i)=>!i||x[0]>=bounds[i-1][1]));
 await page.evaluate(()=>App.goPage('metro'));await page.waitForTimeout(600);await shot('metro');await page.locator('.metro-ramp-open').click();await page.waitForTimeout(300);await shot('ramp');
 const lens=await page.evaluate(()=>Array.from(document.querySelectorAll('#metro-ramp-modal button')).filter(e=>e.offsetWidth).every(e=>getComputedStyle(e,'::before').backgroundImage.includes('blob:')));console.log('modal lens',lens);assert(lens);
 await page.keyboard.press('Escape');await page.evaluate(()=>App.goPage('settings'));await page.locator('#shell-appearance summary').first().click();await page.locator('#glass-enabled').uncheck();await page.reload();await page.waitForTimeout(450);
 assert(await page.evaluate(()=>!window.UltraGlass&&!document.body.classList.contains('glass-controls')));
 assert.deepEqual(errors,[]);console.log('PASS pitch, string, lock, A4, custom tuning, capo, chromatic, silence, layout, modal');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
