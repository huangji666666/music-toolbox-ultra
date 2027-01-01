const assert=require('node:assert/strict');
const fs=require('node:fs'), http=require('node:http'), path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium,webkit}=require('playwright');
const root=path.resolve(__dirname,'..'), site=path.join(root,'dist');
const out=process.env.SHOTS;
const server=http.createServer((req,res)=>{
 const url=new URL(req.url,'http://localhost'),file=path.resolve(site,'.'+(url.pathname==='/'?'/index.html':url.pathname));
 if(!file.startsWith(site+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile())return res.writeHead(404).end();
 res.setHeader('Content-Type',({'.js':'text/javascript','.html':'text/html','.css':'text/css','.json':'application/json','.svg':'image/svg+xml','.wav':'audio/wav'})[path.extname(file)]||'application/octet-stream');fs.createReadStream(file).pipe(res);
});
async function check(browser,url,mode){
 const ctx=await browser.newContext({viewport:{width:390,height:844},deviceScaleFactor:2,serviceWorkers:'block'});
 try{
 const page=await ctx.newPage(),errors=[];page.setDefaultTimeout(6000);
 page.on('pageerror',e=>errors.push(String(e)));
 page.on('console',e=>{if(e.type()==='warning'&&/shader|INVALID|ERROR/.test(e.text()))console.log(e.text())});
 if(mode==='file')await ctx.setOffline(true);
 await page.addInitScript(noGL=>{
  window.stats={draws:0,contexts:0,links:0,frames:[],px:0,uploads:0};
  if(navigator.mediaDevices)navigator.mediaDevices.getUserMedia=async()=>{throw new DOMException('test','NotAllowedError')};
  const get=HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext=function(type,...opts){
    if(type==='webgl2'&&noGL)return null;
    const gl=get.call(this,type,...opts);
    if(type==='webgl2'&&gl&&!gl.counted){gl.counted=true;stats.contexts++;const draw=gl.drawArrays.bind(gl);
      const upload=gl.texImage2D.bind(gl);
      const link=gl.linkProgram.bind(gl);
      gl.linkProgram=(...args)=>{stats.links++;return link(...args)};
      gl.texImage2D=(...args)=>{stats.uploads++;return upload(...args)};
      gl.drawArrays=(...args)=>{stats.draws++;stats.px=gl.canvas.width*gl.canvas.height;stats.frames.push(performance.now());draw(...args)};
    }
    return gl;
  };
 },mode==='fallback');
 if(mode==='site')await page.addInitScript(()=>localStorage.setItem('music_toolbox_glass','off')); 
 await page.goto(url);
 const shot=async label=>{if(out)await page.screenshot({path:path.join(out,label+'.png'),scale:'css'})};
 const draws=()=>page.evaluate(()=>stats.draws);
 const still=async()=>{await page.waitForTimeout(980);const n=await draws();await page.waitForTimeout(300);assert.equal(await draws(),n)};
 const go=name=>page.evaluate(n=>App.goPage(n),name);
 if(mode==='lab'||mode==='webkit'){
   await page.waitForSelector('.lg-scene.lg-ready,.lg-lab [role=status]');
   if(await page.locator('.lg-lab [role=status]').count()){assert.equal(mode,'webkit');console.log(mode,'WebGL2 fallback');return;}
   await page.waitForFunction(()=>stats.draws>=4);await page.getByText('暂停滚动').click();await still();await shot('lab-'+mode);
   assert.deepEqual(await page.locator('.lg-scene').evaluateAll(els=>els.map(el=>getComputedStyle(el).backgroundImage!=='none')),[true,true],'保留两张对照标尺');
   assert.equal(await page.evaluate(()=>stats.uploads),1,'仅标尺需要纹理采样');
   const before=await draws();await page.getByText('融合',{exact:true}).click();await still();assert(await draws()>before);await shot('merge-'+mode);
   await page.getByText('继续滚动').click();await page.waitForFunction(n=>stats.draws>n+3,await draws());
   await page.emulateMedia({reducedMotion:'reduce'});await still();
   console.log(mode,await page.evaluate(()=>({draws:stats.draws,pixels:stats.px,errors:document.querySelectorAll('[role=status]').length})));assert.deepEqual(errors,[]);return;
 }
 await page.waitForSelector('#start-mask',{state:'hidden'});await page.waitForFunction(()=>document.documentElement.dataset.coreReady==='true');await page.waitForFunction(()=>App._readyV34&&!App._suppressSaveV34);
 await go('metro');await page.waitForTimeout(1300);
 if(mode==='site')assert.equal(await page.evaluate(()=>!!window.UltraGlass||stats.contexts>0),false);
 else assert(await page.evaluate(()=>document.body.classList.contains('glass-controls')&&document.querySelector('#glass-enabled').checked));
 const cdp=await ctx.newCDPSession(page);await cdp.send('Performance.enable');
 async function metrics(){await cdp.send('HeapProfiler.collectGarbage');const m=(await cdp.send('Performance.getMetrics')).metrics;return Object.fromEntries(m.map(o=>[o.name,o.value]))}
 const baseline=await metrics();
 const trials=async()=>{
  const before=await metrics(),frames=await page.evaluate(async()=>{
    stats.frames=[];const frames=[];let last=performance.now();
    for(let i=0;i<4;i++){
      document.getElementById(i%2?'metro-tab-basic':'metro-tab-drum').click();
      const end=performance.now()+600;
      while(performance.now()<end){await new Promise(requestAnimationFrame);const t=performance.now();frames.push(t-last);last=t;}
    }
    frames.sort((a,b)=>a-b);return {p95:frames[Math.floor(.95*frames.length)],draws:stats.frames.length,pixels:stats.px};
  });const after=await metrics();return {...frames,cpuMs:Math.round(1000*(after.TaskDuration-before.TaskDuration)),heapDelta:after.JSHeapUsedSize-baseline.JSHeapUsedSize};
 };
 if(mode==='site')console.log('off',await trials());
 await go('settings');await page.locator('#shell-appearance summary').first().click();await page.locator('#glass-enabled').check();await page.waitForFunction(()=>!!window.UltraGlass);
 await go('metro');
 if(mode==='fallback'){
   await page.waitForFunction(()=>document.body.classList.contains('glass-controls')); assert.equal(await page.locator('.lg-layer').count(),0);await page.locator('#metro-tab-drum').click();assert(await page.locator('#drum-workshop').isVisible());console.log('no GL: lightweight buttons and tabs work');assert.deepEqual(errors,[]);return;
 }
 await page.waitForSelector('.metro-subtabs.lg-ready');await still();await shot('metro-'+mode);
 if(mode==='site')console.log('on',await trials());
 await page.locator('#metro-tab-drum').click();await still();assert(await page.locator('#drum-workshop').isVisible());
 await page.evaluate(()=>App.setTheme('dark'));await page.waitForSelector('.metro-subtabs.lg-ready');await page.waitForTimeout(240);await shot('dark-'+mode);
 await page.evaluate(()=>AppShell.setMotion('reduced'));await still();const start=await draws();
 await page.locator('#metro-tab-basic').click();await still();
 assert.equal(await draws()-start,1,'减少动效时一次绘制切换选中项');
 await page.evaluate(()=>AppShell.setMotion('auto'));
 await go('instrument');await page.waitForSelector('.board-tabs.lg-ready');await page.locator('[data-board-tab=game]').click();await still();assert(await page.locator('#game-flyout').isVisible());await page.keyboard.press('Escape');await shot('game-'+mode);
 const loss=await page.evaluate(()=>{const canvas=document.querySelector('.lg-layer canvas');window.ext=canvas.getContext('webgl2').getExtension('WEBGL_lose_context');ext?.loseContext();return !!ext});
 if(loss){await page.waitForSelector('.lg-lost');await page.evaluate(()=>ext.restoreContext());await page.waitForSelector('.board-tabs.lg-ready')}
 const pipelines=()=>page.evaluate(()=>[stats.contexts,stats.links]);
 const warm=await pipelines();
 for(const key of ['metro','chord','instrument','practice','metro','chord','instrument','practice']){
   await go(key);await page.waitForSelector('.page.active .lg-ready');
 }
 assert.deepEqual(await pipelines(),warm,'八次标签切换无新 WebGL 上下文与程序链接');
 for(const key of ['tuner','metro','chord','instrument','practice','ear','circle','theory','settings']){
   await go(key);await page.waitForTimeout(320);
   if(['metro','chord','instrument','practice','ear','circle'].includes(key)){
     const tab=page.locator('.page.active .lg-ready');
     assert.equal(await tab.evaluate(el=>getComputedStyle(el).backgroundImage),'none',key+' 标签轨道应无图案');
     assert.equal(await tab.locator('canvas').count(),1);
   }
   const controls=await page.evaluate(()=>{
    const nodes=Array.from(document.querySelectorAll('button,.nav-item,.tuning-bar,.tuning-card,summary')).filter(e=>e.getClientRects().length&&e.offsetWidth>0);
    const misses=nodes.filter(e=>!e.closest('.lg-ready')&&![null,'::before','::after'].some(part=>getComputedStyle(e,part).backgroundImage.includes('blob:')));
    return {uncovered:misses.map(e=>e.outerHTML.slice(0,90)),count:nodes.length,live:document.querySelectorAll('.lg-layer canvas').length};
   });
   assert.deepEqual(controls.uncovered,[],key+' '+JSON.stringify(controls));assert(controls.count>9&&controls.live<=1);
   console.log(key,controls.count,'controls, live canvas',controls.live);
 }
 assert.equal(await page.evaluate(()=>stats.uploads),0,'页面切换和主题切换不再上传图案');
 await page.waitForSelector('.lg-layer',{state:'detached'});await page.locator('#glass-compare').click();await page.waitForSelector('.lg-scene.lg-ready');await page.getByText('暂停滚动').click();await shot('dialog-'+mode);
 await page.getByLabel('关闭对照').click();await page.waitForSelector('.lg-dialog',{state:'detached'});await page.locator('#glass-enabled').uncheck();await go('metro');await still();assert.equal(await page.locator('.lg-layer').count(),0);
 console.log(mode,'context recovery',loss,'errors',errors);assert.deepEqual(errors,[]);
 }finally{await ctx.close()}
}
(async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port+'/';
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--enable-unsafe-swiftshader']});
 try{for(const mode of (process.argv.length>2?process.argv.slice(2):['site','file','fallback','lab']))await check(browser,mode==='file'?pathToFileURL(path.join(root,fs.readdirSync(root).find(x=>x.endsWith('-Standalone.html')))).href:base+(mode==='lab'?'glass.html':''),mode)}finally{await browser.close()}
 if(process.env.WEBKIT_PATH){const w=await webkit.launch({executablePath:process.env.WEBKIT_PATH});try{await check(w,base+'glass.html','webkit')}finally{await w.close()}}
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{server.close();server.closeAllConnections()});
