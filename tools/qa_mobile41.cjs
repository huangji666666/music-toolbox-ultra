// The drum grid measures available room and pages both dimensions.
const assert = require('node:assert/strict');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {version} = require('../version.json');
const engine = process.argv[2] || 'chromium';
const entry = path.resolve(__dirname,'..','Music-Toolbox-Ultra-v'+version+'-Standalone.html');

(async()=>{
    const browser=await require('playwright')[engine].launch({executablePath:process.env[engine.toUpperCase()+'_PATH']});
    try{
        const page=await browser.newPage({viewport:{width:390,height:728},isMobile:true,hasTouch:true});
        const errors=[];
        page.on('pageerror',e=>errors.push(e.message));
        await page.addInitScript(()=>{
            localStorage.setItem('music_toolbox_danmaku_hidden_v21','1');
            if(navigator.mediaDevices)navigator.mediaDevices.getUserMedia=()=>new Promise(()=>{});
        });
        page.setDefaultTimeout(7000);
        await page.goto(pathToFileURL(entry).href);
        await page.waitForSelector('#start-mask',{state:'hidden'});await page.waitForFunction(()=>document.documentElement.dataset.coreReady==='true');
        const go=id=>page.tap('nav [data-page='+id+']');
        const fit=async()=>{
            await page.waitForFunction(()=>document.querySelector('#drum-grid .drum-step')?.offsetWidth>0 &&
                parseInt(document.documentElement.style.getPropertyValue('--viewport-h'))===Math.round(visualViewport.height));
            await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())))));
            const result=await page.evaluate(()=>{
                const box=el=>el.getBoundingClientRect();
                const root=document.getElementById('page-metro');
                const grid=document.getElementById('drum-grid');
                const scope=box(root),table=box(grid.querySelector('table'));
                const problems=[];
                if(root.scrollWidth>root.clientWidth+1 || table.width>grid.clientWidth+1 || table.height>grid.clientHeight+1)problems.push('grid overflow');
                const controls=Array.from(root.querySelectorAll('#drum-workspace :is(button,input,select),.metro-subtabs button')).filter(e=>e.offsetWidth&&!e.disabled);
                for(const control of controls){
                    const rect=box(control),x=rect.left+rect.width/2,y=rect.top+rect.height/2;
                    const name=control.id||control.getAttribute('aria-label')||control.textContent;
                    if(rect.left<scope.left-1||rect.right>scope.right+1)problems.push(name+' overflow');
                    if(control.closest('#drum-grid') && rect.height<43.5)problems.push(name+' short');
                    if(y>scope.top && y<scope.bottom && !control.contains(document.elementFromPoint(x,y)))problems.push(name+' covered');
                }
                return {problems,width:innerWidth,height:innerHeight,scroll:root.scrollHeight-root.clientHeight,rows:DrumWorkshop.visibleRows,cols:DrumWorkshop.visibleCols};
            });
            assert.deepEqual(result.problems,[],JSON.stringify(result));
            assert(result.rows>=1 && result.cols>=3);
            if(result.width>=621 || result.width===390)assert(result.scroll<=2,JSON.stringify(result));
            for(const selector of ['#drum-play','#drum-expand','.drum-primary select','.drum-transport button:last-child','.drum-pages button:last-child']){
                await page.locator(selector).last().tap({trial:true});
            }
            return result;
        };
        await go('metro');
        for(const [width,height] of [[390,728],[728,366],[320,568],[568,320],[640,360],[844,390],[1024,768]]){
            await page.setViewportSize({width,height});
            await page.tap('#metro-tab-basic');
            await page.locator('#play-btn').tap({trial:true});
            const accents=await page.locator('#metro-accent-profile').evaluate(control=>{
                const edit=control.querySelector('button'), select=control.querySelector('select');
                return [edit.offsetWidth,edit.offsetHeight,select.offsetWidth,select.offsetHeight];
            });
            assert(accents.every(n=>n>=44),JSON.stringify({width,height,accents}));
            assert(await page.locator('#page-metro').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
            await page.tap('#metro-tab-drum');
            const result=await fit();
            await page.evaluate(()=>{DrumWorkshop.pageRows(-8);DrumWorkshop.pageSteps(-32);});
            const rows=page.locator('.drum-pages button').nth(1);
            for(let i=0;i<Math.ceil(8/result.rows)-1;i++)await rows.tap();
            const cell=page.locator('#drum-grid [data-row="7"]').last();
            const initial=await cell.getAttribute('aria-pressed');
            await cell.tap();
            assert.notEqual(await cell.getAttribute('aria-pressed'),initial);
            await cell.tap();
            assert.equal(await cell.getAttribute('aria-pressed'),initial);
            await page.locator('.drum-pages button').last().tap();
            assert(await page.evaluate(()=>DrumWorkshop.gridStart>0));
            console.log('PASS '+engine+' '+width+'×'+height+' · '+result.rows+' tracks × '+result.cols+' steps');
        }
        await page.setViewportSize({width:728,height:366});
        await fit();
        await page.evaluate(()=>{DrumWorkshop.pageRows(8);DrumWorkshop.pageSteps(32);});
        const corner=page.locator('#drum-grid [data-row="7"][data-col="31"]');
        await corner.tap({trial:true});
        await page.tap('#drum-expand');
        await page.waitForFunction(()=>DrumWorkshop.expanded);
        await fit();
        await page.tap('#drum-expand');
        await page.waitForFunction(()=>!DrumWorkshop.expanded);
        await fit();
        assert(await corner.isVisible(),'退出展开后应保留第八轨和最后一格');
        await go('practice');
        for(const id of ['#practice-mode-sight','#sight-prev-phrase','#sight-next-phrase','#sight-record'])await page.locator(id).scrollIntoViewIfNeeded();
        await page.locator('#sight-record').tap({trial:true});
        await go('chord');
        for(const which of ['chord','explore']){
            if(which==='explore')await page.locator('.chord-page-tabs button').last().tap();
            const bar=page.locator('#'+which+'-tuning-bar');
            await bar.tap();
            assert.equal(await bar.getAttribute('aria-expanded'),'true');
            await page.keyboard.press('Escape');
            assert.equal(await bar.getAttribute('aria-expanded'),'false');
            await bar.tap();
            await page.locator('.chord-page-tabs button').nth(which==='chord'?0:1).tap();
            assert.equal(await bar.getAttribute('aria-expanded'),'false');
        }
        assert.deepEqual(errors,[]);
        console.log('PASS 展开还原、视唱滚动、调弦弹层退出');
    }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
