/* The diagnostic tap reads the same pre-gain stream as the live tuner.
   Audio stays in memory until the musician chooses a destination. */
window.TunerDiagnostics = (() => {
    'use strict';
    const maxBytes = 32 * 1024 * 1024;
    const maxSeconds = 60;
    const modules = new WeakMap();
    function worklet() {
        class SampleTap extends AudioWorkletProcessor {
            constructor(options) {
                super();
                this.pcm = new Int16Array(options.processorOptions.frames);
                this.cursor = 0;
                this.port.onmessage = () => this.finish();
            }
            finish() {
                if (!this.pcm) return;
                this.port.postMessage({samples:this.pcm.subarray(0,this.cursor),first:this.first},[this.pcm.buffer]);
                this.pcm = null;
            }
            process(inputs) {
                if (!this.pcm) return false;
                const src=inputs[0][0];
                if (!src) return true;
                if (!this.cursor) this.first=currentFrame;
                const n=Math.min(src.length,this.pcm.length-this.cursor);
                for(let i=0;i<n;i++) this.pcm[this.cursor++]=Math.max(-32768,Math.min(32767,Math.round(src[i]*32768)));
                if(this.cursor===this.pcm.length)this.finish();
                return !!this.pcm;
            }
        }
        registerProcessor('mtu-sample-tap',SampleTap);
    }
    async function prepare(ctx) {
        if (!ctx?.audioWorklet || !window.AudioWorkletNode) return false;
        if (!modules.has(ctx)) {
            const blob = new Blob(['('+worklet.toString()+')()'], {type:'text/javascript'});
            const url=URL.createObjectURL(blob);
            modules.set(ctx,ctx.audioWorklet.addModule(url).then(()=>true,()=>false).finally(()=>URL.revokeObjectURL(url)));
        }
        return modules.get(ctx);
    }
    function webCapture(seconds,modern,signal) {
        const {ctx,micSourceNode:source,micStream}=AudioEngine, track=micStream?.getAudioTracks()[0];
        if (!source || !track || track.readyState!=='live' || ctx?.state!=='running') throw Error('麦克风未就绪，请重新连接');
        const rate=ctx.sampleRate, frames=Math.round(seconds*rate);
        const node=modern?new AudioWorkletNode(ctx,'mtu-sample-tap',{
            channelCount:1,channelCountMode:'explicit',numberOfOutputs:0,processorOptions:{frames}
        }):ctx.createScriptProcessor(2048,1,1);
        const requested=ctx.currentTime;
        return new Promise((resolve,reject)=>{
            let timer, stop;
            const finish=(samples,first,error)=>{
                clearTimeout(timer);
                track.removeEventListener('ended',lost);
                signal.removeEventListener('abort',stop);
                if(modern)node.port.close();
                else node.onaudioprocess=null;
                try{source.disconnect(node);}catch{} // The tuner can have detached the source first.
                node.disconnect();
                if(error)reject(error);
                else resolve({samples,rate,metadata:{tap:modern?'AudioWorklet':'ScriptProcessor',
                    firstContextFrame:first,requestedContextTime:requested}});
            };
            const lost=()=>finish(null,0,Error('输入已断开，请检查麦克风'));
            if(modern){
                node.port.onmessage=e=>finish(e.data.samples,e.data.first);
                node.onprocessorerror=lost;
                stop=()=>node.port.postMessage('stop');
            }else{
                // Compatibility only: legacy WebViews can forbid loading a worklet.
                const pcm=new Int16Array(frames);
                let cursor=0;
                stop=()=>finish(pcm.subarray(0,cursor),null);
                node.onaudioprocess=e=>{
                    const src=e.inputBuffer.getChannelData(0);
                    for(let i=0;i<src.length&&cursor<frames;i++)pcm[cursor++]=Math.max(-32768,Math.min(32767,Math.round(src[i]*32768)));
                    if(cursor===frames)stop();
                };
                node.connect(ctx.destination); // The output buffer remains silent.
            }
            track.addEventListener('ended',lost,{once:true});
            signal.addEventListener('abort',stop,{once:true});
            timer=setTimeout(lost,seconds*1000+3000);
            source.connect(node);
        });
    }

    function snapshot(){
        const a=AudioEngine, d=UltraEntry.device()||{}, native=!!window.UltraPitch?.active;
        const track=a.micStream?.getAudioTracks()[0]?.getSettings?.()||{};
        const input={};
        for(const key of ['sampleRate','channelCount','sampleSize','echoCancellation','autoGainControl','noiseSuppression','latency']){
            if(track[key]!==undefined)input[key]=track[key];
        }
        const device={model:d.model,android:d.android,abi:d.abi,webview:d.webview,screenHz:d.hz,preferredHz:d.preferredHz,frames:d.frames,output:d.output,
            platform:TunerAssist.device().label,viewport:[innerWidth,innerHeight,devicePixelRatio]};
        const engine=native?'Rust':(a.micStream?.active?'Web Audio':'未启用');
        const audio={engine,rate:native?UltraPitch.sampleRate:a.ctx?.sampleRate,input,
            baseLatency:a.ctx?.baseLatency,outputLatency:a.ctx?.outputLatency,backend:a.captureBackend,profile:a.captureProfile,algorithm:TunerAssist.mode,
            gain:a.inputGain*a.captureProfiles[a.captureProfile].inputBoost,gainMode:Tuner.gainMode,gate:Tuner.gateThreshold,
            analysisFloor:Tuner.analysisFloor(),
            intervalMs:Tuner.analysisIntervalMs===100?32:Tuner.analysisIntervalMs,fftSize:a.fftSize};
        const tuning={a4:Tuner.a4,instrument:Tuner.mode,capo:GlobalCapo.mode,fret:GlobalCapo.fret,
            strings:Tuner.targetStrings.map((s,i)=>({number:Tuner.targetStrings.length-i,note:midiToName(s.midi),midi:s.midi}))};
        return {device,audio,tuning};
    }

    // Pick a sustained pitch before consulting the tuning. A single loud
    // subharmonic can pass the gate without ever reaching the needle.
    const near=(a,b)=>Math.abs(1200*Math.log2(a/b))<=45;
    function stableRuns(points,qualifies,gap){
        const runs=[];
        let run;
        for(const point of points){
            if(!qualifies(point.row))continue;
            if(!run||point.part!==run.part||point.ms-run.end>gap||!near(point.hz,run.hz)){
                run={start:point.ms,hz:point.hz,part:point.part,values:[]};
                runs.push(run);
            }
            run.end=point.ms;
            run.values.push(point.hz);
        }
        return runs.filter(r=>r.values.length>=3&&r.end-r.start>=55);
    }
    function summarizeStrings({samples,rate,pitches,tuning,guide,audio},tracked){
        const strings=[];
        if(!guide.step&&!guide.marks)return strings;
        // A native end sample is exact even if the UI received it late.
        const gap=[250,500].includes(audio?.intervalMs)?audio.intervalMs+160:160;
        let part=0;
        const points=pitches.filter(row=>row[1]>0).map(row=>{
            const sample=row[14]??row[0]*rate/1000;
            while(audio?.segments?.[part+1]?.wavOffset<sample)part++;
            return {ms:sample*1000/rate,part,hz:row[1],row};
        });
        // Pre-.45 reports assigned strings to fixed time slots. New reports
        // mark actual boundaries in the joined WAV, regardless of pauses.
        const marks=guide.marks||tuning.strings.map((s,i)=>({number:s.number,wavOffset:i*guide.step*rate}));
        let tail;
        for(const [i,mark] of marks.entries()){
            const string=tuning.strings.find(s=>s.number===mark.number);
            const start=mark.wavOffset*1000/rate;
            const next=marks[i+1]?.wavOffset??(guide.step?mark.wavOffset+guide.step*rate:samples.length);
            const end=Math.min(samples.length,next)*1000/rate;
            if(start>=end)break;
            const group=points.filter(p=>p.ms>start&&p.ms<=end);
            const row={number:string.number,note:string.note,seconds:(end-start)/1000,candidates:group.length,
                passed:group.filter(p=>p.row[4]).length,accepted:tracked?group.filter(p=>p.row[15]).length:null,
                count:0,hz:null,cents:null,evidence:'none'};
            strings.push(row);
            // Do not mistake the previous string's tail for a new attack.
            // Keep a continuous tone measurable but flag it as carried over.
            let best;
            for(const [evidence,qualifies] of [
                ['accepted',r=>r[15]===1],['passed',r=>r[4]===1],['candidate',r=>r[4]||r[3]>=.8]
            ]){
                for(const run of stableRuns(group,qualifies,gap)){
                    const continued=run.part===tail?.part&&run.start-tail.ms<=gap&&near(tail.hz,run.hz);
                    const span=run.end-run.start;
                    if(!best||(best.continued&&!continued)||(best.continued===continued&&span>best.span))
                        best={run,evidence,continued,span};
                }
                if(best&&!best.continued)break;
            }
            tail=group[group.length-1];
            if(!best)continue;
            const {run,evidence,continued}=best;
            const values=run.values.sort((a,b)=>a-b);
            const hz=values[Math.floor(values.length/2)];
            const target=tuning.a4*2**((string.midi-69)/12);
            Object.assign(row,{count:values.length,hz,cents:Math.round(1200*Math.log2(hz/target)),
                evidence,continued,startMs:run.start,endMs:run.end});
        }
        return strings;
    }
    function summarize(data){
        const {samples,rate,frames,pitches}=data;
        const tracked=data.schema!==1&&(pitches.length===0||pitches.some(row=>row[15]!=null));
        const strings=summarizeStrings(data,tracked);
        let peak=0,power=0,clipped=0;
        for(const sample of samples){
            peak=Math.max(peak,Math.abs(sample));power+=sample*sample;
            if(Math.abs(sample)>=32767)clipped++;
        }
        const intervals=frames.slice(1).map((row,i)=>row[0]-frames[i][0]).filter(n=>n>0).sort((a,b)=>a-b);
        const time=intervals.reduce((sum,n)=>sum+n,0);
        const rms=Math.sqrt(power/samples.length)/32768;
        const range=i=>{
            const values=pitches.map(row=>row[i]).filter(Number.isFinite);
            return values.length?[Math.min(...values),Math.max(...values)]:null;
        };
        const passed=pitches.filter(row=>row[4]).length;
        return {rate,seconds:samples.length/rate,strings,peak:peak/32768,rms,clipped,detected:passed,analyzed:pitches.length,
            candidates:pitches.filter(row=>row[1]>0).length,passed,
            accepted:tracked?pitches.filter(row=>row[15]).length:null,
            gate:range(5),noiseFloor:range(16),gain:range(17),
            drawingFps:time?Math.round(intervals.length*1000/time):null,
            frameP95ms:intervals.length?+intervals[Math.ceil(intervals.length*.95)-1].toFixed(2):null,
            longFrames:intervals.filter(ms=>ms>33.34).length};
    }
    // Re-run the two period estimators over exactly the same samples, without
    // touching the live analyser or feeding a recording into the microphone.
    async function compare({samples,rate,audio},signal){
        const engine=Object.create(AudioEngine);
        engine.yinDiff=new Float32Array(0);
        engine.analyser=null;
        engine.captureProfile=audio.profile;
        const width=4096*2**Math.max(0,Math.ceil(Math.log2(rate/48000)));
        const pcm=new Float32Array(width), gain=audio.gain/32768, rows=[];
        let validA=0,validB=0,pairs=0,similar=0,deadline=performance.now()+6;
        for(let end=width;end<=samples.length;end+=Math.round(rate*.08)){
            if(signal.aborted)return null;
            for(let i=0;i<width;i++)pcm[i]=samples[end-width+i]*gain;
            const a=engine.periodicPitch(pcm,rate,26,4500,true,audio.analysisFloor),b=engine.periodicPitch(pcm,rate,26,4500,false);
            if(a.valid)validA++;
            if(b.valid)validB++;
            const diff=a.valid&&b.valid?1200*Math.log2(a.freq/b.freq):null;
            if(diff!==null){pairs++;if(Math.abs(diff)<=5)similar++;}
            rows.push([Math.round(end*1000/rate),a.valid?a.freq:null,b.valid?b.freq:null,diff]);
            if(performance.now()>deadline){
                await new Promise(resolve=>setTimeout(resolve,0));
                deadline=performance.now()+6;
            }
        }
        return {rows,validA,validB,pairs,similar};
    }
    // A fixed gain for the whole preview preserves the relative loudness of
    // strings. Short knocks cannot set it; the soft knee only limits playback.
    function previewGain(samples,rate){
        const width=Math.round(rate*.02),levels=[];
        for(let i=0;i<samples.length;i+=width){
            let sum=0;
            const end=Math.min(i+width,samples.length);
            for(let j=i;j<end;j++)sum+=samples[j]*samples[j];
            levels.push(Math.sqrt(sum/(end-i))/32768);
        }
        levels.sort((a,b)=>a-b);
        const level=levels[Math.floor(levels.length*.85)];
        return level>.00025?Math.max(1,Math.min(16,.075/level)):1;
    }
    function wav(samples,rate,preview){
        const bytes=new ArrayBuffer(44+samples.length*2), view=new DataView(bytes);
        const tag=(i,s)=>{for(const c of s)view.setUint8(i++,c.charCodeAt(0));};
        tag(0,'RIFF');view.setUint32(4,bytes.byteLength-8,true);tag(8,'WAVEfmt ');
        view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);
        view.setUint32(24,rate,true);view.setUint32(28,rate*2,true);view.setUint16(32,2,true);view.setUint16(34,16,true);
        tag(36,'data');view.setUint32(40,samples.byteLength,true);
        for(let i=0;i<samples.length;i++){
            let value=samples[i];
            if(preview){
                const amplitude=Math.abs(value)*preview/32768;
                const excess=amplitude-.4;
                const limited=excess>0?.4+excess/(1+excess/.32):amplitude;
                value=Math.round(Math.sign(value)*limited*32768);
            }
            view.setInt16(44+2*i,value,true);
        }
        return bytes;
    }
    let loading;
    function zipModule(){
        if(window.JSZip)return Promise.resolve(window.JSZip);
        if(!loading)loading=new Promise((resolve,reject)=>{
            const script=document.createElement('script'),local=document.getElementById('zip-source');
            const fail=()=>{loading=null;reject(Error('无法加载反馈打包工具'));};
            const done=()=>window.JSZip?resolve(window.JSZip):fail();
            if(local){script.textContent=local.textContent;document.head.append(script);done();}
            else{script.onload=done;script.onerror=fail;script.src='./assets/jszip-3.10.1.min.js';document.head.append(script);}
        });
        return loading;
    }
    const legacyPitch=['pitch.csv','ms,hz,rms,confidence,valid,gate,sampleEnd,sequence,ageLowerBoundMs,hybrid,readMs,analyzedMs,postedMs,receivedMs,wavEndSample'];
    const tables={
        pitches:['pitch.csv',legacyPitch[1]+',accepted,noiseFloor,gain,autoGainMode'],
        frames:['animation.csv','ms,angleDeg,targetDeg,displayHz,cents,nearestString,lockedString'],
        comparison:['comparison.csv','ms,standardHz,wideHz,differenceCents']
    };
    function csv([,header],rows) {
        return header+'\n'+rows.map(row=>row.map(v=>v==null?'':+v.toFixed(6)).join(',')).join('\n');
    }
    async function archive(session,description,includeDevice){
        const Zip=await zipModule(),zip=new Zip();
        const put=(name,data)=>zip.file(name,JSON.stringify(data,null,2));
        const {samples,rate,device,audio,tuning,summary,created,guide,version,frames,pitches,comparison}=session;
        const schema=session.schema??2;
        put('report.json',{format:'mtu-diagnostic',schema,version,created,description,guide,summary});
        // Hardware geometry is optional, just like the device model. Filter
        // only the exported copy so changing consent never mutates a session.
        zip.file('audio.json',JSON.stringify({...audio,tuning},
            includeDevice?null:(key,value)=>key==='activeMicrophones'?undefined:value,2));
        if(includeDevice)put('device.json',device);
        zip.file('recording.wav',wav(samples,rate));
        zip.file('pitch.csv',csv(schema===1?legacyPitch:tables.pitches,pitches));
        zip.file('animation.csv',csv(tables.frames,frames));
        if(comparison)zip.file('comparison.csv',csv(tables.comparison,comparison.rows));
        return zip.generateAsync({type:'blob',compression:'STORE'});
    }
    async function read(file){
        const invalid=()=>{throw Error('请使用音乐工具箱导出的完整采样 ZIP');};
        if(file.size>maxBytes||!file.size)invalid();
        const Zip=await zipModule();
        const bytes=await file.arrayBuffer();
        const zip=await Zip.loadAsync(bytes);
        const names=Object.keys(zip.files),allowed=['report.json','audio.json','device.json','recording.wav',...Object.values(tables).map(([name])=>name)];
        if(names.some(name=>!allowed.includes(name)||zip.files[name]._data?.compression?.magic!=='\x00\x00'))invalid();
        // Only our stored (uncompressed) entries are read. No files are extracted to disk.
        async function get(name,limit,type='string'){
            const item=zip.file(name),data=item?._data;
            if(!data||data.compressedSize>limit||data.compressedSize!==data.uncompressedSize)invalid();
            return item.async(type);
        }
        const report=JSON.parse(await get('report.json',65536)),audio=JSON.parse(await get('audio.json',1024*1024));
        const device=zip.file('device.json')?JSON.parse(await get('device.json',65536)):{};
        if(!device||Array.isArray(device)||typeof device!=='object'||typeof report.version!=='string'||report.description?.length>1200||
            !Object.hasOwn(AudioEngine.captureProfiles,audio.profile)||!Array.isArray(audio.segments)||!audio.segments.length)invalid();
        const {tuning}=audio;
        if(report?.format!=='mtu-diagnostic'||![1,2].includes(report.schema)||typeof report.description!=='string'||
            !Number.isFinite(tuning?.a4)||tuning.a4<=0||![0,1,2].includes(report.guide?.step)||
            !Array.isArray(tuning.strings)||tuning.strings.length>16||
            !tuning.strings.every(s=>Number.isInteger(s?.number)&&typeof s.note==='string'&&s.note.length<24&&Number.isFinite(s.midi))||
            !Number.isFinite(audio.gain)||audio.gain<0||audio.gain>100||
            (audio.analysisFloor!=null&&(!Number.isFinite(audio.analysisFloor)||audio.analysisFloor<0||audio.analysisFloor>1)))invalid();
        const buffer=await get('recording.wav',44+192000*maxSeconds*2,'arraybuffer'),v=new DataView(buffer);
        if(v.byteLength<=44||v.byteLength%2||v.getUint32(0)!==0x52494646||v.getUint32(8)!==0x57415645||
            v.getUint32(4,true)!==v.byteLength-8||v.getUint32(12)!==0x666d7420||v.getUint32(36)!==0x64617461||
            v.getUint16(20,true)!==1||v.getUint16(22,true)!==1||v.getUint16(34,true)!==16||
            v.getUint32(40,true)!==v.byteLength-44)invalid();
        const rate=v.getUint32(24,true),samples=new Int16Array(buffer,44);
        if(rate<8000||rate>192000||samples.length>rate*maxSeconds)invalid();
        let end=0;
        for(const part of audio.segments){
            if(part.wavOffset!==end||!Number.isInteger(part.length)||part.length<0)invalid();
            end+=part.length;
        }
        if(end!==samples.length)invalid();
        const {marks}=report.guide;
        if(marks!==undefined){
            if(report.guide.step!==0||!Array.isArray(marks)||!marks.length||marks.length>tuning.strings.length||
                marks[0]?.wavOffset!==0)invalid();
            const first=tuning.strings.findIndex(s=>s.number===marks[0].number);
            if(first<0||first+marks.length>tuning.strings.length)invalid();
            const boundaries=new Set(audio.segments.map(s=>s.wavOffset));
            for(const [i,mark] of marks.entries()){
                if(mark?.number!==tuning.strings[first+i].number||!boundaries.has(mark.wavOffset)||
                    mark.wavOffset>=samples.length||(i&&mark.wavOffset<=marks[i-1].wavOffset))invalid();
            }
        }
        async function rows([name,header]){
            const [first,...lines]=(await get(name,2000000)).trim().split('\n');
            const count=header.split(',').length;
            if(first!==header||lines.length>16000)invalid();
            return lines.map(line=>{
                const cells=line.split(',').map(v=>v===''?null:Number(v));
                if(cells.length!==count||cells.some(x=>x!==null&&!Number.isFinite(x))||cells[0]===null)invalid();
                return cells;
            });
        }
        const pitches=await rows(report.schema===1?legacyPitch:tables.pitches);
        for(const row of pitches){
            if(![0,1].includes(row[4])||row[15]===1&&(!row[4]||!(row[1]>0))||
                ![15,18].every(i=>row[i]==null||row[i]===0||row[i]===1)||
                (row[14]!=null&&(!Number.isInteger(row[14])||row[14]<=0||row[14]>samples.length)))invalid();
        }
        const data={samples,rate,schema:report.schema,pitches,frames:await rows(tables.frames),
            audio,tuning,device,description:report.description,version:report.version,created:report.created,guide:report.guide,imported:true};
        if(zip.file('comparison.csv')){
            const list=await rows(tables.comparison);
            data.comparison={rows:list,validA:list.filter(row=>row[1]!=null).length,validB:list.filter(row=>row[2]!=null).length,
                pairs:list.filter(row=>row[3]!=null).length,similar:list.filter(row=>row[3]!=null&&Math.abs(row[3])<=5).length};
        }
        // Validate CRC only after bounding all entries and rejecting compression.
        await Zip.loadAsync(bytes,{checkCRC32:true});
        data.summary=summarize(data);
        return data;
    }
    return {maxSeconds,prepare,webCapture,snapshot,summarize,compare,previewGain,wav,archive,read};
})();
