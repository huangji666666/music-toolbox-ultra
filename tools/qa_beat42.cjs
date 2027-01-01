// Exercise the JavaScript side of the Android port against the actual site.
// The native callback is covered separately by qa_beat42.cpp and an Android run.
const path = require('node:path');
const assert = require('node:assert/strict');
const {chromium} = require('playwright');

async function exercise(page) {
    const root = path.resolve(__dirname,'..'), origin = 'https://appassets.androidplatform.net/';
    const files = process.argv.includes('--source') ? root : path.join(root,'dist');
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', async route => {
        const url = route.request().url();
        if (!url.startsWith(origin)) return route.abort();
        await route.fulfill({path:path.join(files,new URL(url).pathname.slice(1) || 'index.html')});
    });
    await page.goto(origin);
    await page.waitForSelector('#start-mask',{state:'hidden'});
    await page.waitForFunction(() => document.documentElement.dataset.coreReady === 'true');
    for (const file of ['playback_state','beat_program']) {
        await page.addScriptTag({path:path.join(root,'android/src/main/res/raw',file+'.js')});
    }
    await page.evaluate(() => {
        window.commands = [];
        window.focusLog = [];
        const attach = (data, listener) => {
            const {port1,port2} = new MessageChannel();
            port1.onmessage = e => listener(e.data);
            window.dispatchEvent(new MessageEvent('message',{data,ports:[port2]}));
            return port1;
        };
        window.focusPort = attach('ultra:playback',data => focusLog.push(data));
        window.beatPort = attach('ultra:beat',line => {
            const [op,id,body] = line.split(' ');
            const payload = body?.startsWith('{') ? JSON.parse(body) : body;
            if (payload?.samples) payload.samples=payload.samples.map(b64 => {
                const pcm = new Int16Array(Uint8Array.from(atob(b64),c => c.charCodeAt(0)).buffer);
                let peak=0;
                for (const sample of pcm) peak=Math.max(peak,Math.abs(sample));
                return {length:pcm.length,peak};
            });
            commands.push({op,id:Number(id),payload});
        });
        window.preferences = (native,background) => {
            localStorage.setItem('mtu_native_beat_v42',native?'1':'0');
            localStorage.setItem('mtu_bg_beat_v42',background?'1':'0');
            window.dispatchEvent(new Event('mtu-beat-preference'));
        };
        window.reply = (op,id,body='') => beatPort.postMessage([op,id,body].join(' '));
    });
    const read = async (op,minId=1) => {
        await page.waitForFunction(([op,id])=>commands.some(c=>c.op===op&&c.id>=id),[op,minId]);
        return page.evaluate(([op,id])=>commands.find(c=>c.op===op&&c.id>=id),[op,minId]);
    };
    const valid = ({samples,events,beats}) => {
        assert(samples.length && samples.length<=64);
        assert(samples.every(s=>s.peak>200&&s.length>10));
        assert(events.length && events.length%3===0);
        for (let i=0;i<events.length;i+=3) {
            assert(events[i]>=0 && events[i]<beats && (i===0 || events[i]>=events[i-3]));
            assert(samples[events[i+1]] && events[i+2]>=0 && events[i+2]<=8);
        }
    };
    const switches = () => page.evaluate(()=>['native-pitch-enabled','native-beat-enabled','background-beat-enabled']
        .map(id=>document.getElementById(id).checked));
    assert.deepEqual(await switches(),[true,true,true]);
    await page.click('nav [data-page=metro]');
    await page.click('#play-btn');
    const initial = await read('background');
    valid(initial.payload);
    await page.evaluate(id=>reply('authorizing',id),initial.id);
    await page.waitForFunction(()=>UltraBeat.active && UltraBeat.background && Metro._sources.size===0);
    await page.evaluate(id=>{
        reply('authorized',id);
        reply('state',id,'0,0.01,0.50,120000,0,1,1,48000,0');
    },initial.id);
    await page.waitForFunction(()=>UltraBeat.position?.serial===1);
    await page.click('#play-btn');
    await read('stop',initial.id);
    await page.evaluate(()=>{
        document.getElementById('native-beat-enabled').click();
        commands.length=0;
    });
    assert.deepEqual(await switches(),[true,false,false]);
    assert.deepEqual(await page.evaluate(()=>['mtu_native_beat_v42','mtu_bg_beat_v42'].map(key=>localStorage.getItem(key))),['0','0']);
    console.log('PASS 首次默认原生、后台与通知授权，关闭低延迟节拍一并关闭后台');
    await page.click('#play-btn');
    await page.waitForFunction(()=>Metro.playing && Metro._sources.size>0 && focusLog.at(-1)==='play');
    assert.equal(await page.evaluate(()=>commands.length),0);
    await page.click('#play-btn');
    await page.waitForFunction(()=>focusLog.at(-1)==='idle');
    console.log('PASS 选择关闭后使用网页音频和前台焦点');

    await page.evaluate(async()=>{
        preferences(true,false);
        Metro.setBpm(120);
        Metro.setTs('2/2');
        Metro.setAccentProfile('meter');
        Metro.setSwingEnabled(true);
        Metro.setSwingStyle('triplet');
        await Metro.start();
    });
    const first=await read('play');
    valid(first.payload);
    assert.equal(first.payload.kind,'metro');
    assert.equal(first.payload.beats,2);
    assert.equal(first.payload.bpm,120);
    assert.equal(first.payload.samples.length,2);
    const beats=first.payload.events.filter((_,i)=>i%3===0);
    assert.equal(beats.length,5);
    assert(Math.abs(beats[2]-2/3)<.001 && beats[3]===1);
    assert.deepEqual(await page.evaluate(()=>[Metro.slots.accent,Metro.slots.beat,Metro._sources.size,focusLog]),
        ['accent_cc0_02','elec_tick',0,['play','idle']]);
    await page.evaluate(id=>{
        reply('state',id,'0,0.01,0.50,120000,0,1,1,48000,0');
        Metro.setBpm(135);
    },first.id);
    await page.waitForFunction(()=>UltraBeat.position?.serial===1 && Metro._visualEvents.length===1 &&
        !!document.querySelector('.v-dot.beat-1'));
    const setting=await read('settings');
    assert.equal(setting.payload.split(',')[0],'135000');
    await page.evaluate(()=>Metro.setKit('drum_cedar'));
    const changed=await read('score');
    valid(changed.payload);
    assert.equal(changed.id,first.id);
    assert(changed.payload.rev>first.payload.rev);
    await page.evaluate(()=>Metro.stop());
    await read('stop',first.id);
    console.log('PASS 02 + Click、2/2 速度、Swing、视觉同步、即时变速和换音色');

    await page.evaluate(async()=>{
        preferences(true,true);
        Metro.setTs('7/8');
        Metro.setSwingEnabled(false);
        Metro.setGrouping('7/8',Metro.groupingOptions['7/8'][0]);
        Metro.openRamp();
        Metro.setRampMode('range');
        for (const [id,value] of [['start',135],['target',105],['step',5],['interval',3]])
            document.getElementById('ramp-'+id).value=value;
        await Metro.toggleRamp();
    });
    const ramp=await read('background',first.id+1);
    valid(ramp.payload);
    assert.deepEqual(['kind','beats','bpm','target','interval','step'].map(k=>ramp.payload[k]),
        ['range',7,135,105,3,5]);
    await page.evaluate(id=>reply('state',id,'3,0.02,0.46,130000,2200,1,4,48000,0'),ramp.id);
    await page.waitForFunction(()=>Metro.ramp.current===130);
    await page.evaluate(()=>{
        UltraAndroid.pause();
        if(!Metro.ramp.running||!UltraBeat.background)throw Error('后台节拍中断');
        UltraAndroid.resume();
    });
    await page.evaluate(id=>reply('pause',id,'125000,1350'),ramp.id);
    await page.waitForFunction(()=>UltraBeat.paused && !Metro.ramp.running &&
        Metro.ramp.current===125 && Metro.ramp.remaining===1.35);
    await page.click('#play-btn');
    await read('resume',ramp.id);
    await page.evaluate(id=>reply('resume',id),ramp.id);
    await page.waitForFunction(()=>!UltraBeat.paused && Metro.ramp.running);
    await page.evaluate(id=>reply('complete',id),ramp.id);
    await page.waitForFunction(()=>!UltraBeat.active && Metro.ramp.completed && Metro.ramp.current===105);
    console.log('PASS 7/8 分组、降速、系统暂停、应用继续、后台保留和到达目标');

    const work=await page.evaluate(async()=>{
        Metro.closeRamp();
        const w=DrumWorkshop;
        w.switchTab('drum');
        w.generate(true);
        await w.play();
        return {events:w.events().length,beats:w.state.bars*Metro.signatures[w.state.signature].pulses};
    });
    const drum=await read('background',ramp.id+1);
    valid(drum.payload);
    assert.equal(drum.payload.kind,'drum');
    assert.equal(drum.payload.beats,work.beats);
    assert.equal(drum.payload.events.length,work.events*3);
    await page.evaluate(id=>reply('state',id,'2,0.01,0.5,120000,0,1,3,48000,1'),drum.id);
    await page.waitForFunction(()=>Number.isFinite(DrumWorkshop.origin));
    await page.evaluate(id=>{
        UltraAndroid.pause();
        if(!DrumWorkshop.playing)throw Error('后台鼓组中断');
        UltraAndroid.resume();
        reply('pause',id);
    },drum.id);
    await page.waitForFunction(()=>UltraBeat.paused && !DrumWorkshop.playing);
    await page.evaluate(()=>DrumWorkshop.play());
    await read('resume',drum.id);
    await page.evaluate(id=>reply('resume',id),drum.id);
    await page.waitForFunction(()=>DrumWorkshop.playing);
    await page.evaluate(async()=>{
        const w=DrumWorkshop;
        w.stop();
        w.saved.test=structuredClone(w.state);
        w.useAsMetronome('test');
        await Metro.start();
    });
    const saved=await read('background',drum.id+1);
    valid(saved.payload);
    assert.deepEqual(saved.payload.events,drum.payload.events);
    assert.equal(saved.payload.drums,true);
    await page.evaluate(id=>reply('state',id,'0,0.01,0.5,120000,0,1,1,44100,0'),saved.id);
    await page.waitForFunction(()=>!!Metro._visualEvents[0]?.hits?.length);
    await page.evaluate(id=>reply('end',id),saved.id);
    await page.waitForFunction(()=>!Metro.playing && !UltraBeat.active);
    console.log('PASS 编排、保存作品与视觉网格同一时间表、后台暂停继续');

    await page.evaluate(async()=>{
        DrumWorkshop.useAsMetronome('');
        await Metro.start();
    });
    const denied=await read('background',saved.id+1);
    await page.evaluate(id=>reply('foreground',id),denied.id);
    await page.waitForFunction(()=>UltraBeat.active && !UltraBeat.background);
    await page.evaluate(()=>UltraAndroid.pause());
    await read('stop',denied.id);
    assert.equal(await page.evaluate(()=>Metro.playing),false);
    await page.evaluate(async()=>{
        UltraAndroid.resume();
        preferences(true,false);
        await Metro.start();
    });
    const fallback=await read('play',denied.id+1);
    await page.evaluate(id=>reply('unsupported',id),fallback.id);
    await page.waitForFunction(()=>Metro.playing && Metro._sources.size>0 && !UltraBeat.active);
    await page.evaluate(async()=>{
        Metro.stop();
        AudioEngine.setReverbGain(.08);
        await Metro.start();
    });
    await page.waitForFunction(()=>Metro.playing && Metro._sources.size>0 && !UltraBeat.active);
    await page.evaluate(()=>Metro.stop());
    assert.deepEqual(errors,[]);
    console.log('PASS 通知拒绝后退出即停；设备不支持、混响配置均回到原节拍器');
}

(async()=>{
    const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH,
        args:['--mute-audio','--autoplay-policy=no-user-gesture-required']});
    try {
        const page=await browser.newPage({viewport:{width:390,height:780},isMobile:true,hasTouch:true});
        page.setDefaultTimeout(6000);
        try { await exercise(page); }
        catch (error) {
            console.error(await page.evaluate(()=>({
                app:window.App?.currentPage, focus:window.focusLog,
                transport:window.UltraBeat?.kind, controls:window.commands?.map(({op,id})=>[op,id])
            })));
            throw error;
        }
    } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
