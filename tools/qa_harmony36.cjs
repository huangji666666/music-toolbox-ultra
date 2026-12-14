// Run with Playwright available via NODE_PATH. First argument can point to a baseline index or the release standalone file.
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const target = process.argv[2] || path.resolve(__dirname, '../index.html');
const benchOnly = process.argv.includes('--bench-only');

(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH || undefined});
  try {
    const page = await browser.newPage({viewport:{width:375,height:667}});
    const errors = [];
    page.on('pageerror', e=>errors.push(String(e)));
    await page.goto(pathToFileURL(target).href);
    await page.evaluate(()=>ChordLib.syncExternalChord({chord:'C',autoSwitchTab:true}));
    const times = await page.evaluate(() => {
      const l = ChordLib, types = ['C','Am9','C13'], rows = [];
      const run = chord=>l.syncExternalChord({chord,targetFret:5,autoSwitchTab:true});
      for(const tuning of ['Standard','DADGAD','8-String']) {
        l.setTuning(tuning);
        if (l.tuningName !== tuning) throw Error(tuning);
        const measure = chord => {
          const t = performance.now(), v = run(chord);
          if (v.voicingCount !== 60 || v.matchedFret !== 5) throw Error(JSON.stringify(v));
          return +(performance.now()-t).toFixed(2);
        };
        types.forEach(measure);
        const groups = Object.fromEntries(types.map(c=>[c,[]]));
        for(let i=0;i<7;i++)for(const chord of types) groups[chord].push(measure(chord));
        for(const chord of types) {
          run(chord);
          const repeated = Array.from({length:7},()=>measure(chord));
          const median = values=>values.sort((a,b)=>a-b)[3];
          rows.push({tuning,chord,alternatingMs:median(groups[chord]),repeatMs:median(repeated)});
        }
      }
      let calls=0;
      const actual = l.effectiveMidi;
      l.effectiveMidi=function(...args){calls++;return actual.apply(this,args)};
      try { l.setTuning('Standard');l.setTuning('8-String');run('Am9');calls=0;run('C13'); }
      finally { l.effectiveMidi=actual; }
      return {rows,calls};
    });
    console.table(times.rows);
    console.log(browser.version(),'8-string C13 effective MIDI calls, warm board',times.calls);
    if(benchOnly) return;
    await page.evaluate(() => {
      ChordLib.setTuning('Uke High G');
      ChordLib.syncExternalChord({chord:'C', targetFret:0, autoSwitchTab:true});
    });
    const openStrings = page.locator('#chord-svg-area .chord-open-label');
    assert.deepEqual(await openStrings.allTextContents(), ['5','R','3']);
    assert.equal(await page.locator('#chord-svg-area .chord-open-label[data-root=true]').textContent(), 'R');
    await page.locator('#chord-label-toggle [data-mode=note]').click();
    assert.deepEqual(await openStrings.allTextContents(), ['G','C','E']);
    await page.locator('.voicing-expand-btn').click();
    const galleryStrings = page.locator('.voicing-card.selected .chord-open-label');
    assert.deepEqual(await galleryStrings.allTextContents(), ['G','C','E']);
    await page.locator('#voicing-gallery [data-mode=interval]').click();
    assert.deepEqual(await galleryStrings.allTextContents(), ['5','R','3']);
    await page.locator('#voicing-gallery .btn-ios').click();
    assert.deepEqual(await openStrings.allTextContents(), ['5','R','3']);
    await page.evaluate(() => ChordLib.setTuning('8-String'));
    const report = await page.evaluate(() => {
      const l=ChordLib, mt=MusicTheory;
      const check=(ok,details)=>{if(!ok)throw Error(JSON.stringify(details))};
      const query=(chord,params={})=>l.syncExternalChord({chord,targetFret:5,autoSwitchTab:true,...params});
      for(const [chord,expected] of [['Am9','Min9'],['C13#11','13#11'],['C7b13','7b13'],['Gmaj7','Maj7'],['C/E','Maj'],['Dsus4','sus4'],['Eø7','m7b5'],['Fadd9','add9'],['D6/9','6/9'],['D7(#9)','7#9'],['Amaj9#11','Maj9#11']]) {
        const res=query(chord);check(res.ok&&res.mappedType===expected,[chord,res]);
      }
      for(const chord of ['Czzz','Cinvalid7','Cmxyz','Faugextra','D/abc','C7()','Cprototype','Aconstructor']) check(!query(chord).ok,chord);
      for(const [chord,pc,name,degree] of [['F#maj7',5,'E#','7'],['Dbm',4,'Fb','b3'],['Cdim7',9,'Bbb','bb7'],['C7#9',3,'D#','#9'],['C7b13',8,'Ab','b13'],['C7#5',8,'G#','#5'],['C7b5',6,'Gb','b5'],['C13#11',6,'F#','#11']]){
        const res=query(chord);check(res.ok&&l.noteLabel(pc)===name&&l.intervalLabel(pc)===degree,[chord,l.noteLabel(pc),l.intervalLabel(pc)]);
        l.setLabelMode('note');const labels=()=>[...document.querySelectorAll('#chord-svg-area .chord-bottom-label')].map(n=>n.textContent);
        check(labels().includes(name),[chord,name,labels()]);l.setLabelMode('interval');check(labels().includes(degree),[chord,degree,labels()]);
      }
      const title=()=>document.getElementById('chord-info-bar').textContent;
      query('C/E');check(title()==='C/E',title());query('Bb7/Ab');check(title()==='Bb7/Ab',title());
      const open=query('C',{targetFret:0});check(open.matchedFret===0,open);
      const high=query('C',{targetFret:17});check(high.fallbackFromHigh&&high.matchedFret<=12,high);
      const highNotes=query('C',{targetFret:null,midiNotes:[84,88,91]});
      check(highNotes.fallbackFromHigh&&Math.max(...highNotes.frets)<=12,highNotes);
      l.nextVoicing();
      check(l.voicingSnapshot.index===1 && l.voicingSnapshot.frets.join()===l.voicings[1].frets.join(),l.voicingSnapshot);
      l.prevVoicing();check(l.voicingSnapshot.frets.join()===highNotes.frets.join(),l.voicingSnapshot);
      // 四弦四音：每根弦都必须响，直接穷举每根弦 0–24 品，不借用求解器或它的音级表。
      let enumerated=0;
      for (const [preset,bases] of [['Uke High G',[67,60,64,69]],['Bass 4-String',[28,33,38,43]]]) {
        l.setTuning(preset);
        for (const [chord,pcs,bass] of [['C7',[0,4,7,10]],['C7/E',[0,4,7,10],4],['F#m7/C#',[6,9,1,4],1],['Dmaj7',[2,6,9,1]]]) {
          const expected=new Set(),actual=new Set();
          const walk=(frets,notes)=>{
            const i=frets.length;
            if(i===4){
              const held=frets.filter(f=>f>0);
              if(Math.max(...held)-Math.min(...held)>4)return;
              if(bass!==undefined&&Math.min(...notes)%12!==bass)return;
              expected.add(frets.join());
              return;
            }
            for(let f=0;f<=24;f++){
              const m=bases[i]+f;
              if(pcs.includes(m%12)&&!notes.some(n=>n%12===m%12))walk([...frets,f],[...notes,m]);
            }
          };
          walk([],[]);
          const result=query(chord,{strict:true});
          for(const v of l.voicings) actual.add(v.frets.join());
          check(actual.size===l.voicings.length&&actual.size===expected.size&&[...expected].every(s=>actual.has(s)),
            [preset,chord,expected.size,actual.size,[...expected].filter(s=>!actual.has(s)),result]);
          enumerated+=expected.size;
        }
      }
      l.setTuning('Uke High G');
      const approx=query('C7#9/F#');
      check(approx.ok&&approx.matchQuality==='approximate'&&!approx.bassMatched&&approx.actualBassMidi%12!==6&&approx.fallbackReason==='unplayable_bass',approx);
      check(document.getElementById('chord-pos-badge').textContent.includes('低音'),title());
      l.setTuning('Standard');check(l.voicings[0].midis[0]%12===6,l.voicings[0]);
      l.setTuning('Uke High G');
      const strict=query('C7#9/F#',{strict:true});check(!strict.ok&&!strict.frets&&!l.voicingSnapshot&&title()==='C7#9/F#',[strict,title()]);
      l.setTuning('Standard');check(l.voicings[0].midis[0]%12===6&&l.voicings[0].missingIntervals.length===0,l.voicings[0]);
      l.setTuning('Uke High G');
      const omitted=query('Am9/F#');check(omitted.ok&&omitted.bassMatched&&omitted.missingIntervals.includes('9')&&omitted.matchQuality==='approximate',omitted);
      check(document.getElementById('chord-pos-badge').textContent.includes('9'),omitted);
      const templates=[[0,4,7],[0,3,7],[0,4,7,11],[0,3,7,10],[0,4,7,10],[0,3,6,10],[0,2,7],[0,5,7],[0,3,7,10,14]];
      for(let root=0;root<12;root++) for(const iv of templates){
        const results=mt.guessChordsMidi(iv.map(n=>n+48+root)), v=results[0];
        check(v.root===root&&v.score===100&&v.chordPCs.length===iv.length,[root,iv,v]);
        check(new Set(results.map(x=>x.name)).size===results.length,results);
      }
      const alternatives=mt.guessChordsMidi([45,48,52,55]);
      check(alternatives[0].name==='Am7'&&alternatives.some(x=>x.name==='C6/A'),alternatives);
      const midi = s=>12*(1+Number(s.at(-1)))+({C:0,D:2,E:4,F:5,G:7,A:9,B:11}[s[0]])+Number(s.includes('#'))-Number(s.includes('b'));
      const tunings=[...new Map(SPECIAL_TUNINGS_V1.records.map(r=>[r.tuning.join(),r])).values()];
      let shapes=0;
      for(const r of tunings){
        CustomTuningEditor._applyNotes(r.tuning,r.name,'chord');
        const res=query('Am9',{midiNotes:[57,60,64,67,71]});check(res.ok&&res.tuningNotes.join()===r.tuning.join(),r.id);
        const seen=new Set();
        for(const v of l.voicings){
          const ms=v.frets.flatMap((f,i)=>f<0?[]:[midi(r.tuning[i])+f]).sort((a,b)=>a-b);
          check(!seen.has(v.frets.join()),v);seen.add(v.frets.join());
          if(r.tuning.length===12)check(v.frets.every((f,i)=>i%2===0||f===v.frets[i-1]),v);
          check(ms.join()===v.midis.join()&&ms.every(n=>[9,0,4,7,11].includes(n%12)),[r.id,v]);
          check([9,0,7,11].every(pc=>ms.some(n=>n%12===pc)),[r.id,v]);shapes++;
        }
        check(res.midiNotes.join()===l.voicingSnapshot.notes.map(n=>n.midi).sort((a,b)=>a-b).join(),res);
      }
      return {tunings:tunings.length,shapes,enumerated,reverse:12*templates.length};
    });
    console.log(report);
    const ack=await page.evaluate(()=>new Promise((resolve,reject)=>{
      const frame=document.createElement('iframe');
      const timer=setTimeout(()=>reject(Error('SYNC_CHORD_ACK timeout')),10000);
      window.addEventListener('message',function receive(e){
        if(e.source!==frame.contentWindow||e.data?.type!=='SYNC_CHORD_ACK')return;
        window.removeEventListener('message',receive);
        clearTimeout(timer);frame.remove();resolve(e.data);
      });
      frame.onload=()=>frame.contentWindow.postMessage({type:'SYNC_CHORD',chord:'Am9',targetFret:5,autoSwitchTab:true},'*');
      frame.src=location.href;
      document.body.append(frame);
    }));
    assert.equal(ack.ok,true);
    assert.equal(ack.mappedType,'Min9');
    assert.equal(ack.actualBassMidi,Math.min(...ack.midiNotes));
    assert.deepEqual(errors,[]);
  } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
