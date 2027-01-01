const path = require('node:path');
const fs = require('node:fs');
const {pathToFileURL} = require('node:url');
const assert = require('node:assert/strict');
const {chromium} = require(process.env.PLAYWRIGHT_PATH || (process.env.LOCALAPPDATA ? path.join(require('node:os').homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright') : 'playwright'));
const exe = process.env.CHROMIUM_PATH || path.join(process.env.LOCALAPPDATA||'', 'ms-playwright/chromium-1255/chrome-win64/chrome.exe');
const root=path.resolve(process.argv[2]||path.join(__dirname,'..'));
const entry=pathToFileURL(path.join(root,'index.html')).href;
async function main(){
 const browser=await chromium.launch(fs.existsSync(exe)?{executablePath:exe}:{});
 try {
 const p=await browser.newPage({viewport:{width:390,height:844}});
 const errors=[];p.on('pageerror',e=>errors.push(e.stack));
 await p.addInitScript(()=>{navigator.mediaDevices.getUserMedia=async()=>{throw new DOMException('test','NotAllowedError')}});
 const start=async()=>{await p.goto(entry);await p.waitForSelector('#start-mask',{state:'hidden'});await p.waitForFunction(()=>document.documentElement.dataset.coreReady==='true');await p.locator('.tuner-svg').click();await p.waitForFunction(()=>App._readyV34&&!App._suppressSaveV34);};
 await start();
 const check=await p.evaluate(()=>{
   const records=SPECIAL_TUNINGS_V1.records,bad=[];
   const midi=s=>12*(1+Number(s.at(-1)))+({C:0,D:2,E:4,F:5,G:7,A:9,B:11}[s[0]])+Number(s.includes('#'));
   for(const r of records){
     SpecialTuningSearch.apply(r.id);
     if(Tuner.targetStrings.map(s=>s.midi).join()!==r.tuning.map(s=>midi(s)+(r.capo||0)).join()||
        ChordLib.getTuningNotes().join()!==r.tuning.join()||ChordExplore.getTuningNotes().join()!==r.tuning.join()||
        Metro.signature!==r.meter.replace('*','')||GlobalCapo.fret!==(r.capo||0))bad.push(r.id);
   }
   App.goPage('chord');ChordLib.setTuning('Open D');CirclePage.selectedKey=0;CirclePage.selectedMinor=false;CirclePage.queueHarmony(true);
   const entries=ChordExplore.arrangement;
   const before=entries.map(v=>v.midis);
   ChordExplore.setTuning('Standard');
   return {bad,count:records.length,before,after:entries.map(v=>v.midis),tuner:Tuner.presetName,lookup:ChordLib.tuningName};
 });
 console.log(check);assert.deepEqual(check.bad,[]);assert.equal(check.lookup,'Standard');assert.equal(check.tuner,'Standard');
 assert.equal(check.before.length,3);assert.deepEqual(check.before,check.after);
 for(let i=0;i<3;i++)assert.deepEqual(new Set(check.before[i].map(m=>m%12)),new Set([[2,5,9,0],[7,11,2,5],[0,4,7,11]][i]));
 const heard=await p.evaluate(async()=>{
   const a=AudioEngine,play=a.playInstrument,heard=[];a.playInstrument=m=>heard.push(m);
   await ChordExplore.playArrangement();await new Promise(resolve=>setTimeout(resolve,2150));a.playInstrument=play;return heard;
 });assert.deepEqual(heard,check.before.flat());
 const state=()=>p.evaluate(()=>[Tuner,ChordLib,ChordExplore,InstrumentPage].map(t=>[t.customTuningName,t.customTuningId,t.customTuning]));
 await p.evaluate(()=>{
   const a=CustomTuningLibrary.create('降D',['Db2','Ab2','Db3','F3','Ab3','Db4']);
   CustomTuningEditor.applySaved(a.id,'explore');CustomTuningEditor.applySaved(a.id,'instrument');
   InstrumentPage.heldFrets={0:1};InstrumentPage.rememberChord();InstrumentPage.setTuning('DADGAD');InstrumentPage.loadMemory(0);
 });
 const selected=await state();assert(selected.every(x=>x[0]==='降D'&&x[1]&&x[2][0]==='Db2'));await start();assert.deepEqual(await state(),selected);await p.waitForTimeout(2100);
 await p.evaluate(()=>{App.goPage('chord');ChordLib.setTuning('DADGAD');GlobalCapo.mode='spider';GlobalCapo.spider=Array.from({length:6},(_,i)=>({mode:i===1?'press':i===4?'harmonic':'off',fret:i===1?5:7}));GlobalCapo.apply();ChordLib.syncExternalChord({chord:'F#maj7',autoSwitchTab:true});});
 for(const [width,height] of [[375,667],[390,844],[468,841],[844,390],[820,1180],[1440,900]]){
  await p.setViewportSize({width,height});await p.waitForTimeout(380);
  const layout=await p.evaluate(()=>{
   const box=s=>{const r=document.querySelector(s)?.getBoundingClientRect();return r&&[r.y,r.bottom,r.width].map(Math.round)};
   return {area:box('#chord-svg-area'),svg:box('#chord-svg-area svg'),note:box('#chord-svg-area .capo-voicing-notes'),nav:box('.chord-nav'),bar:box('nav'),scroll:[...document.querySelectorAll('main,#page-chord,#chord-lookup-page')].map(e=>[e.id,e.clientHeight,e.scrollHeight,getComputedStyle(e).overflowY])};
  });console.log(width,JSON.stringify(layout));
  if(process.env.SHOTS)await p.screenshot({path:path.join(process.env.SHOTS,`chord-${width}.png`)});
  if(!process.env.REPORT_ONLY){assert(layout.svg&&layout.note);assert(layout.svg[1]<=layout.note[0]+1&&layout.note[1]<=layout.nav[0]+1);}
 }
 console.log(errors);assert.deepEqual(errors,[]);
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1});

