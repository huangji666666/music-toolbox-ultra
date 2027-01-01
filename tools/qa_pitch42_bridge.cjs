/* Native channel contract test, not a hardware recording test.
 * Chromium supplies a synthetic MediaStream. Android metadata and PCM messages
 * are replayed here. Native buffering and Android packaging have separate checks. */
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {chromium} = require('playwright');

async function main() {
    const browser = await chromium.launch({
        executablePath:process.env.CHROMIUM_PATH,
        headless:true,
        args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']
    });
    try {
        const page = await browser.newPage({viewport:{width:390,height:750}});
        const root = process.cwd();
        const origin = 'https://appassets.androidplatform.net';
        const errors = [];
        page.on('pageerror',error=>errors.push(error.message));
        page.on('console',msg=>{if (msg.type()==='error') errors.push(msg.location().url+' '+msg.text().slice(0,250));});
        page.setDefaultTimeout(5000);
        await page.route('**/*',route=>{
            const url = new URL(route.request().url());
            const file = path.resolve(root,'.'+(url.pathname==='/'?'/index.html':url.pathname));
            if (url.origin !== origin || !file.startsWith(root+path.sep) || !fs.existsSync(file)) return route.abort();
            return route.fulfill({path:file});
        });
        await page.addInitScript(()=>localStorage.setItem('music_toolbox_welcomed','1'));
        await page.goto(origin+'/');
        await page.waitForFunction(()=>window.UltraEntry && App._readyV34);
        await page.addScriptTag({path:path.resolve('android/src/main/res/raw/pitch_state.js')});
        await page.evaluate(()=>{
            const c = new MessageChannel();
            const option = document.getElementById('native-pitch-enabled');
            if (!option?.checked) throw new Error('Native driver must default to on');
            // Events from a webpage have a source and cannot replace the port.
            dispatchEvent(new MessageEvent('message',{data:'ultra:pitch',source:window,ports:[c.port2]}));
            if (window.UltraPitch) throw new Error('Accepted a page-supplied channel');
            const qa = window.qa = {
                log:[], conflicts:[], id:0, deny:false,
                send(data){c.port1.postMessage(JSON.stringify(data));},
                prefer(value) {
                    if (option.checked !== value) option.click();
                    if ((localStorage.getItem('mtu_native_pitch_v42') !== '0') !== value) {
                        throw new Error('Preference not saved');
                    }
                },
                close(reason='stopped') {
                    const id=this.id;
                    this.id=0;
                    this.send({op:'closed',id,reason});
                },
                frame(freq=110,id=this.id) {
                    this.send({op:'frame',id,rate:48000,hybrid:this.hybrid,
                        freq,confidence:freq ? .998 : 0,rms:freq ? .4 : 0,
                        sequence:15,sampleEnd:32000,readMs:10500,analyzedMs:10501,postedMs:10502});
                }
            };
            const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
            navigator.mediaDevices.getUserMedia = async constraints => {
                qa.log.push({op:'web'});
                if (qa.id) qa.conflicts.push('web opened during native capture');
                if (qa.deny) throw new DOMException('Test user declined','NotAllowedError');
                qa.stream=await gum(constraints);
                return qa.stream;
            };
            c.port1.onmessage = event => {
                const msg=JSON.parse(event.data);
                qa.log.push(msg);
                if (msg.op==='start') {
                    if (qa.stream?.active || qa.id) qa.conflicts.push('overlapping microphone owners');
                    qa.id=msg.id;
                    qa.hybrid=msg.hybrid;
                    if (qa.fail) qa.close('input');
                    else if (!qa.holdStart) qa.frame();
                }
                if (msg.op==='stop' && !qa.holdStop) qa.close();
                if (msg.op==='configure') qa.hybrid=msg.hybrid;
                if (msg.op==='capture') qa.token=msg.token;
                if (msg.op==='captureStop' || (msg.op==='capture' && !qa.holdTake)) {
                    const sampleCount=msg.op==='captureStop' ? 17 : Math.round(msg.seconds*48000);
                    qa.size=sampleCount;
                    qa.send({op:'captured',id:qa.id,token:msg.token,rate:48000,
                        metadata:{sampleCount,sampleStart:15000,input:UltraPitch.input}});
                }
                if (msg.op==='capturePull') {
                    const offset=msg.offset, count=Math.min(qa.size-offset,24576);
                    const pcm=new Int16Array(count);
                    for (let i=0;i<count;++i) pcm[i]=(offset+i-32768);
                    const raw=String.fromCharCode(...new Uint8Array(pcm.buffer));
                    qa.send({op:'captureChunk',id:qa.id,token:msg.token,offset,pcm:btoa(raw)});
                }
            };
            dispatchEvent(new MessageEvent('message',{data:'ultra:pitch',ports:[c.port2]}));
            qa.send({op:'permission',granted:false});
        });
        const check = async (name,expression) => {
            try {
                await page.waitForFunction(expression);
                console.log('PASS',name);
            } catch (error) {
                console.error(name,await page.evaluate(()=>({
                    log:qa.log,active:UltraPitch.active,page:App.currentPage,freq:Tuner.displayFreq,
                    stream:!!AudioEngine.micStream?.active,retry:!document.getElementById('tuner-mic-retry').hidden,
                    errors:qa.conflicts
                })),errors);
                throw error;
            }
        };
        assert.ok(await page.evaluate(()=>UltraPitch.capture(1).then(()=>false,()=>true)));
        await page.evaluate(()=>{qa.deny=true;});
        assert.equal(await page.evaluate(()=>qa.log.length),0);
        await page.evaluate(()=>UltraEntry.requestMic());
        await check('denied grant never starts native capture',()=>!UltraPitch.active &&
            qa.log.length === 1 && qa.log[0].op === 'web' && !document.getElementById('tuner-mic-retry').hidden);
        await page.evaluate(()=>{qa.deny=false;return UltraEntry.requestMic();});
        await check('first permission uses WebView and closes stream before native',()=>
            !qa.stream.active && UltraPitch.active && UltraPitch.sampleRate===48000 &&
            qa.log.map(x=>x.op).join(',')==='web,web,start' && AudioEngine.micStream===null);
        await check('one isolated pitch does not move the dial',()=>UltraPitch.active && !Tuner.displayFreq);
        await page.evaluate(()=>qa.frame());
        await check('A2 reaches the existing note and dial',()=>Math.abs(Tuner.displayFreq-110)<.01 &&
            Tuner.animId!==null && document.getElementById('tuner-mic-retry').hidden);
        await page.evaluate(()=>UltraEntry.restoreMic());
        await check('permission refresh leaves the current source active',()=>UltraPitch.active &&
            document.getElementById('tuner-mic-retry').hidden && qa.log.filter(e=>e.op==='start').length===1);
        await page.evaluate(()=>{
            qa.send({op:'input',id:qa.id,input:{route:'内置麦克风',sampleRate:48000}});
            qa.originalLab=window.UltraLab;
            window.UltraLab={
                ...qa.originalLab,
                frame(){qa.originalLab?.frame();},
                pitch(frame,now){qa.pitch={frame,now};qa.originalLab?.pitch(frame,now);}
            };
            qa.frame();
        });
        await check('session sample counter, native timestamps, active input and accepted frames',()=>
            UltraPitch.input?.route==='内置麦克风' && qa.pitch?.frame.valid &&
            qa.pitch.frame.gate>0 && qa.pitch.frame.sequence===15 && qa.pitch.frame.sampleEnd===32000 &&
            qa.pitch.frame.ageMs===2+(qa.pitch.now-qa.pitch.frame.receivedMs) &&
            qa.pitch.frame.analyzedMs>qa.pitch.frame.readMs && qa.pitch.now>=qa.pitch.frame.receivedMs);
        await page.evaluate(()=>qa.frame(0));
        await check('silent frames report the rejected reading and threshold',()=>
            qa.pitch.frame.freq===0 && !qa.pitch.frame.valid && qa.pitch.frame.gate>0);
        assert.deepEqual(await page.evaluate(async()=>{
            window.UltraLab=qa.originalLab;
            const refused=await UltraPitch.capture(60+1/48000).then(()=>false,()=>true);
            const {samples,metadata,rate}=await UltraPitch.capture(1.5);
            const segment = {wavOffset:0,...metadata};
            return [refused,samples instanceof Int16Array,rate,samples.length,segment.wavOffset,
                segment.sampleStart,segment.input.route,
                samples.every((sample,i)=>sample===((i&65535)-32768)),qa.log.filter(m=>m.op==='capturePull').length];
        }),[true,true,48000,72000,0,15000,'内置麦克风',true,3]);
        assert.deepEqual(await page.evaluate(async()=>{
            const {samples,metadata}=await UltraPitch.capture(60);
            return [samples.length,metadata.sampleCount,samples.every((sample,i)=>sample===((i&65535)-32768))];
        }),[2880000,2880000,true]);
        console.log('PASS full minute of 48 kHz PCM; reject an extra sample');
        assert.deepEqual(await page.evaluate(async()=>{
            qa.holdTake=true;
            const first=UltraPitch.capture(30);
            const rejected=await UltraPitch.capture(5).then(()=>false,()=>true);
            const same=first===UltraPitch.stopCapture();
            const {samples}=await first;
            return [rejected,same,samples.length,qa.log.filter(m=>m.op==='start').length];
        }),[true,true,17,1]);
        console.log('PASS explicit PCM start, ordered chunks, signed samples, early stop, no second recorder');
        await page.evaluate(()=>{TunerAssist.setMode('yin');Settings.setInputGain(12);qa.frame(220);});
        await check('mode and gain live update',()=>qa.log.some(msg=>
            msg.op==='configure' && !msg.hybrid && Math.abs(msg.gain-1.2)<.01));
        await page.evaluate(()=>{TunerAssist.setAnalysisInterval(500);qa.frame();});
        await check('slow analysis runs on the recorder clock',()=>qa.log.at(-1).interval===500);
        await page.evaluate(()=>{TunerAssist.setAnalysisInterval(100);qa.frame();});
        await check('smooth mode resumes',()=>qa.log.at(-1).interval===32);
        await page.evaluate(()=>Settings.setMicProfile('system'));
        await check('profile restart serializes recorder ownership',()=>UltraPitch.active &&
            qa.log.some(msg=>msg.op==='start' && msg.profile==='system' && msg.gain===1.5));
        await page.evaluate(()=>{qa.holdStop=true;qa.prefer(false);});
        await check('switch waits for native close',()=>!UltraPitch.active && qa.log.at(-1).op==='stop');
        await page.evaluate(()=>{qa.old=qa.id;qa.holdStop=false;qa.close();});
        await check('web fallback after close',()=>AudioEngine.micStream?.active && !UltraPitch.active);
        await page.evaluate(()=>{qa.prefer(true);});
        await check('opt in from live web input',()=>UltraPitch.active && !AudioEngine.micStream);
        await page.evaluate(()=>{qa.frame(440,qa.old);qa.frame(146.832);qa.frame(146.832);});
        await check('current session takes precedence',()=>Math.abs(Tuner.displayFreq-146.832)<.01);
        await page.evaluate(()=>{
            UltraPitch.capture(5).then(()=>qa.disconnected=false,()=>qa.disconnected=true);
            qa.close('input');
        });
        await check('recover a failed recording',()=>!UltraPitch.active && !UltraPitch.supported &&
            qa.disconnected && AudioEngine.micStream?.active && AudioEngine.captureBackend.startsWith('网页回退'));
        await page.evaluate(()=>{qa.fail=true;return TunerAssist.reconnect();});
        await check('recover an unavailable input',()=>!UltraPitch.active && AudioEngine.micStream?.active);
        await page.evaluate(()=>{qa.fail=false;return TunerAssist.reconnect();});
        await check('reconnect can retry native',()=>UltraPitch.active);
        await page.evaluate(()=>{
            UltraPitch.capture(30).then(()=>qa.cancelled=false,()=>qa.cancelled=true);
            App.goPage('practice');
        });
        await check('tab switch releases capture and stops the needle',()=>!qa.id &&
            !UltraPitch.active && !AudioEngine.micStream && Tuner.animId===null && qa.cancelled);
        await page.evaluate(()=>AudioEngine.ensureMicrophone());
        await check('practice still owns a real MediaStream',()=>!UltraPitch.active &&
            AudioEngine.micStream?.active && AudioEngine.micStream instanceof MediaStream);
        await page.evaluate(()=>{AudioEngine.releaseMicrophone();App.goPage('tuner');return UltraEntry.requestMic();});
        await check('return to tuner',()=>UltraPitch.active);
        await page.evaluate(()=>{
            UltraPitch.capture(5).then(()=>qa.paused=false,()=>qa.paused=true);
            UltraAndroid.pause();
        });
        await check('stop in background',()=>!qa.id && !AudioEngine.micStream && !UltraPitch.active && qa.paused);
        await page.evaluate(()=>{qa.holdStart=true;UltraAndroid.resume();void UltraEntry.requestMic();});
        await check('native start pending until first frame',()=>qa.id && !UltraPitch.active);
        await page.evaluate(()=>App.goPage('metro'));
        await check('cancel a pending start on leave',()=>!qa.id && !UltraPitch.active && !AudioEngine._micPromise);
        await page.evaluate(()=>{qa.holdStart=false;App.goPage('tuner');return UltraEntry.requestMic();});
        await check('retry after leaving during startup',()=>UltraPitch.active);
        await page.evaluate(()=>{
            UltraPitch.capture(10).then(()=>qa.revoked=false,()=>qa.revoked=true);
            qa.send({op:'permission',granted:false});
        });
        await check('permission revocation stops without fallback',()=>!qa.id && !UltraPitch.active &&
            !AudioEngine.micStream && !document.getElementById('tuner-mic-retry').hidden && qa.revoked);
        const conflicts=await page.evaluate(()=>qa.conflicts);
        assert.deepEqual(conflicts,[]);
        assert.deepEqual(errors,[]);
        console.log('PASS 0 capture overlaps, 0 uncaught errors');
        const delivery = await page.evaluate(async()=>{
            const {port1,port2}=new MessageChannel();
            dispatchEvent(new MessageEvent('message',{data:'ultra:device',ports:[port2]}));
            const name='MTU-Diagnostic-2027-01-01_23-59-58.zip';
            const bytes=new Uint8Array(60*48000*2+123);
            for(let i=0;i<bytes.length;i++) bytes[i]=i%251;
            bytes.set([80,75,3,4]);
            const blob=new Blob([bytes],{type:'application/zip'});
            const actions=[];
            let status, offset;
            port1.onmessage=event=>{
                const data=JSON.parse(event.data);
                const reply=state=>port1.postMessage(JSON.stringify({
                    type:'diagnostic',id:data.id,status:state,offset
                }));
                if(data.action==='diagnostic'){
                    actions.push([data.share,data.filename===name,data.bytes===bytes.length]);
                    offset=0;
                    reply(['shared','saved'].includes(status)?'read':status);
                }else if(data.action==='diagnosticChunk'){
                    const block=atob(data.chunk);
                    if(offset!==data.offset || block.length!==Math.min(bytes.length-offset,96*1024))
                        return reply('error');
                    for(let i=0;i<block.length;i++) if(bytes[offset++]!==block.charCodeAt(i)) return reply('error');
                    reply(offset===bytes.length?status:'read');
                }
            };
            status='noMail';
            const noMail=await UltraEntry.shareDiagnostic(blob,name).catch(e=>e.message);
            status='cancelled';
            const cancelled=await UltraEntry.shareDiagnostic(blob,name);
            status='shared';
            const sharing=UltraEntry.shareDiagnostic(blob,name);
            const busy=await UltraEntry.saveDiagnostic(blob,name).then(()=>false,()=>true);
            const shared=await sharing;
            status='saved';
            const saved=await UltraEntry.saveDiagnostic(blob,name);
            return {noMail,cancelled,busy,shared,saved,actions};
        });
        assert.match(delivery.noMail,/邮箱应用/);
        assert.equal(delivery.cancelled,false);
        assert.ok(delivery.busy && delivery.shared && delivery.saved);
        assert.deepEqual(delivery.actions, [true,true,true,false].map(share=>[share,true,true]));
        assert.deepEqual(errors,[]);
        console.log('PASS timed ZIP name, no mail client, cancel, concurrent refusal, share and SAF chunk transfer');
    } finally {
        await browser.close();
    }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
