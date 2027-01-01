const {chromium}=require('playwright');
const {pathToFileURL}=require('node:url');
const path=require('node:path');
const assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
 try{
 const p=await browser.newPage({viewport:{width:375,height:667}});const errors=[];
 p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(5000);
 await p.addInitScript(()=>{navigator.mediaDevices.getUserMedia=async()=>{throw new DOMException('test','NotAllowedError')}});
 const start=async()=>{await p.goto(pathToFileURL(path.resolve(process.argv[2]||'index.html')).href);await p.waitForSelector('#start-mask',{state:'hidden'});await p.waitForFunction(()=>document.documentElement.dataset.coreReady==='true');await p.locator('.tuner-svg').click();await p.waitForFunction(()=>document.documentElement.dataset.coreReady==='true')};
 await start();
 const id=await p.evaluate(()=>{
   Settings.setTunerGate(9);Settings.setPracticeGate(13);Settings.setReverb(24);Settings.setReverbType('hall');Settings.setReverbDecay(3.2);Tuner.setA4(460);
   const a=CustomTuningLibrary.create('Open Db',['Db2','Ab2','Db3','F3','Ab3','Db4']);
   CustomTuningEditor.applySaved(a.id,'chord');CustomTuningEditor.applySaved(a.id,'instrument');CustomTuningEditor.openRenameModal(a.id);return a.id;
 });
 await p.locator('#custom-tuning-rename-input').fill('我的 Db');await p.locator('#ctr-save').click();await start();
 const settings=await p.evaluate(()=>[Tuner.a4,Tuner.gateThreshold,...['practice-gate','reverb','reverb-type','reverb-decay'].map(k=>document.getElementById('set-'+k).value),...[Tuner,ChordLib,ChordExplore,InstrumentPage].map(o=>o.customTuningName)]);
 console.log('restored',settings);assert.deepEqual(settings,[450,.009,'13','24','hall','3.2',...Array(4).fill('我的 Db')]);
 await p.evaluate(id=>CustomTuningEditor.deleteSaved(id),id);await p.locator('#ctd-confirm').click();await start();assert(!await p.evaluate(id=>CustomTuningLibrary.get(id),id));
 const circle=await p.evaluate(()=>{
  App.goPage('chord');ChordLib.setTuning('8-String');GlobalCapo.mode='spider';GlobalCapo.setSpiderMode(7,'press');GlobalCapo.setSpiderFret(7,4);
  ChordLib.setTuning('Standard');ChordLib.setTuning('8-String');const fret=ChordLib.spider[7].fret;
  GlobalCapo.setMode('none');ChordLib.setTuning('Standard');ChordLib.syncExternalChord({chord:'C/E',targetFret:5});
  const before=ChordLib.voicings;CirclePage.selectedKey=4;CirclePage.selectedMinor=false;CirclePage.queueHarmony(true);
  CirclePage.selectedKey=1;CirclePage.selectedMinor=true;CirclePage.queueHarmony(true);
  return {fret,kept:before===ChordLib.voicings,names:ChordExplore.arrangement.map(x=>x.name),diatonic:MusicTheory.getDiatonicChords(6,'Major').map(ch=>ch.notes)};
 });console.log('circle',circle);assert.equal(circle.fret,4);assert(circle.kept);assert.deepEqual(circle.names,['F♯m7','B7','Emaj7','D♯m7♭5','G♯7','C♯m']);assert.deepEqual(circle.diatonic[4],['C♯','E♯','G♯','B']);
 await p.evaluate(()=>{App.goPage('instrument');InstrumentPage.setInstrument('guitar');InstrumentPage.setToneMode('expressive');FretTrainer.open('read');});
 for(const instrument of ['bass','ukulele','guitar','piano']){
  await p.selectOption('#instrument-type',instrument);assert.equal(await p.getAttribute('#page-instrument','data-tab'),'game');
 }
 await p.evaluate(()=>FretTrainer.open('read'));
 const piano=await p.evaluate(async()=>{
   const stage=document.querySelector('#instrument-stage');const range=[];
   for(const side of [0,1]){
    stage.scrollLeft=side*stage.scrollWidth;await new Promise(r=>setTimeout(r,140));
    const ids=[];for(let i=0;i<50;i++){
     document.querySelector('#fret-game [data-next]').click();const key=stage.querySelector('.piano-key.game-anchor');
     const b=key.getBoundingClientRect(),r=stage.getBoundingClientRect();if(b.left+b.width/2<r.left||b.left+b.width/2>r.right||key.textContent||key.getAttribute('aria-label')!=='琴键')throw Error('invisible or labelled question');ids.push(+key.dataset.midi);
    }range.push([stage.scrollLeft,Math.min(...ids),Math.max(...ids)]);
   }return range;
 });console.log('piano bounds',piano);assert(piano[1][0]>0&&piano[1][1]>piano[0][1]);
 await p.evaluate(()=>document.querySelector('.board-answers button').click());assert(await p.evaluate(()=>[...document.querySelectorAll('.piano-key')].some(el=>el.textContent)));
 await p.locator('[data-board-tab=train]').click();await p.keyboard.press('Escape');await p.selectOption('#instrument-type','guitar');
 const shapes=await p.evaluate(()=>{
   if(InstrumentPage.toneMode!=='expressive')throw Error('lost tone preference');
   const out=[];for(const id of ['C','A','G','E','D']){
     CagedLab.shape=id;CagedLab.root=0;CagedLab.layer='chord';CagedLab.open();
     out.push([...document.querySelectorAll('#instrument-stage .virtual-note-hit[data-degree]:not([data-degree=""])')].map(n=>(noteToMidi(InstrumentPage.getTuning()[+n.dataset.string])+(+n.dataset.fret))%12));
   }return out;
 });console.log('CAGED',shapes);assert(shapes.every(shape=>new Set(shape).size===3&&shape.every(pc=>[0,4,7].includes(pc))));
 await p.evaluate(()=>{document.querySelector('#caged-board-controls [data-close]').click();InstrumentPage.setInstrument('bass');InstrumentPage.openStudy('scale','dorian',0);window.demoNotes=[];InstrumentPage.playInstrumentNote=m=>demoNotes.push(m);document.querySelector('#instrument-study-panel [data-demo]').click()});
 await p.waitForFunction(()=>demoNotes.length>=3);assert.deepEqual(await p.evaluate(()=>demoNotes.map(n=>n%12).slice(0,3)),[0,2,3]);
 await p.evaluate(()=>{App.goPage('settings');App.goPage('instrument')});const after=await p.evaluate(()=>demoNotes.length);await p.waitForTimeout(550);assert.equal(await p.evaluate(()=>demoNotes.length),after);
 await p.evaluate(()=>{App.goPage('metro');Metro.setBpm(288)});
 for(const width of [320,360,375,390,430,768]){
  await p.setViewportSize({width,height:760});await p.waitForTimeout(150);
  const r=await p.evaluate(()=>[...document.querySelectorAll('.metro-hero .bpm-wrapper,.metro-hero .bpm-step,.metro-hero .bpm-val')].map(e=>{const r=e.getBoundingClientRect();return [r.left,r.right,e.clientWidth,e.scrollWidth]}));
  console.log('BPM',width,r);assert(r[0][0]<=r[1][0]&&r[3][1]<=r[0][1]&&r[2][3]<=r[2][2]+1);
 }
 assert.deepEqual(errors,[]);console.log('PASS');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
