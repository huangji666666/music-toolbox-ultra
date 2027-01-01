const assert = require('node:assert/strict');
const path = require('node:path');
const {pathToFileURL}=require('node:url');
const fs = require('node:fs');
const engines = require('playwright');
const engine=process.argv[2]||'chromium';
const file=process.argv[3]||'index.html';
const out=process.env.SHOTS;
const url=pathToFileURL(path.resolve(file)).href;
(async()=>{
 const browser=await engines[engine].launch({executablePath:process.env[engine.toUpperCase()+'_PATH'],headless:true});
 try{
    const context=await browser.newContext({viewport:{width:390,height:728},colorScheme:'dark',hasTouch:true,serviceWorkers:'block'});
    const page=await context.newPage(), errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(10000);
    const ready=async()=>{
        await page.waitForFunction(()=>document.documentElement.dataset.coreReady==='true');
        await page.waitForSelector('#start-mask',{state:'hidden'});
    };
    const shot=async label=>{if(out)await page.screenshot({path:path.join(out,engine+'-42-'+label+'.png')})};
    await page.addInitScript(()=>{
        window.starts=0;
        if(navigator.mediaDevices)navigator.mediaDevices.getUserMedia=async()=>{
            window.starts++;
            if(starts===1)throw new DOMException('denied','NotAllowedError');
            window.source=AudioEngine.ctx.createMediaStreamDestination();
            return source.stream;
        };
    });
    await page.goto(url);
    assert.equal(await page.getAttribute('body','data-theme'),'light','首次即使系统深色也默认日间');
    assert(await page.isVisible('#start-mask .welcome-mark'));
    await ready();
    assert.deepEqual(await page.evaluate(()=>[App.currentPage,!!AudioEngine.ctx,window.starts]),['tuner',false,0]);
    await page.reload();await ready();
    assert.equal(await page.getAttribute('body','data-returning'),'true');
    assert.equal(await page.getAttribute('body','data-theme'),'light');
    await page.click('#theme-toggle-btn');
    await page.click('#quick-theme [data-brightness="auto"]');
    await page.waitForSelector('body[data-theme=dark]');
    await page.emulateMedia({colorScheme:'light'});
    await page.waitForSelector('body[data-theme="light"]');
    await page.click('#theme-toggle-btn');
    await page.click('#quick-theme [data-brightness="dark"]');
    await page.reload();await ready();
    assert.equal(await page.getAttribute('body','data-theme'),'dark');
    await page.click('#theme-toggle-btn');
    await page.click('#quick-theme [data-brightness="auto"]');
    await page.waitForSelector('body[data-theme=light]');
    console.log('PASS automatic entry, light/dark, manual override, silent startup');
    for(const [width,height] of [[320,568],[844,390],[390,728]]){
        await page.setViewportSize({width,height});
        await page.click('.music-tip-toggle');
        await page.waitForSelector('#music-tip-card .music-tip-card-actions button');
        await page.waitForTimeout(260);
        const metrics=await page.evaluate(()=>{
            const card=document.getElementById('music-tip-card'),box=card.getBoundingClientRect();
            return {left:box.left,top:box.top,right:box.right,bottom:box.bottom,excess:card.scrollWidth-card.clientWidth,
                min:Math.min(...[...card.querySelectorAll('button')].filter(b=>b.offsetWidth).map(b=>b.offsetHeight))};
        });
        assert(metrics.left>=-1&&metrics.top>=0&&metrics.right<=width+1&&metrics.bottom<=height+1&&metrics.excess<=1&&metrics.min>=44,JSON.stringify(metrics));
        await shot('hub-'+width);
        if(width===390){
            await page.evaluate(()=>App.setTheme('dark'));
            await page.waitForTimeout(280);
            await shot('night-'+width);
            assert(await page.evaluate(()=>document.querySelector('#music-tip-card:modal')!=null));
            await page.mouse.click(65,height-24);
            await page.waitForSelector('#music-tip-card',{state:'detached'});
            assert.equal(await page.evaluate(()=>App.currentPage),'tuner','背景点击不触发节拍器');
            await page.evaluate(()=>App.setTheme('auto'));
        } else await page.click('#hub-close');
        await page.click('.music-tip-toggle');
        await page.locator('#toolbox-about .hub-actions button').first().click();
        await page.waitForFunction(()=>document.querySelector('#support-modal img[alt*=微信]')?.naturalWidth>0);
        await page.click('#support-close');
        await page.click('.music-tip-toggle');
        await page.locator('#toolbox-about .hub-actions button').last().click();
        await page.waitForFunction(()=>document.querySelector('#contact-modal img')?.naturalWidth>0);
        await page.click('#contact-close');
    }
    console.log('PASS hub, touch targets, WeChat and Douyin');
    await page.click('.music-tip-toggle');
    await page.click('#hub-diagnostics');
    assert(!await page.isVisible('.mtu-dialog pre'));
    await page.fill('.mtu-dialog textarea','一次测试');
    await page.check('.mtu-dialog input');
    const link=await page.getAttribute('.mtu-dialog a','href');
    assert(new URL(link).searchParams.get('body').includes('Web Audio'));
    await page.click('.mtu-dialog header button');
    assert.equal(await page.evaluate(()=>window.starts),0);
    if (await page.evaluate(()=>!!(window.AudioContext||window.webkitAudioContext)&&!!navigator.mediaDevices)) {
        await page.click('#tuner-mic-retry');
        await page.waitForFunction(()=>window.starts===1&&!document.getElementById('tuner-mic-retry').disabled);
        await page.click('#tuner-mic-retry');
        await page.waitForFunction(()=>window.starts===2&&AudioEngine.micStream?.active);
        await page.click('nav [data-page=settings]');
        await page.waitForFunction(()=>!AudioEngine.micStream);
        console.log('PASS mic denial, retry, release; feedback consent');
    } else {
        await page.click('#tuner-mic-retry');
        await page.waitForFunction(()=>!document.getElementById('tuner-mic-retry').disabled);
        assert.equal(await page.evaluate(()=>!!AudioEngine.ctx),false);
        await page.click('nav [data-page=settings]');
        console.log('PASS 无音频环境可进入设置；该引擎未提供 Web Audio，未测拾音');
    }
    const original=await page.evaluate(()=>{
        CustomTuningLibrary.create('特别的 D',['D2','A2','D3','F#3','A3','D4']);
        Tuner.setA4(443);
        AppShell.setSkin('sea');
        localStorage.setItem('outside-example','unchanged');
        DrumWorkshop.saved['新编排']=DrumWorkshop.defaultState();DrumWorkshop.persist();
        return [CustomTuningLibrary.key,DrumWorkshop.key];
    });
    await page.click('#mtu-backup summary');
    const downloadPromise=page.waitForEvent('download');
    await page.click('#mtu-backup [data-backup]');
    const download=await downloadPromise;
    const data=JSON.parse(fs.readFileSync(await download.path(),'utf8'));
    assert.equal(data.format,'music-toolbox-ultra');
    assert(Object.hasOwn(data.data,original[0])&&Object.hasOwn(data.data,original[1]));
    assert(!Object.hasOwn(data.data,'outside-example')&&!Object.hasOwn(data.data,'music_toolbox_mic_used'));
    await page.evaluate(()=>{CustomTuningLibrary.write([]);Tuner.setA4(440);AppShell.setSkin('glass')});
    const upload=obj=>page.setInputFiles('#mtu-backup input[type=file]',{name:'backup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(obj))});
    await upload({...data,data:{...data.data, 'outside-example':'invalid'}});
    await page.waitForFunction(()=>document.getElementById('toast').textContent.includes('未知设置'));
    assert.equal(await page.evaluate(()=>localStorage.getItem('outside-example')),'unchanged');
    const dialogs=[];page.on('dialog',async d=>{dialogs.push(d.message());await d.accept();});
    const reloaded=page.waitForEvent('load',{timeout:9500});
    await upload(data);
    await reloaded;await ready();
    assert.equal(dialogs.length,1);
    assert.deepEqual(await page.evaluate(()=>[Tuner.a4,CustomTuningLibrary.list()[0]?.name,document.body.dataset.skin,!!DrumWorkshop.saved['新编排'],localStorage.getItem('outside-example')]),[443,'特别的 D','sea',true,'unchanged']);
    console.log('PASS backup file, foreign keys rejected, tuning/arrangement/appearance round trip');
    assert.deepEqual(errors,[]);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
