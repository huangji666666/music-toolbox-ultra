const {chromium}=require('playwright');const {pathToFileURL}=require('url');const path=require('path');
(async()=>{const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});try{
 const page=await browser.newPage();for(const dir of process.argv.slice(2)){
 await page.goto(pathToFileURL(path.resolve(dir,'index.html')).href);
 const perf=await page.evaluate(async ({offset,dense})=>{
  const a=AudioEngine,sr=48000;a.ctx=new OfflineAudioContext(1,4096,sr);a.analyser=a.ctx.createAnalyser();a.setBufferQuality('high');TunerAssist.active='hybrid';
  const entries=[];
  for(const {root,asset} of GUITAR_SAMPLE_ROOTS){
   const sound=await a.decodeEmbeddedSample(asset);if(!sound)throw Error('sample '+asset);
   const data=sound.getChannelData(0);const start=data.findIndex(x=>Math.abs(x)>.002);
   const hz=440*Math.pow(2,(root-69)/12);
   for(const t of dense?Array.from({length:45},(_,i)=>.09+i*.01):[.10,.15,.20,.25,.30,.35,.40,.45,.50]){
    const end=Math.round((t+offset)*sr)+start;if(end>data.length)continue;
    a.timeBuf.set(data.subarray(end-a.timeBuf.length,end));
    const r=a.detectPitch(sr,26,4500);const error=r.valid?1200*Math.log2(r.freq/hz):null;
    entries.push({asset,t,error});
   }
  }
  const valid=entries.filter(x=>x.error!==null),sorted=valid.map(x=>Math.abs(x.error)).sort((x,y)=>x-y);
  const measures={};let seed=4556;
  for(const hz of [0,27.5,82.407,440,4186,-1]){
   const b=a.timeBuf;for(let i=0;i<b.length;i++)b[i]=hz===-1?((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296-.5)*.25:.2*Math.sin(2*Math.PI*i*hz/sr);
   for(let i=0;i<15;i++)a.detectPitch(sr,26,4500);
   const times=[];for(let j=0;j<7;j++){const start=performance.now();for(let i=0;i<25;i++)a.detectPitch(sr,26,4500);times.push((performance.now()-start)/25)}
   measures[hz]=Number(times.sort((x,y)=>x-y)[3].toFixed(3));
  }
  return {guitar:GUITAR_SAMPLE_ROOTS.length,total:entries.length,valid:valid.length,median:sorted[Math.floor(sorted.length/2)],p95:sorted[Math.floor(sorted.length*.95)],within5:sorted.filter(x=>x<=5).length,within50:sorted.filter(x=>x<=50).length,outliers:valid.filter(x=>Math.abs(x.error)>50).map(x=>[x.asset,x.t,Math.round(x.error)]).slice(0,10),ms:measures};
 },{offset:Number(process.env.OFFSET||0),dense:!!process.env.DENSE});console.log(dir,JSON.stringify(perf));
 }
}finally{await browser.close()}})();
