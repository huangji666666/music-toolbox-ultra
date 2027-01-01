// Run against the built single file or pass a URL served from the release directory.
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require('playwright');
const {version}=require('../version.json');
const {samples}=require('../licenses/percussion-sources.json');
const root=resolve(__dirname,'..');
const target=process.argv[2]||pathToFileURL(resolve(root,'Music-Toolbox-Ultra-v'+version+'-Standalone.html')).href;
const roles=['kick','snare','hat','clap','openhat','bass','rim','crash'];
const kits=['cedar','brush','pulse'];
const sounds=kit=>roles.map(role=>'drum_'+kit+'_'+role);

function checkSamples(){
  const waves=[];
  let bytes=0,latest=0;
  assert.deepEqual(samples.map(s=>s.id),kits.flatMap(sounds));
  for(const s of samples){
    const b=readFileSync(resolve(root,s.file));
    assert.equal(b.readUInt16LE(20),1);
    assert.equal(b.readUInt16LE(22),1);
    assert.equal(b.readUInt16LE(34),16);
    assert.equal(b.readUInt32LE(24),s.sampleRate);
    assert.equal(b.length,b.readUInt32LE(40)+44);
    assert.equal(b.readInt16LE(44),0);
    assert.equal(b.readInt16LE(b.length-2),0);
    const pcm=Array.from({length:(b.length-44)/2},(_,i)=>b.readInt16LE(44+2*i)/32768);
    const peak=Math.max(...pcm.map(Math.abs)),onset=pcm.findIndex(v=>Math.abs(v)>=peak*.05)*1000/s.sampleRate;
    assert(peak>0&&peak<=.87&&onset<=.3,s.id+' attack or peak');
    let energy=0,loudest=0;
    const windowSize=Math.round(s.sampleRate*.05);
    for(let i=0;i<pcm.length;i++){
      energy+=pcm[i]**2;
      if(i>=windowSize)energy-=pcm[i-windowSize]**2;
      loudest=Math.max(loudest,energy/windowSize);
    }
    assert(loudest>.13**2&&loudest<.27**2,s.id+' 50 ms RMS');
    assert(!waves.some(w=>w.equals(b)),s.id+' duplicated');
    waves.push(b);bytes+=b.length;latest=Math.max(latest,onset);
  }
  assert(bytes<=320000,'percussion PCM budget');
  console.log(waves.length,'one-shots,',bytes,'bytes, latest 5% attack',latest,'ms');
}

async function exercise(page){
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(7500);
  async function enter(){
    await page.goto(target);
    await page.waitForFunction(()=>document.documentElement.dataset.coreReady==='true');await page.locator('.tuner-svg').click();
    await page.waitForSelector('#start-mask',{state:'hidden'});
    await page.click('nav [data-page=metro]');
  }
  await enter();
  assert.deepEqual(await page.evaluate(()=>Object.keys(METRO_KITS).slice(0,2)),['studio','drum_t06']);
  assert.equal(await page.inputValue('#metro-kit-select'),'studio');
  assert.deepEqual(await page.evaluate(()=>[Metro.slots.accent,Metro.slots.beat]),['accent_cc0_02','elec_tick']);
  for(const kit of kits){
    await page.selectOption('#metro-kit-select','drum_'+kit);
    const ids=sounds(kit);
    await page.waitForFunction(id=>AudioEngine.sampleBuffers.has(id),ids[0]);
    assert.deepEqual(await page.evaluate(()=>[Metro.slots.accent,Metro.slots.beat,Metro.slots.subdivision,Metro.slots.swing,...Metro.trackSounds]),
      [ids[0],ids[6],ids[2],ids[4],...ids.slice(0,4)]);
  }
  await page.click('#metro-sound-editor-btn');
  await page.click('[data-sound-slot=accent]');
  await page.locator('#metro-sound-dialog details').filter({hasText:'原木敲击'}).locator('summary').click();
  await page.click('#metro-sound-dialog [data-preview=drum_cedar_crash]');
  await page.waitForFunction(()=>AudioEngine.sampleBuffers.has('drum_cedar_crash'));
  assert.equal(await page.evaluate(()=>Metro.slots.accent),'drum_pulse_kick');
  await page.click('#metro-sound-dialog [data-close]');
  await page.click('#metro-tab-drum');
  const kitSelect='select[aria-label="鼓组音色"]';
  assert.equal(await page.inputValue(kitSelect),'t06');
  await page.evaluate(()=>{
    const w=DrumWorkshop;
    w.track(0,'locked',true);
    w.settings();
    const input=document.getElementById('drum-save-name');
    input.value='old';w.saveNamed();input.closest('dialog').close();
  });
  await page.selectOption(kitSelect,'brush');
  assert(await page.evaluate(()=>JSON.stringify(DrumWorkshop.state.tracks[0])===JSON.stringify(DrumWorkshop.saved.old.tracks[0])));
  await page.evaluate(()=>DrumWorkshop.track(0,'locked',false));
  for(const kit of kits){
    await page.selectOption(kitSelect,kit);
    const style=page.locator('select[aria-label="节奏风格"]');
    assert.equal(await style.inputValue(),'trap_basic');
    assert.equal(await style.locator('optgroup').count(),2);
    assert.equal(await style.locator('option').count(),28);
    assert.match(await style.locator('option:checked').textContent(),/^T06/);
    const trackIds=await page.evaluate(async()=>{
      const w=DrumWorkshop;
      await w.prepareSounds(w.state.tracks);
      if(!w.validState(w.state))throw Error('invalid drum state');
      return w.state.tracks.map(t=>AudioEngine.sampleBuffers.has(t.sound)&&t.sound);
    });
    assert.deepEqual(trackIds,sounds(kit));
  }
  await page.locator('.drum-track-title button').first().click();
  await page.click('dialog[open] [data-picker]');
  await page.locator('#drum-picker details').filter({hasText:'爵士鼓刷'}).locator('summary').click();
  await page.click('#drum-picker [data-sound=drum_brush_kick]');
  await page.click('#drum-picker [data-close]');
  await page.evaluate(()=>{
    const w=DrumWorkshop;
    w.settings();
    const input=document.getElementById('drum-save-name');
    input.value='mix';w.saveNamed();input.closest('dialog').close();
    w.loadNamed('old');
  });
  await enter();
  assert.equal(await page.inputValue('#metro-kit-select'),'drum_pulse');
  await page.click('#metro-tab-drum');
  assert.equal(await page.inputValue(kitSelect),'t06');
  await page.selectOption('select[aria-label="读取节奏编排作品"]','mix');
  assert.equal(await page.inputValue(kitSelect),'pulse');
  assert.deepEqual(await page.evaluate(()=>DrumWorkshop.state.tracks.map(t=>t.sound)),['drum_brush_kick',...sounds('pulse').slice(1)]);
  await page.click('#drum-play');
  await page.waitForFunction(()=>DrumWorkshop.playing&&DrumWorkshop.sources.size>0);
  await page.click('#drum-play');
  assert.deepEqual(errors,[]);
  console.log('PASS defaults, presets, previews, locked tracks, saved mix, playback');
}

(async()=>{
  checkSamples();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try{
    await exercise(await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block'}));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
