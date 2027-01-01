// Run from the release root. MTU_TEST_ZIP optionally supplies a six-string
// standard-tuning diagnostic (6 -> 1, two seconds per string). No audio is written.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {spawnSync} = require('node:child_process');
const {pathToFileURL} = require('node:url');
const pw = require('playwright');

async function replay(page, file) {
    const lib = {exports:{}};
    const js = fs.readFileSync('assets/jszip-3.10.1.min.js','utf8');
    require('node:vm').runInThisContext('(function(module,exports){'+js+'\n})')(lib,lib.exports);
    const zip = await lib.exports.loadAsync(fs.readFileSync(file),{checkCRC32:true});
    const wav = await zip.file('recording.wav').async('nodebuffer');
    const csv = async name => {
        const [header,...rows] = (await zip.file(name+'.csv').async('string')).trim().split(/\r?\n/);
        const labels = header.split(',');
        return rows.map(line=>Object.fromEntries(line.split(',').map((v,i)=>[labels[i],Number(v)])));
    };
    const rate = wav.readUInt32LE(24);
    const pitches = (await csv('pitch')).filter(row=>row.wavEndSample>=4096);
    const times = (await csv('animation')).filter(row=>row.ms>=pitches[0].ms);
    const blocks = pitches.map(({wavEndSample:end})=>{
        const row=Buffer.alloc(8197);
        row.writeUInt32LE(rate);
        row[4]=1;
        assert(end*2+44<=wav.length);
        wav.copy(row,5,44+(end-4096)*2,44+end*2);
        return row;
    });
    const input=Buffer.concat(blocks);
    const rust=spawnSync('cargo',['run','--frozen','--quiet','--release','--manifest-path',
        'music-core/Cargo.toml','--example','compare','--','--auto'],{input,encoding:'utf8'});
    assert.equal(rust.status,0,rust.stderr);
    const native=rust.stdout.trim().split(/\r?\n/).map(s=>s.split(' ').slice(0,3).map(Number));
    assert.equal(native.length,pitches.length);
    const results=await page.evaluate(({rate,raw,pitches,times,native})=>{
        const bytes=Uint8Array.from(atob(raw),c=>c.charCodeAt(0));
        const view=new DataView(bytes.buffer);
        const wave=new Float32Array(4096);
        const web=pitches.map((p,i)=>{
            for(let j=0;j<4096;j++)wave[j]=view.getInt16(i*8197+5+2*j,true)/32768;
            const r=AudioEngine.periodicPitch(wave,rate,26,4500,true,Tuner.analysisFloor());
            return [r.freq,r.confidence,r.rms];
        });
        function measure(rows) {
            Tuner.stopLoop();
            const accepted=[0,0,0,0,0,0];
            const matches=[0,0,0,0,0,0];
            let previous=0,largeFrames=0,maxStep=0,displaced=0,frame=0;
            for(const [i,p] of pitches.entries()){
                while(frame<times.length && times[frame].ms<=p.ms){
                    const {angleDeg,ms}=times[frame];
                    if(rows)Tuner.updateNeedle(Tuner.displayCents,(ms-times[Math.max(frame-1,0)].ms)/1000 || 1/60);
                    const angle=rows?Tuner.needleAngle:angleDeg;
                    if(frame){
                        const step=Math.abs(angle-previous);
                        if(step>5)largeFrames++;
                        maxStep=Math.max(maxStep,step);
                    }
                    frame++;previous=angle;
                }
                const idx=Math.floor(p.wavEndSample/(2*rate));
                const m=[40,45,50,55,59,64][idx];
                const [freq,confidence,rms]=rows?rows[i]:[p.hz,p.confidence,p.rms];
                const r=rows?Tuner.processReading({freq,confidence,rms},1000+p.ms):{valid:p.valid};
                const error=Math.abs(freqToMidi(freq,440)-m);
                if(r.valid && error<=.5)matches[idx]++;
                if(r.accepted){
                    if(error<=.5)accepted[idx]++;
                    if(error>9)displaced++;
                }
            }
            return {matches,accepted:rows?accepted:null,displaced:rows?displaced:null,largeFrames,maxStep:+maxStep.toFixed(2)};
        }
        return {count:pitches.length,recorded:measure(),native:measure(native),web:measure(web)};
    },{rate,raw:input.toString('base64'),pitches,times,native});
    console.log('Six-string PCM replay:',JSON.stringify(results));
    for(const engine of [results.web,results.native]){
        assert(engine.accepted.every(n=>n>=5));
        assert.equal(engine.displaced,0);
        assert.equal(engine.largeFrames,0);
        assert(engine.matches.reduce((a,b)=>a+b,0)>results.recorded.matches.reduce((a,b)=>a+b,0));
    }
}
async function main() {
    const browserName=process.argv[2]||'chromium';
    const browser=await pw[browserName].launch({headless:true,executablePath:process.env[browserName.toUpperCase()+'_PATH']});
    try{
        const page=await browser.newPage({viewport:{width:390,height:810}});
        const errors=[];
        page.on('pageerror',e=>errors.push(e.message));
        await page.goto(pathToFileURL(process.argv[3]||'index.html').href);
        const ready=()=>page.waitForFunction(()=>document.documentElement.dataset.coreReady==='true' && App._readyV34);
        await ready();
        await page.evaluate(()=>{
            Tuner.setA4(440);
            Tuner.setMode('guitar');
            Settings.setMicProfile('standard',false);
        });
        const checks=await page.evaluate(()=>{
            const checked=[];
            function check(v,label){
                if(!v)throw Error(label);
                checked.push(label);
            }
            let now=1000;
            const send=(freq,rms=.002,confidence=.98,dt=32)=>Tuner.processReading({freq,rms,confidence},now+=dt);
            const run=(n,...args)=>Array.from({length:n},()=>send(...args));
            const reset=()=>{Tuner.stopLoop();Tuner.lockedString=-1;};
            reset();
            check(Tuner.gainMode==='auto' && Tuner.analysisFloor()<=.0006,'auto default');
            run(20,0,.0002,0);
            const ambient=Tuner.noiseFloor;
            send(0,.83,0);
            send(0,.18,0);
            check(!Tuner.displayFreq && Tuner.noiseFloor===ambient,'two-frame knock excluded');
            const soft=run(5,82.41,.00093,.988);
            check(soft.at(-1).accepted && soft.at(-1).gain===1,'weak musical attack after knock');
            check(!send(164.82,.1,.9999).accepted && !send(41.205,.08,.99).accepted &&
                Math.abs(Tuner.displayFreq-82.41)<.01,'octave outliers');
            check(run(4,164.82,.04,.996).at(-1).accepted && Math.abs(Tuner.displayFreq-164.82)<.01,'real octave change');
            check(run(5,110,.0011,.98).at(-1).accepted && Math.abs(Tuner.displayFreq-110)<.01,'quiet string after loud note');
            const bend=Array.from({length:35},(_,i)=>send(110*2**(i*.04/12)));
            check(bend.every(r=>r.accepted) && Math.abs(freqToMidi(Tuner.displayFreq,440)-46.36)<.08,'continuous tuning across semitone');
            for(let i=1;i<=18;i++)send(midiToFreq(46.36+i*.42,440));
            check(Math.abs(freqToMidi(Tuner.displayFreq,440)-53.92)<.12,'fast slide');
            run(18,0,0,0);
            check(!Tuner.displayFreq && !Tuner.onset,'silence releases');
            run(25,0,.035,0);
            check(Tuner.noiseFloor>.018 && !Tuner.displayFreq,'sustained background learned');
            check(!run(6,126,.012,.80).some(r=>r.valid),'poor periodicity below background');
            check(run(4,329.63,.003,.997).at(-1).accepted,'clean sound after noise');
            reset();
            const samples=new Float32Array(4096);
            let seed=42;
            for(let k=0;k<120;k++){
                for(let i=0;i<4096;i++)samples[i]=.02*((seed=Math.imul(seed,1664525)+1013904223>>>0)/2147483648-1);
                if(k===65)samples[4070]=.95;
                const r=AudioEngine.periodicPitch(samples,48000,26,4500,true,Tuner.analysisFloor());
                if(Tuner.processReading(r,now+=32).accepted)throw Error('broadband noise passed');
            }
            check(!Tuner.displayFreq,'120 noise windows and one impulse');
            for(const dt of [250,500]){
                reset();Tuner.analysisIntervalMs=dt;
                check(send(196,.006,.99,dt).accepted,'slow mode '+dt);
            }
            Tuner.analysisIntervalMs=100;
            reset();
            Tuner.lockedString=0;
            run(4,82.41);
            check(Tuner.lockedString===0 && Math.abs(Tuner.displayCents)<1,'locked string');
            reset();
            Settings.setTunerGate(6);
            check(!run(6,220,.003).some(r=>r.accepted) && Tuner.gainMode==='manual','explicit legacy threshold');
            return checked;
        });
        console.log('PASS',checks.join(', '));
        await page.reload();await ready();
        assert.equal(await page.evaluate(()=>Tuner.gainMode),'manual');
        await page.evaluate(()=>{
            const s=JSON.parse(localStorage.getItem('protuner_settings'));
            delete s.tunerAuto;
            localStorage.setItem('protuner_settings',JSON.stringify(s));
        });
        await page.reload();await ready();
        assert.equal(await page.evaluate(()=>Tuner.gainMode),'auto');
        console.log('PASS manual preference saved, previous default migrates to auto');
        if(process.env.MTU_TEST_ZIP)await replay(page,process.env.MTU_TEST_ZIP);
        assert.deepEqual(errors,[]);
    }finally{
        await browser.close();
    }
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
