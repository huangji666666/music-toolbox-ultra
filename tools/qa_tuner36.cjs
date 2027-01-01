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
 await p.goto(entry);
 const tests=await p.evaluate(()=>{
   const results=[];
   let seed=123456;
   for(const sr of [44100,48000,96000,192000]){
     const a=AudioEngine;
     a.ctx=new OfflineAudioContext(1,16384,sr);a.analyser=a.ctx.createAnalyser();a.setBufferQuality('high');
     const {timeBuf:b}=a;
     for(const mode of ['hybrid','yin']){
       TunerAssist.active=mode;
       const r={sr,mode,notes:0,noise:0,octaves:0,third:0,glides:0,errors:[]};
       function signal(m,strong=false,phase=0,cents=0){
         const hz=440*2**((m-69+cents/100)/12);
         for(let i=0;i<b.length;i++){
           const x=phase+2*Math.PI*hz*i/sr;
           b[i]=strong===3?.04*Math.sin(x)+.4*Math.sin(3*x)+.04*Math.sin(4*x):strong?.04*Math.sin(x)+.4*Math.sin(2*x)+.04*Math.sin(3*x):.2*Math.sin(x);
         }
         const v=a.detectPitch(sr,26,4500),err=1200*Math.log2(v.freq/hz);
         if(v.valid&&Math.abs(err)<5)return 1;
         if(r.errors.length<4)r.errors.push([m,v.freq,err]);return 0;
       }
       for(let m=21;m<=108;m++)r.notes+=signal(m);
       for(let j=0;j<20;j++){
         for(let i=0;i<b.length;i++)b[i]=((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296-.5)*.25;
         if(a.detectPitch(sr,26,4500).valid)r.noise++;
       }
       for(let m of [40,45,50,55,59,64])for(let j=0;j<5;j++){r.octaves+=signal(m,true,j);r.third+=signal(m,3,j);}
       for(const hz of [82.4,110,220,440,880])for(const dir of [-1,1]){
         for(let i=0;i<b.length;i++){
           const t=(i-b.length)/sr;
           b[i]=.2*Math.sin(2*Math.PI*hz*(t+dir*.15*t*t));
         }
         const result=a.detectPitch(sr,26,4500);
         if(result.valid&&Math.abs(1200*Math.log2(result.freq/hz))<15)r.glides++;
       }
       results.push(r);
     }
   }
   return results;
 });
 console.table(tests.map(({errors,...v})=>v));
 for(const r of tests)if(r.errors.length)console.log(r.sr,r.mode,r.errors);
 if(!process.env.REPORT_ONLY)assert(tests.every(r=>r.notes===88&&r.noise===0&&r.octaves===30&&r.third===30&&r.glides===10));
 const intro=await p.evaluate(async()=>{
    const a=AudioEngine,sr=48000;
    a.ctx=new OfflineAudioContext(1,sr*4,sr);a.analyser=a.ctx.createAnalyser();a.setBufferQuality('high');
    a.masterGainNode=a.ctx.createGain();a.masterGainNode.connect(a.ctx.destination);a.playIntro();
    const data=(await a.ctx.startRendering()).getChannelData(0),rows=[];
    for(const mode of ['hybrid','yin'])for(const f of [0,82.407,110,196]){
      TunerAssist.active=mode;
      const row=[];
      for(const t of [.1,.25,.45,.6,.8,1,1.25,1.6,2.1]){
        const end=Math.round(t*sr);a.introEndsAt=a.ctx.currentTime+3.22-t;
        for(let i=0;i<a.timeBuf.length;i++)a.timeBuf[i]=.2*data[end-a.timeBuf.length+i]+.07*Math.sin(2*Math.PI*i*f/sr);
        const y=a.detectPitch(sr,26,4500);
        row.push(y.valid&&y.rms>=.006&&!a.isIntroEcho(y.freq)?Math.round(y.freq):0);
      }
      rows.push([mode,f,...row]);
    }return rows;
 });console.log('opening sound mix',intro);
 for(const [mode,hz,...values] of intro){
   if(!hz){assert(values.every(f=>f===0));continue;}
   // No wrong notes. The full start and end must be detected. A single low-confidence
   // dropout at the loudest point is covered by the 520 ms display hold.
   assert(values.every(f=>!f||Math.abs(f-hz)<2));
   assert(values[0]&&values.at(-1)&&values.filter(Boolean).length>=8);
   if(hz===110)assert(values.every(f=>f===110));
 }
 if(process.env.DSP_ONLY)return;
 await p.reload();
 await p.evaluate(()=>{
  window.timing={};document.querySelector('#tuner-mic-retry').addEventListener('click',()=>timing.start=performance.now(),true);
  navigator.mediaDevices.getUserMedia=()=>new Promise(resolve=>{
    timing.request=performance.now()-timing.start;
    const a=AudioEngine.ctx,d=a.createMediaStreamDestination(),o=a.createOscillator(),g=a.createGain();
    o.connect(g).connect(d);g.gain.value=0;o.start();window.tone=o;window.gain=g.gain;window.micBus=d;window.grant=()=>resolve(d.stream);
  });
 });
 await p.waitForSelector('#start-mask',{state:'hidden'});await p.waitForFunction(()=>document.documentElement.dataset.coreReady==='true');await p.locator('#tuner-mic-retry').click();await p.waitForFunction(()=>window.grant);
 const reference=p.locator('#a4-box summary');
 const note=p.locator('#note-display'), before=await note.boundingBox();
 await reference.click();
 assert.deepEqual(await note.boundingBox(),before);
 await p.locator('#page-tuner [onclick*="adjustA4(1)"]').click();
 assert.equal(await p.locator('#a4-reference').textContent(),'441');
 await p.locator('.tuner-svg').click();
 assert.equal(await p.locator('#a4-box').evaluate(el=>el.open),false);
 const saved=await p.evaluate(()=>JSON.parse(localStorage.getItem('protuner_app')||'{}').a4);
 console.log('permission pending, saved A4',saved);
 await p.evaluate(()=>{Tuner.setA4(440);grant()});await p.waitForFunction(()=>AudioEngine.micStream?.active);
 const readings=await p.evaluate(async()=>{
   const a=AudioEngine,ctx=a.ctx,rows=[],sample=a.samplePitch.bind(a);
   let target,first;
   a.samplePitch=(...args)=>{const r=sample(...args);if(!first&&r?.valid&&Math.abs(r.freq-target)<1)first=ctx.currentTime;return r};
   for(let n=0;n<5;n++)for(const [midi,string] of [[40,0],[45,1]]){
     target=440*2**((midi-69)/12);first=null;let t=ctx.currentTime;
     tone.frequency.value=target;gain.value=.24;
     const row={midi};
     while(ctx.currentTime-t<1.6){
       await new Promise(requestAnimationFrame);
       if(!row.text&&Math.abs(Tuner.displayFreq-target)<1)row.text=Math.round((ctx.currentTime-t)*1000);
       if(row.text&&Tuner.confirmedStringIdx===string){row.head=Math.round((ctx.currentTime-t)*1000);break;}
     }
     row.detect=first&&Math.round((first-t)*1000);rows.push(row);
     await new Promise(r=>setTimeout(r,180));
   }
   tone.frequency.value=110*2**(25/1200);
   await new Promise(r=>setTimeout(r,1350));
   const angle=parseFloat(document.getElementById('gauge-needle').style.transform.slice(7));
   const cents=Tuner.displayCents;
   tone.frequency.value=midiToFreq(38,440);await new Promise(r=>setTimeout(r,1100));
   const d2={name:Tuner.displayNote,midi:Tuner.displayMidi,cents:Tuner.displayCents,tuned:Tuner.isTuned,angle:Tuner.needleAngle,nearest:Tuner.confirmedStringIdx,hint:document.querySelector('#tuner-smart-hint').textContent};
   tone.frequency.value=440;await new Promise(r=>setTimeout(r,1200));
   const firstButton=document.querySelector('#strings-container button');await new Promise(r=>setTimeout(r,500));
   return {timing,rows,angle,cents,d2,stable:firstButton===document.querySelector('#strings-container button'),advice:TunerAssist.analyze(20),tuned:Tuner.isTuned,stringDiff:TunerAssist.analyze(freqToMidi(Tuner.displayFreq,Tuner.a4)).diff};
 });
 console.log(JSON.stringify(readings));
 const {d2}=readings;
 assert.equal(d2.midi,38);assert.equal(d2.name,'D');assert(d2.tuned&&Math.abs(d2.cents)<1&&Math.abs(d2.angle)<2);
 assert.equal(d2.nearest,0);assert.match(d2.hint,/第 6 弦 E2.*偏低 200 音分/);assert.deepEqual(errors,[]);
 if(!process.env.REPORT_ONLY){assert.equal(saved,441);assert(readings.rows.every(r=>r.text&&r.head&&r.detect));assert(Math.abs(readings.angle-45)<1);assert(Math.abs(readings.cents-25)<1);assert(readings.stable&&readings.tuned&&Math.abs(readings.stringDiff-500)<1);assert(!/需拧/.test(readings.advice.action));}
 await p.evaluate(()=>{gain.value=0});await p.waitForFunction(()=>Tuner.displayFreq===0,null,{timeout:2500});
 // A loud, nonperiodic slide must not hide a quieter first string at fret 12.
 await p.evaluate(()=>{
   GlobalCapo.setMode('full','tuner');GlobalCapo.setFret(12);
   const ctx=AudioEngine.ctx,src=ctx.createBufferSource();
   src.buffer=ctx.createBuffer(1,ctx.sampleRate,ctx.sampleRate);
   const data=src.buffer.getChannelData(0);
   let seed=123456;
   for(let i=0;i<data.length;i++)data[i]=((seed=Math.imul(seed,1664525)+1013904223>>>0)/2147483648-1)*.16;
   src.loop=true;src.connect(micBus);src.start();window.slide=src;
 });
 await p.waitForFunction(()=>Tuner.noiseFloor>.018,null,{timeout:2000});
 assert.equal(await p.evaluate(()=>Tuner.displayFreq),0);
 await p.evaluate(()=>{slide.stop();tone.frequency.value=midiToFreq(75.8,440);gain.value=.014});
 await p.waitForFunction(()=>Tuner.displayMidi===76&&Tuner.confirmedStringIdx===5&&Tuner.needleAngle<-30&&Math.abs(Tuner.displayCents+20)<.5,null,{timeout:1800});
 assert.match(await p.locator('#tuner-smart-hint').textContent(),/第 1 弦 E5.*偏低 20 音分/);
 await p.evaluate(()=>{tone.frequency.value=midiToFreq(76.2,440)});
 await p.waitForFunction(()=>Tuner.displayMidi===76&&Tuner.needleAngle>30&&Math.abs(Tuner.displayCents-20)<.5,null,{timeout:1800});
 await p.evaluate(()=>Settings.setTunerGate(30));
 await p.waitForFunction(()=>Tuner.displayFreq===0,null,{timeout:2500});
 await p.evaluate(()=>{gain.value=0;Settings.setTunerGate(6);GlobalCapo.setMode('none','tuner')});
 console.log('PASS post-slide E5 at fret 12, needle at -20 and +20 cents, manual gate');
 await p.evaluate(()=>{tone.frequency.value=196;gain.value=.23});await p.waitForFunction(()=>Math.abs(Tuner.displayFreq-196)<1,null,{timeout:1500});
 await p.evaluate(()=>{App.goPage('metro')});assert(await p.evaluate(()=>!AudioEngine.micStream&&Tuner.animId===null&&!Tuner.displayFreq));
 await p.evaluate(()=>{
   window.grant=null;
   // The synthetic input does not update the browser's permission store.
   Object.defineProperty(navigator,'permissions',{value:{query:async({name})=>({state:name==='microphone'?'granted':'prompt'})}});
   App.goPage('tuner');
 });
 await p.waitForFunction(()=>window.grant);
 await p.evaluate(()=>grant());
 await p.waitForFunction(()=>Tuner.animId&&AudioEngine.micStream?.active);
 console.log('PASS silence recovery, stop on navigation, restart after grant');assert.deepEqual(errors,[]);
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1});

