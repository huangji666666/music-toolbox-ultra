// Run from a development machine with Playwright installed. Pass a standalone HTML as argv[2] to check the release artifact.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {pathToFileURL,fileURLToPath} from 'node:url';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {readFile} from 'node:fs/promises';
const require=createRequire(import.meta.url);
const root=fileURLToPath(new URL('../',import.meta.url));
let pw;
try{pw=require('playwright')}catch{pw=require(path.join(os.homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'))}
const engine=process.argv[3]||'chromium';
const browser=await pw[engine].launch({executablePath:process.env.PW_EXECUTABLE||undefined});
const server=http.createServer(async(req,res)=>{
  const file=path.resolve(root,'.'+new URL(req.url,'http://localhost').pathname);
  if(!file.startsWith(root))return res.writeHead(404).end();
  try{const data=await readFile(file);res.writeHead(200,{'Content-Type':({'.js':'text/javascript','.css':'text/css','.html':'text/html','.wav':'audio/wav'})[path.extname(file)]||'application/octet-stream'}).end(data)}catch{res.writeHead(404).end()}
});
try{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const page=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block'});
  page.setDefaultTimeout(7500);
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(process.argv[2]&&process.argv[2]!=='-'?pathToFileURL(path.resolve(process.argv[2])).href:`http://127.0.0.1:${server.address().port}/index.html`);
  assert(await page.evaluate(()=>!!(window.AudioContext||window.webkitAudioContext)),`${engine} 没有 Web Audio，无法验证真实音频`);
  await page.waitForFunction(()=>document.documentElement.dataset.coreReady==='true');await page.locator('.tuner-svg').click();await page.waitForSelector('#start-mask',{state:'hidden'});await page.click('nav [data-page=metro]');
  const checks=await page.evaluate(async()=>{
    const m=Metro,w=DrumWorkshop,a=AudioEngine,stats={},errors=[];
    const check=(ok,note)=>{if(!ok)errors.push(note)};
    const play=a.playClick,main=a.playMetronomeBeat,trigger=w.trigger,schedule=m._scheduler,run=m._runRamp,render=w.render,persist=w.persist;
    const sigs=['2/2','2/4','3/4','4/4','5/4','6/4','7/4','3/8','5/8','6/8','7/8','8/8','9/8','10/8','11/8','12/8','13/8'];
    try{
      const calls=[];
      a.playClick=(at,accent,sound,level)=>calls.push({at,accent,sound,level});
      a.playMetronomeBeat=(at,accent,base,sound,level)=>calls.push({at,accent,sound,level});
      w.trigger=(e,at)=>calls.push({at,row:e.row,sound:e.sound,level:e.volume});
      m._scheduler=m._runRamp=w.render=w.persist=()=>{};
      function bar(ramp=false,bars=1){calls.length=0;m._visualEvents.length=0;for(let k=0;k<m.ts*bars;k++)m[ramp?'_rampScheduleBeat':'_scheduleBeat'](k%m.ts,k*.5);return calls.slice()}
      m.setBpm(120);m.ramp.current=120;m.swingEnabled=false;m.sub=1;
      for(const sig of sigs){
        const [num,den]=sig.split('/').map(Number);
        w.state={...w.defaultState(),signature:sig,bpm:120,bars:1};w.generate(true,false);
        w.saved.test=w.state;w.useAsMetronome('test');
        check(m.signature===sig&&m.ts===num&&document.getElementById('metro-ts-select').value===sig,`选择${sig}`);
        const expected=w.events();stats[sig]=expected.length;
        for(const ramp of [false,true]){
          if(ramp){m.openRamp();await m.toggleRamp()}else await m.start();
          const got=bar(ramp,2);
          const ok=got.length===2*expected.length&&got.every((e,i)=>{const note=expected[i%expected.length];return note.row===e.row&&note.sound===e.sound&&Math.abs(e.at-(note.t*den/8+Math.floor(i/expected.length)*num*.5))<1e-6&&Math.abs(e.level-note.volume)<1e-6});
          check(ok,`${sig} ${ramp?'渐速':'普通'} 两小节 ${got.length}/${expected.length*2}`);
          if(ramp)m.closeRamp();else m.stop();
        }
      }
      w.useAsMetronome('');m.setTs('4/4');m.accentMode='meter';m.beatVoiceMode='dynamics';m.accentProfile='custom';m.customAccent.fill(0);m.customAccent[15]=3;
      for(const ramp of [false,true]){const got=bar(ramp);check(got.length===1&&got[0].at===1.875,`自定义末格 ${ramp}`);check(m._visualEvents[3].hits?.some(h=>h.at===1.875),`末格可视化时刻 ${ramp}`)}
      m.accentProfile='twoFour';
      for(const mode of ['kit','dynamics','hand']){
        m.beatVoiceMode=mode;m.updateAccentGuide();
        for(const ramp of [false,true]){
          const got=bar(ramp),levels=m._visualEvents.map(x=>x.level);
          check(got[0].level<got.find(h=>h.at===.5)?.level&&got[0].level<got.find(h=>h.at===1.5)?.level,`二四拍音频 ${mode} ${ramp}`);
          check(levels[1]>levels[0]&&levels[3]>levels[2]&&levels[1]===levels[3],`二四拍视觉 ${mode} ${ramp}`);
        }
      }
      m.beatVoiceMode='dynamics';m.accentProfile='meter';m.updateAccentGuide();
      check(/强\s*·\s*弱\s*·\s*次强\s*·\s*弱/.test(document.querySelector('#metro-accent-guide').innerText),'4/4 强弱说明');
      m.sub=2;m.swingEnabled=true;m.swing=2/3;const regular=bar(),ramped=bar(true);
      check(regular.length===8&&Math.abs(regular[1].at-1/3)<1e-7&&JSON.stringify(regular)===JSON.stringify(ramped),'Swing 细分时序');
      m.setBeatVoiceMode('handflat');
      const clap=bar(true);
      check(clap.length===8&&clap.every(h=>h.level===.48&&h.sound==='accent_cc0_17')&&document.querySelector('#metro-voice-mode select').value==='handflat','手拍音色、力度和选择器一致');
      m.sub=1;m.swingEnabled=false;m.setBeatVoiceMode('kit');m.accentProfile='blend';
      m.setGridResolution('16');m.customMode=true;
      for(const row of m.custom.pattern)row.fill(false);
      for(let i=0;i<4;i++)m.custom.pattern[i][4*i+3]={subdivision:['single','triplet','sextuplet','single'][i],velocity:'accent'};
      const custom=bar(),customRamp=bar(true);
      check(custom.length===11&&custom[0].at===.375&&custom.at(-1).at===1.875&&JSON.stringify(custom)===JSON.stringify(customRamp),'四轨末格和三连／六连');
      m.customMode=false;
      w.state={...w.defaultState(),signature:'3/8',swing:.4,bars:1};
      for(const t of w.state.tracks)t.notes=[{t:1.25,d:.25,n:1,v:127,manual:true}];
      w.state.tracks[0].solo=w.state.tracks[1].solo=w.state.tracks[0].mute=true;
      w.state.tracks[1].volume=.5;
      const eighths=w.events();
      check(eighths.length===1&&eighths[0].row===1&&eighths[0].volume===.5&&Math.abs(eighths[0].t-1.35)<1e-9,'八分主拍 Swing、独奏与静音');
      let matrix=0;
      for(const signature of sigs)for(const style of Object.keys(w.styleCatalog))for(let variant=0;variant<8;variant++)for(const bars of [1,8,32]){
        w.state={...w.defaultState(),signature,style,variant,bars,swing:.45};w.generate(true,false);
        const plan=w.preparePlayback(w.state),[num,den]=signature.split('/').map(Number);
        const all=plan.beats.flat();
        const valid=w.validState(w.state)&&plan.beats.length===num*bars&&all.length===plan.events.length&&
          all.every((e,i)=>e===plan.events[i]&&e.t>=0&&e.t<bars*num*4/den&&Number.isFinite(e.volume))&&
          plan.beats.every((notes,k)=>notes.every(n=>Math.floor(n.t*den/4)===k))&&
          plan.levels.every(bar=>bar.some(v=>v>0));
        if(!valid)throw Error(`作品 ${signature} ${style} ${variant} ${bars} 小节`);
        matrix++;
      }
      stats.matrix=matrix;
    }finally{Object.assign(a,{playClick:play,playMetronomeBeat:main});Object.assign(m,{_scheduler:schedule,_runRamp:run});Object.assign(w,{trigger,render,persist})}
    return {errors,stats};
  });
  console.log(checks);assert.deepEqual(checks.errors,[]);
  await page.click('.metro-ramp-open');await page.click('#ramp-start-button');await page.waitForFunction(()=>Metro.ramp.running);
  await page.click('.metro-ramp-open');await page.click('#page-title');assert(await page.evaluate(()=>Metro.ramp.running&&!document.getElementById('metro-ramp-modal')));
  await page.click('#metro-visual-open');await page.selectOption('#metro-visual-panel [data-style]','chart');
  await page.waitForFunction(()=>document.querySelector('.metro-visual-stage').dataset.pulse!=='');
  await page.click('#metro-visual-panel [data-close]');await page.click('nav [data-page=ear]');
  assert(await page.evaluate(()=>Metro.ramp.started&&!Metro.ramp.running&&!Metro.playing&&!Metro.ramp.timer&&!DrumWorkshop.playing));
  await page.click('nav [data-page=metro]');await page.click('#play-btn');await page.waitForFunction(()=>Metro.ramp.running);await page.click('#play-btn');
  await page.click('.metro-ramp-open');await page.click('.ramp-confirm');
  assert(await page.evaluate(()=>!Metro.playing&&!Metro.ramp.started&&Metro.bpm===120&&!document.querySelector('#metro-ramp-modal')));
  const late=await page.evaluate(async()=>{
    const prep=Metro._prepareCurrentSounds;let release;
    try{
      for(const ramp of [false,true]){
        App.goPage('metro');if(ramp)Metro.openRamp();
        Metro._prepareCurrentSounds=()=>new Promise(resolve=>release=resolve);
        const pending=ramp?Metro.toggleRamp():Metro.start();App.goPage('ear');release();await pending;
        if(Metro.playing||Metro._starting||Metro.ramp.running||Metro.ramp.timer||document.querySelector('#metro-ramp-modal'))return true;
      }
      return false;
    }finally{Metro._prepareCurrentSounds=prep}
  });
  assert.equal(late,false);
  const stopped=await page.evaluate(async()=>{
    App.goPage('metro');Metro.setBpm(30);Metro.setSub(4);await Metro.start();
    const scheduled=[...Metro._sources];
    const ended=scheduled.map(source=>new Promise(resolve=>source.addEventListener('ended',()=>resolve(true),{once:true})));
    App.goPage('ear');
    const count=await Promise.race([Promise.all(ended).then(a=>a.length),new Promise(resolve=>setTimeout(()=>resolve(-1),750))]);
    return count>=4&&count===scheduled.length&&!Metro._sources.size&&!Metro._visualEvents.length;
  });
  assert(stopped,'停止时取消所有远期细分');
  assert.deepEqual(errors,[]);console.log('PASS',engine,'普通/渐速 17 拍号、16 格网格、重音、Swing、真实音频与切页');
}finally{await browser.close();server.close()}
