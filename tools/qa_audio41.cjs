// Run against a built single-file release with Playwright and Chromium.
const assert = require('node:assert/strict');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium} = require('playwright');
const {version} = require('../version.json');
const file = path.resolve(process.argv[2] || path.join(__dirname, '..', 'Music-Toolbox-Ultra-v'+version+'-Standalone.html'));

async function checkVoices() {
    const rate = 48000, stats = [];
    for (const voice of ['tine','kalimba','organ']) {
        const ctx = new OfflineAudioContext(1,rate,rate);
        const engine = Object.create(AudioEngine);
        engine.ctx = ctx;
        engine.masterGainNode = ctx.createGain();
        engine.masterGainNode.connect(ctx.destination);
        let tables = 0;
        const create = ctx.createPeriodicWave.bind(ctx);
        ctx.createPeriodicWave = (...args) => { tables++; return create(...args); };
        engine.playInstrument(69,.65,.20,voice,.05);
        engine.playInstrument(69,.08,.20,voice,.80);
        const pcm = (await ctx.startRendering()).getChannelData(0);
        const peak = Math.max(...pcm.map(Math.abs));
        const rms = at => {
            const samples = pcm.subarray(Math.round(at*rate),Math.round((at+.05)*rate));
            return Math.sqrt(samples.reduce((sum,x) => sum+x*x,0)/samples.length);
        };
        const tone = hz => {
            let x=0,y=0;
            for (let i=4800;i<14400;i++) {
                const a = 2*Math.PI*i*hz/rate;
                x+=pcm[i]*Math.cos(a);
                y+=pcm[i]*Math.sin(a);
            }
            return Math.hypot(x,y);
        };
        // Time 88 cycles by the interpolated positive-going zero crossings.
        // Unlike a spectral side-bin ratio this also works with a fast decay.
        const crossing=from=>{
            for(let i=Math.floor(from);i<pcm.length-1;i++){
                if(pcm[i]<=0 && pcm[i+1]>0)return i-pcm[i]/(pcm[i+1]-pcm[i]);
            }
            throw Error('no crossing: '+voice);
        };
        const first=crossing(.10*rate),last=crossing(first+.199*rate);
        stats.push({voice,tables,peak,early:rms(0),tail:rms(.91),second:rms(.81),
            harmonic:tone(880)/tone(440),decay:rms(.45)/rms(.10),
            frequency:88*rate/(last-first)});
    }
    return stats;
}

async function exercise(page) {
    const errors = [];
    page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(()=>{
        if(navigator.mediaDevices)navigator.mediaDevices.getUserMedia=()=>new Promise(()=>{});
    });
    const enter = async () => {
        await page.waitForSelector('#start-mask',{state:'hidden'});await page.waitForFunction(()=>document.documentElement.dataset.coreReady==='true');await page.locator('#tuner-mic-retry').click();
        await page.waitForFunction(()=>document.documentElement.dataset.coreReady==='true' && AudioEngine.ctx && AudioEngine.samplePromises.size===0);
    };
    await page.goto(pathToFileURL(file).href);
    await enter();
    const startup=await page.evaluate(()=>({
        names:[...AudioEngine.sampleBuffers.keys()].sort(),dry:AudioEngine.convolver===null,
        stale:AudioEngine.samplePromises.size+AudioEngine.pendingDecodes.length+AudioEngine.activeDecodes,
    }));
    assert.deepEqual(startup.names,['accent_cc0_02','elec_tick','metro_20','metro_30','metro_32','muted-c01']);
    assert(startup.dry && !startup.stale);
    const states=await page.evaluate(async()=>{
        const a=AudioEngine;
        const reverb=[];
        const generate=a._generateReverbImpulse;
        a._generateReverbImpulse=function(){generate.call(this);reverb.push(a.convolver.buffer.duration)};
        try {
            Settings.setReverb(20);
            for (const n of [1.9,1.5,1.1,.8])Settings.setReverbDecay(n);
            await new Promise(resolve=>setTimeout(resolve,150));
            Settings.setReverbType('plate');
            Settings.setReverb(0);
            return {reverb,dry:a.convolver===null,level:a.reverbGainNode.gain.value};
        } finally {a._generateReverbImpulse=generate;}
    });
    assert.deepEqual(states,{reverb:[2,.8,.8],dry:true,level:0});
    console.log('PASS 仅预热当前常用音色；零混响、拖动衰减合并、房间切换与关闭');

    const voices=await page.evaluate(checkVoices);
    for(const row of voices){
        assert(Math.abs(row.frequency-440)<.05 && row.tables===1 && row.early===0 && row.tail===0 && row.second>.01 && row.peak>.09 && row.peak<.4,JSON.stringify(row));
    }
    const [tine,kalimba,organ]=voices;
    assert(organ.harmonic>tine.harmonic*1.8 && tine.harmonic>kalimba.harmonic*4);
    assert(organ.decay>tine.decay && tine.decay>kalimba.decay*1.5);
    console.log('PASS 3 种乐器离线渲染：A4 音高、瞬态、衰减、谐波、同上下文复用波表');

    const loads=await page.evaluate(async()=>{
        const a=AudioEngine,ctx=a.ctx,decode=ctx.decodeAudioData.bind(ctx);
        const names=Object.keys(MTU_ACCENT_SAMPLE_META).filter(k=>k.startsWith('drum_brush_'));
        let active=0,max=0,count=0;
        ctx.decodeAudioData=async bytes=>{
            count++;max=Math.max(max,++active);
            try{return await decode(bytes);}finally{active--;}
        };
        try {
            await Promise.all([a.prepareClickSounds(names),a.prepareClickSounds(names.slice().reverse()),a.prepareClickSounds(names[0])]);
            return [count,max,a.samplePromises.size,a.activeDecodes,a.pendingDecodes.length];
        } finally {ctx.decodeAudioData=decode;}
    });
    assert.deepEqual(loads,[8,4,0,0,0]);
    const deadlines=await page.evaluate(async()=>{
        const a=AudioEngine, start=a.ctx.currentTime+1, originals=a.startTimedSource,starts=[];
        a.startTimedSource=function(source,t,...rest){starts.push(t-start);return originals.call(a,source,t,...rest)};
        try{
            a.playInstrument(60,.3,.1,'guitar',start);
            a.playInstrument(60,.3,.1,'piano',start);
            await Promise.all([...a.samplePromises.values()]);
            return starts;
        }finally{a.startTimedSource=originals;}
    });
    assert.deepEqual(deadlines,[0,0]);
    const stale=await page.evaluate(async()=>{
        const a=AudioEngine,original=a.playSample,click=a.playClick;
        const heard=[];
        a.playClick=(_time,_strong,name)=>heard.push(name);
        a.playSample=function(...args){const ok=original.apply(this,args);if(ok)heard.push(args[0]);return ok;};
        try {
            const slow=a.previewClick('drum_pulse_kick');
            const latest=a.previewClick('elec_tick');
            await Promise.all([slow,latest]);
            a.playInstrument(65,.2,.1,'guitar');
            const request=a.previewClick('drum_pulse_hat');
            App.goPage('metro');
            await Promise.all([request,...a.samplePromises.values()]);
            return heard;
        } finally {a.playClick=click;a.playSample=original;}
    });
    assert.deepEqual(stale,['elec_tick']);
    console.log('PASS 8 采样并发 4 路、相同请求去重、冷加载不抢拍、切页与连续试听撤销');

    const recovery=await page.evaluate(async()=>{
        const a=AudioEngine,m=Metro,ctx=a.ctx,decode=ctx.decodeAudioData.bind(ctx);
        ctx.decodeAudioData=()=>decode(new ArrayBuffer(2));
        try {
            m.setKit('drum_pulse');
            await m.start();
            return {playing:m.playing,loading:m._starting,scheduled:m._sources.size,failed:a.sampleBuffers.has('drum_pulse_rim')};
        } finally {ctx.decodeAudioData=decode;}
    });
    assert.deepEqual(recovery,{playing:false,loading:false,scheduled:0,failed:false});
    await page.click('#play-btn');
    await page.waitForFunction(()=>Metro.playing && Metro._sources.size>0);
    const switchKit=await page.evaluate(async()=>{
        const a=AudioEngine,m=Metro,ctx=a.ctx,decode=ctx.decodeAudioData.bind(ctx);
        let release;
        const gate=new Promise(r=>{release=r;});
        ctx.decodeAudioData=async bytes=>{await gate;return decode(bytes);};
        try {
            const swapping=m.setKit('drum_cedar');
            const before=m.kitId;
            const live=()=>[m.slots.beat,m.slots.accent].every(k=>a.sampleBuffers.has(k));
            const ready=live();
            release();await swapping;
            const after=m.kitId;
            const old=m.setSlot('beat','drum_pulse_clap');
            await m.setSlot('beat','drum_brush_hat');
            await old;
            ctx.decodeAudioData=()=>decode(new ArrayBuffer(1));
            await m.setSlot('beat','drum_cedar_clap');
            return {before,after,beat:m.slots.beat,ready:ready&&live(),running:m.playing,pending:m.pendingSounds.size};
        } finally {ctx.decodeAudioData=decode;}
    });
    assert.deepEqual(switchKit,{before:'drum_pulse',after:'drum_cedar',beat:'drum_brush_hat',ready:true,running:true,pending:0});
    await page.click('#play-btn');
    await page.evaluate(async()=>{
        const m=Metro;
        await m.setKit('drum_t06');await m._prepareCurrentSounds();
        if(!AudioEngine.sampleBuffers.has(m.trackSounds[1]))throw Error('T06 次重拍未加载');
        m.customMode=true;
        await m._prepareCurrentSounds();
        if(m.trackSounds.some(k=>!AudioEngine.sampleBuffers.has(k)))throw Error('旧四轨未加载');
        m.customMode=false;
    });
    console.log('PASS 坏样本不启动、可重试；播放时整套就绪再切换，失败保留原音色；T06 和四轨可用');

    await page.click('nav [data-page=settings]');
    await page.evaluate(()=>{document.querySelector('#set-global-voice').closest('details').open=true;});
    await page.selectOption('#set-global-voice','tine');
    await page.click('#voice-advanced-toggle');
    await page.selectOption('[data-voice-scope=instrument]','kalimba');
    await page.selectOption('[data-voice-scope=chord]','organ');
    await page.reload();await enter();
    const routed=await page.evaluate(()=>{
        const tones=[],a=AudioEngine,play=a.playTone;
        a.playTone=(_freq,_duration,voice)=>tones.push(voice);
        try{
            a.playInstrument(69,.1,.2,'theory');InstrumentPage.playInstrumentNote(69);a.playInstrument(69,.1,.2,'chord');
            return tones;
        }finally{a.playTone=play;}
    });
    assert.deepEqual(routed,['tine','kalimba','organ']);
    const cleanup=await page.evaluate(()=>{
        const old=window.confirm;
        try{
            for(const storage of [localStorage,sessionStorage]){
                storage.setItem('sibling-app-test','keep');storage.setItem('mtu-fret-record-v1','clear');
            }
            window.confirm=()=>false;Settings.clearData();
            const cancelled=localStorage.getItem('mtu-fret-record-v1');
            window.confirm=()=>true;Settings.clearData();
            return [cancelled,...[localStorage,sessionStorage].flatMap(storage=>[storage.getItem('sibling-app-test'),storage.getItem('mtu-fret-record-v1')])];
        }finally{window.confirm=old;}
    });
    assert.deepEqual(cleanup,['clear','keep',null,'keep',null]);
    assert.deepEqual(errors,[]);
    console.log('PASS 真实设置切换与重开、虚拟乐器分流、清除数据确认和同源隔离');
}
(async()=>{
    const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--mute-audio']});
    try{
        const page=await browser.newPage({viewport:{width:390,height:780}});
        page.setDefaultTimeout(8000);
        await exercise(page);
    }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
