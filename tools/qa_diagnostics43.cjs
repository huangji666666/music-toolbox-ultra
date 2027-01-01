const assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const path=require('node:path'),fs=require('node:fs');
const engine=process.argv[2]||'chromium',file=process.argv[3]||'index.html',out=process.env.SHOTS;
(async()=>{
 const browser=await require('playwright')[engine].launch({headless:true,executablePath:process.env[engine.toUpperCase()+'_PATH']});
 try{
 const context=await browser.newContext({viewport:{width:390,height:728},hasTouch:true,acceptDownloads:true,timezoneId:'Asia/Shanghai'});
 const page=await context.newPage(),errors=[],outbound=[];
 const url=process.env.MTU_TEST_SITE||pathToFileURL(path.resolve(file)).href;
 page.on('pageerror',e=>{errors.push(e.message);console.error(e.message.slice(0,180))});
 page.on('request',r=>{if(/^https?:/.test(r.url())&&(!r.url().startsWith(url)||r.method()!=='GET'))outbound.push(r.url())});
 page.setDefaultTimeout(6500);
 const click=selector=>page.click(selector);
 const wait=selector=>page.waitForSelector(selector,{timeout:12500});
 const shot=async label=>{if(out)await page.screenshot({path:path.join(out,engine+'-lab-'+label+'.png'),scale:'css',animations:'disabled'})};
 await page.addInitScript(()=>{
    if(!navigator.mediaDevices)return;
    window.calls=0;
    navigator.mediaDevices.getUserMedia=async()=>{
        calls++;
        if(window.refuse)throw new DOMException('denied','NotAllowedError');
        const ctx=AudioEngine.ctx,source=ctx.createMediaStreamDestination(),osc=ctx.createOscillator(),gain=ctx.createGain();
        osc.frequency.value=110;gain.gain.value=.35;osc.connect(gain).connect(source);osc.start();
        window.testInput={source,osc};
        return source.stream;
    };
 });
 await page.goto(url);
 await page.waitForFunction(()=>document.documentElement.dataset.coreReady==='true'&&App._readyV34);
 await page.waitForSelector('#start-mask',{state:'hidden'});
 await click('.nav-item[data-page=settings]');
 await wait('#lab-record');
 assert.equal(await page.evaluate(()=>document.querySelector('#mtu-lab').open),true);
 assert.equal(await page.isDisabled('#lab-export'),true);
 const sizes=await page.evaluate(()=>[...document.querySelectorAll('#mtu-lab button')].map(b=>b.getBoundingClientRect().height));
 assert(sizes.length===3&&sizes.every(n=>n>=44));
 await shot('settings');
 await click('#lab-record');await wait('#lab-start');
 assert.equal(await page.locator('.lab-strings button').count(),6);
 assert.equal(await page.inputValue('#lab-duration'),'1');
 assert.match(await page.textContent('.lab-dialog'),/60 秒/);
 assert(!/每弦 [12] 秒/.test(await page.textContent('.lab-dialog')));
 assert.match(await page.textContent('.lab-strings [aria-pressed=true]'),/6 弦/);
 assert(!(await page.evaluate(()=>window.calls)));
 await shot('guide');
 await click('.lab-strings button:nth-child(2)');
 assert.match(await page.textContent('.lab-strings [aria-pressed=true]'),/5 弦/);
 await page.setViewportSize({width:320,height:568});await shot('small');
 const marks=await page.locator('.lab-strings button').evaluateAll(list=>list.map(b=>[b.offsetWidth,b.offsetHeight]));
 assert(marks.every(([w,h])=>w>=44&&h>=44));
 await page.selectOption('#lab-duration','0');
 assert(!await page.isVisible('#lab-guide'));
 await page.setViewportSize({width:844,height:390});
 await click('[data-cancel]');await click('#lab-more');await wait('[data-open]');await shot('land');
 await click('.lab-dialog header button');
 console.log('PASS settings, selectable start string, manual timing, free capture, no audio before consent');
 await page.setViewportSize({width:320,height:568});
 await checkAnalysis(page);
 await checkEmail(page,shot);
 if(engine!=='chromium'){assert.deepEqual(errors,[]);assert.deepEqual(outbound,[]);return;}
 await page.setViewportSize({width:390,height:728});
 await click('#lab-record');await page.selectOption('#lab-duration','1');
 await click('#lab-start');
 await wait('#lab-monitor [data-pause]:visible');
 await page.waitForFunction(()=>document.querySelector('#lab-monitor span')?.textContent.includes('Hz'));
 await page.waitForFunction(()=>parseFloat(document.querySelector('#lab-monitor output').textContent)>2.1);
 assert.match(await page.textContent('#lab-monitor strong'),/第 6 弦/);
 await shot('live');
 await page.setViewportSize({width:320,height:568});await shot('live-small');
 await page.setViewportSize({width:568,height:320});await shot('live-wide');
 const display=await page.locator('#page-tuner .tuner-display').boundingBox();
 const monitor=await page.locator('#lab-monitor').boundingBox();
 assert(display.x+display.width<=monitor.x,'landscape recording bar covers the gauge');
 await page.setViewportSize({width:390,height:728});
 await click('#lab-monitor [data-next]');
 await page.waitForFunction(()=>document.querySelector('#lab-monitor strong')?.textContent.includes('第 5 弦'));
 const progressed=async sec=>{
    const at=parseFloat(await page.textContent('#lab-monitor output'));
    await page.waitForFunction(n=>parseFloat(document.querySelector('#lab-monitor output').textContent)>n,at+sec);
 };
 await progressed(.4);
 await click('#lab-monitor [data-pause]');
 await page.waitForFunction(()=>document.querySelector('#lab-monitor [data-pause]')?.textContent==='继续');
 await click('#lab-monitor [data-pause]');
 await progressed(.6);
 for(const string of [4,3,2,1]){
    await click('#lab-monitor [data-next]');
    await page.waitForFunction(n=>document.querySelector('#lab-monitor strong')?.textContent.includes('第 '+n+' 弦'),string);
    await progressed(.35);
 }
 assert(!await page.isVisible('#lab-monitor [data-next]'));
 await click('#lab-monitor [data-stop]');
 await wait('.lab-player');
 await shot('review');
 assert(await page.isChecked('[data-preview]'));
 await click('[data-play]');await page.waitForFunction(()=>document.querySelector('[data-play]')?.textContent==='暂停');
 await click('[data-preview]');
 assert.match(await page.textContent('.lab-gain'),/原声/);
 await page.waitForFunction(()=>document.querySelector('[data-play]')?.textContent==='暂停');
 await click('[data-play]');
 const description='第 2 弦延音时，表针突然向左跳。<svg>';
 await page.fill('.lab-dialog textarea',description);
 await click('.lab-dialog header button');
 await click('#lab-more');await click('[data-compare]');
 await wait('#lab-comparison dl');await shot('compare');
 await click('[data-view]');
 assert.equal(await page.inputValue('.lab-dialog textarea'),description);
 const downloading=page.waitForEvent('download');
 const localTime=()=>page.evaluate(()=>{const t=new Date();return t.getHours()*60+t.getMinutes()});
 const before=await localTime();
 await click('[data-save]');
 const download=await downloading;
 const match=download.suggestedFilename().match(/^MTU-Diagnostic-\d{4}-\d\d-\d\d_(\d\d)-(\d\d)-\d\d\.zip$/);
 assert(match&&[before,await localTime()].includes(+match[1]*60+ +match[2]));
 const bytes=fs.readFileSync(await download.path());
 const lib={exports:{}};
 const code=fs.readFileSync(path.resolve('assets/jszip-3.10.1.min.js'),'utf8');
 require('node:vm').runInThisContext('(function(module,exports){'+code+'\n})')(lib,lib.exports);
 const zip=await lib.exports.loadAsync(bytes,{checkCRC32:true});
 assert(!zip.file('device.json'));
 const report=JSON.parse(await zip.file('report.json').async('string'));
 const audio=JSON.parse(await zip.file('audio.json').async('string'));
 const pcm=await zip.file('recording.wav').async('nodebuffer');
 const summary=report.summary;
 console.log('Recorded',summary,'segments',audio.segments);
 assert.equal(report.schema,2);
 assert.equal(report.description,description);
 assert(summary.seconds>5&&summary.seconds<60);
 assert.equal(summary.strings.length,6);
 assert.equal(report.guide.step,0);
 assert.deepEqual(report.guide.marks.map(m=>m.number),[6,5,4,3,2,1]);
 assert.deepEqual(report.guide.marks.map(m=>m.wavOffset),audio.segments.filter((s,i)=>i!==2).map(s=>s.wavOffset));
 assert(summary.strings[0].seconds>2);
 assert(Math.abs(summary.strings[1].seconds*summary.rate-audio.segments[1].length-audio.segments[2].length)<.001);
 assert.equal(summary.strings[1].number,5);
 assert(summary.strings[1].count>=3&&Math.abs(summary.strings[1].cents)<=1);
 assert(summary.strings.every(row=>row.hz==null||Math.abs(row.hz-110)<.1));
 assert(!summary.strings.some(row=>row.continued));
 assert(summary.accepted>0&&summary.accepted<=summary.passed&&summary.passed<=summary.candidates);
 assert(summary.noiseFloor&&summary.gain&&summary.gate);
 assert(summary.detected>0&&summary.drawingFps>0&&summary.peak>.1&&summary.peak<.4);
 assert.equal(audio.segments.length,7);
 if(process.env.MTU_TEST_SITE)assert.equal(audio.segments[0].tap,'AudioWorklet');
 assert.equal(pcm.length,44+2*Math.round(summary.seconds*summary.rate));
 assert.equal(pcm.readUInt32LE(24),summary.rate);
 assert.match(await zip.file('pitch.csv').async('string'),/,(109\.|110\.)/);
 assert.match(await zip.file('pitch.csv').async('string'),/wavEndSample,accepted,noiseFloor,gain,autoGainMode\n/);
 assert.match(await zip.file('comparison.csv').async('string'),/,(109\.|110\.)/);
 console.log('PASS live PCM, pause + resume, playback, pitch + animation + estimator comparison, ZIP');
 await click('.lab-dialog header button');
 const upload=async buffer=>{
    await click('#lab-more');await click('[data-open]');
    page.once('dialog',d=>d.accept());
    await page.setInputFiles('#lab-file',{name:'test.zip',mimeType:'application/zip',buffer});
 };
 await upload(bytes);await wait('.lab-player');
 assert.equal(await page.inputValue('.lab-dialog textarea'),description);
 assert.match(await page.textContent('#lab-status'),/已导入/);
 await page.evaluate(()=>App.setTheme('dark'));
 await shot('import');
 await click('.lab-dialog header button');
 const bad=Buffer.from(bytes);
 bad[bad.indexOf('RIFF')+100]^=1;
 await upload(bad);
 await page.waitForFunction(()=>document.querySelector('#toast')?.textContent.includes('无法读取'));
 await click('#lab-export');
 assert.equal(await page.inputValue('.lab-dialog textarea'),description);
 await click('.lab-dialog header button');
 console.log('PASS roundtrip + damaged package rejection without losing last sample');
 if(process.env.MTU_TEST_ZIP){
    // Never persist a user-supplied sample or its description.
    const source=fs.readFileSync(process.env.MTU_TEST_ZIP);
    await upload(source);
    await wait('.lab-player');
    const analysis=await page.textContent('.lab-analysis');
    const archive=await lib.exports.loadAsync(source);
    const info=JSON.parse(await archive.file('report.json').async('string'));
    if(info.schema===1){
        assert.match(analysis,/329\.8 Hz · \+1 音分\s*候选/);
        assert.match(analysis,/旧版未记录/);
        assert.match(analysis,/UNPROCESSED/);
        assert(!analysis.includes('-1198'));
    }else{
        assert.equal(info.schema,2);
        assert.equal(await page.textContent('.lab-player output'),info.summary.seconds.toFixed(1)+' s');
        assert.equal(await page.locator('.lab-analysis dl:nth-of-type(2) dt').count(),info.summary.strings.length);
        assert.match(analysis,/次采纳/);
    }
    await click('.lab-dialog header button');
    console.log('PASS re-analysis of user recording, schema',info.schema);
 }
 await click('#lab-record');await page.selectOption('#lab-duration','0');await click('#lab-start');
 await wait('#lab-monitor');await click('#lab-monitor [data-stop]');await wait('#lab-record');
 await page.evaluate(()=>{window.refuse=true;AudioEngine.releaseMicrophone()});
 await click('#lab-record');await click('#lab-start');await wait('#lab-record');
 assert(!await page.evaluate(()=>UltraLab.busy));
 assert.deepEqual(errors,[]);assert.deepEqual(outbound,[]);
 console.log('PASS cancel, permission denial, no network');
 }finally{await browser.close()}
})().catch(e=>{console.error(e.stack);process.exitCode=1});

async function checkAnalysis(page){
 const checks=await page.evaluate(async minuteRate=>{
    const io=TunerDiagnostics,rate=48000,samples=new Int16Array(rate*2);
    const gainSilent=io.previewGain(samples,rate);
    for(let i=0;i<samples.length;i++)samples[i]=Math.round(110*Math.sin(2*Math.PI*i*110/rate));
    samples[0]=-32768;
    const raw=new Uint8Array(io.wav(samples,rate)),gain=io.previewGain(samples,rate);
    const preview=new Int16Array(io.wav(samples,rate,gain),44);
    const limited=Math.abs(preview[0])/32768;
    const input={route:'外接麦克风',activeSource:'UNPROCESSED',effects:['AGC'],
        activeMicrophones:[{location:'主机',position:[0,.1,0],directionality:'全向'}]};
    const pitches=[];
    const add=(ms,hz,passed,accepted)=>pitches.push([
        ms+700,hz,.003,.98,passed,.002,null,null,null,1,null,null,null,null,ms*48,accepted,.001,1,1]);
    // The first string is real but an octave off. The second starts with
    // residual ringing, a single loud erroneous pitch, then a quiet note.
    for(let i=0;i<40;i++)add(32+i*32,220,1,1);
    add(1344,165,1,0);
    for(let i=0;i<12;i++)add(1408+i*32,330,0,0);
    const data={...io.snapshot(),samples,rate,schema:2,version:'lab',guide:{step:1},description:'',
        created:new Date().toISOString(),tuning:{a4:440,strings:[{note:'A2',number:2,midi:45},{note:'E4',number:1,midi:64}]},pitches,frames:[]};
    data.audio.segments=[{input,finalInput:input,wavOffset:0,length:samples.length}];
    const summary=io.summarize(data);
    const short=io.summarize({...data,pitches:pitches.slice(-1)}).strings[1];
    const slowPitches=pitches.slice(0,3).map((row,i)=>{const copy=row.slice();copy[14]=(i+1)*rate/2;return copy;});
    const slow={...data,pitches:slowPitches,audio:{...data.audio,intervalMs:500},guide:{step:2}};
    const slowHz=io.summarize(slow).strings[0].hz;
    slow.audio.segments=[{wavOffset:0},{wavOffset:rate}];
    const interrupted=io.summarize(slow).strings[0].hz;
    window.sampleArchive=await io.archive(data,'',false);
    const off=await io.read(sampleArchive);
    const on=await io.read(await io.archive(data,'',true));
    const legacy={...data,schema:1,pitches:pitches.map(row=>row.slice(0,15))};
    const old=await io.read(await io.archive(legacy,'',false));
    const continued=io.summarize({...data,pitches:pitches.slice(0,40)}).strings[1].continued;
    async function minute(extra){
        const rate=minuteRate,samples=new Int16Array(rate*60+extra);
        const readout={...data,rate,samples,guide:{step:0,seconds:60},pitches:[],
            audio:{...data.audio,rate,segments:[{wavOffset:0,length:samples.length}]}};
        const blob=await io.archive(readout,'',false);
        try{return (await io.read(blob)).summary.seconds;}catch{return false;}
    }
    const full=await minute(0),overflow=await minute(1);
    const malformed=await io.archive({...data,guide:{step:0,marks:[{number:2,wavOffset:0},{number:1,wavOffset:9000}]}},'',false);
    const invalidMark=await io.read(malformed).then(()=>false,()=>true);
    const saved=new Uint8Array(off.samples.buffer);
    return {gainSilent,gain,limited,slowHz,interrupted,continued,full,overflow,invalidMark,boosted:Math.abs(preview[100])>5*Math.abs(samples[100]),
        rawIntact:raw.every((x,i)=>saved[i]===x),
        private:!off.audio.segments.some(seg=>seg.input.activeMicrophones||seg.finalInput.activeMicrophones),
        detailed:on.audio.segments[0].input.activeMicrophones.length,
        accepted:summary.accepted,first:summary.strings[0],second:summary.strings[1],single:short.hz,
        oldAccepted:old.summary.accepted,oldSecond:old.summary.strings[1]};
 },engine==='chromium'?110000:8000);
 assert.equal(checks.gainSilent,1);
 assert(checks.gain>5&&checks.gain<=16&&checks.boosted&&checks.limited<=.721);
 assert(checks.rawIntact&&checks.private&&checks.detailed===1);
 assert.equal(checks.accepted,40);
 assert.equal(checks.first.cents,1200);
 assert.equal(checks.first.evidence,'accepted');
 assert.equal(checks.second.hz,330);
 assert.equal(checks.second.evidence,'candidate');
 assert.equal(checks.single,null);
 assert.equal(checks.slowHz,220);
 assert.equal(checks.interrupted,null);
 assert.equal(checks.oldAccepted,null);
 assert.equal(checks.oldSecond.hz,330);
 assert.equal(checks.continued,true);
 assert.equal(checks.full,60);assert.equal(checks.overflow,false);assert(checks.invalidMark);
 console.log('PASS preview-only gain and peak limiting, time alignment, continuity, legacy import, consent, 60s boundary');
}

async function checkEmail(page,shot){
 await page.evaluate(()=>{
    const input=document.querySelector('#lab-file'),dt=new DataTransfer();
    dt.items.add(new File([sampleArchive],'test.zip',{type:'application/zip'}));
    input.files=dt.files;
    input.dispatchEvent(new Event('change'));
    Object.defineProperty(navigator,'share',{configurable:true,value:undefined});
 });
 await page.click('[data-share]');
 await page.waitForSelector('.lab-mail:visible');
 assert.equal(await page.inputValue('.lab-address input'),'1751289020@qq.com');
 const link=await page.getAttribute('.lab-mail a','href');
 assert.match(link,/^mailto:1751289020@qq\.com\?subject=/);
 assert(!await page.isVisible('[data-attach]'));
 assert.match(await page.textContent('[data-hint]'),/手动添加附件/);
 await shot('email-manual');
 await page.click('[data-back]');
 await page.check('.device-consent input');
 await page.evaluate(()=>{
    window.shared=[];
    Object.defineProperty(navigator,'canShare',{configurable:true,value:({files})=>files.length===1});
    Object.defineProperty(navigator,'share',{configurable:true,value:async({files})=>{
        const file=files[0];
        shared.push({name:file.name,size:file.size,type:file.type,active:navigator.userActivation?.isActive});
        if(shared.length===1)throw new DOMException('cancel','AbortError');
    }});
 });
 await page.click('[data-share]');
 await page.waitForSelector('[data-attach]:visible');
 assert.equal(await page.evaluate(()=>shared.length),0);
 assert.match(await page.textContent('[data-contents]'),/已附设备/);
 await shot('email-share');
 await page.click('[data-attach]');
 assert.match(await page.textContent('.lab-saved'),/已取消/);
 await page.click('[data-attach]');
 assert.match(await page.textContent('.lab-saved'),/确认发送/);
 const shared=await page.evaluate(()=>window.shared);
 assert.equal(shared.length,2);
 assert.equal(shared[1].name,await page.textContent('.lab-file-name'));
 assert(shared[1].size>190000&&shared[1].type==='application/zip'&&shared[1].active!==false);
 await page.click('[data-back]');
 await page.click('.lab-dialog header button');
 console.log('PASS mail recipient, attachment, fallback, user gesture, cancellation and retry');
}
