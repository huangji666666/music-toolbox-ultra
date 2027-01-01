/* User-initiated tuner diagnostics. The recording, traces and notes share one
   in-memory session. Leaving the tuner during a take cancels that take. */
(() => {
    'use strict';
    const io=window.TunerDiagnostics;
    const feedbackEmail='1751289020@qq.com';
    const byId=id=>document.getElementById(id);
    const clean=n=>Number.isFinite(n)?n:null;
    const db=level=>level>0?(20*Math.log10(level)).toFixed(1)+' dBFS':'静音';
    let tools, active, result, panel, exporting=false, importing=false;
    const icons={
        record:'<circle cx="12" cy="12" r="8.8"/><circle cx="12" cy="12" r="4.5" fill="currentColor" stroke="none"/>',
        export:'<path d="M5 10H3.8v11h16.4V10H19M12 15V2m-4 4 4-4 4 4"/>',
        more:'<circle cx="4" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="20" cy="12" r="1.2"/>'
    };
    function icon(key){
        return '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" aria-hidden="true">'+icons[key]+'</svg>';
    }
    function mount(){
        const community=document.querySelector('#page-settings .settings-community');
        if(!community||byId('mtu-lab'))return;
        tools=document.createElement('details');
        tools.className='settings-section';
        tools.id='mtu-lab';
        tools.open=true;
        tools.innerHTML='<summary class="settings-title">开发者工具</summary>'+
            '<div class="hub-actions"><button id="lab-record">'+icon('record')+'录制</button>'+
            '<button id="lab-export">'+icon('export')+'导出反馈</button><button id="lab-more">'+icon('more')+'更多</button></div>'+
            '<p id="lab-status" role="status"></p><input hidden type="file" accept="application/zip" id="lab-file">';
        community.after(tools);
        byId('lab-record').onclick=setup;
        byId('lab-export').onclick=()=>review(true);
        byId('lab-more').onclick=more;
        byId('lab-file').onchange=importFile;
        refresh();
    }
    function refresh(){
        byId('lab-status').textContent=importing?'正在读取反馈包…':exporting?'正在处理反馈包…':result?
            (result.imported?'已导入':'已录制')+' · '+result.summary.seconds.toFixed(1)+' 秒 · '+result.rate+' Hz · '+result.audio.engine:
            '逐弦采样，记录音高和表针变化';
        byId('lab-export').disabled=!result||exporting||importing;
        byId('lab-record').disabled=byId('lab-more').disabled=exporting||importing;
    }
    function show(title,html){
        panel?.close();
        const el=document.createElement('dialog');
        panel=el;
        el.className='mtu-dialog lab-dialog';
        el.setAttribute('aria-label',title);
        el.innerHTML='<header><strong>'+title+'</strong><button aria-label="关闭">×</button></header>'+html;
        el.querySelector('header button').onclick=()=>el.close();
        el.onclick=e=>{
            if(e.target!==el)return;
            const r=el.getBoundingClientRect();
            if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)el.close();
        };
        el.onclose=()=>{if(panel===el)panel=null;el.remove();};
        document.body.append(el);
        el.showModal();
        return el;
    }
    function setup(){
        if(ToolboxData.busy())return toast('请先结束播放或练习录音');
        const {tuning}=io.snapshot(),strings=tuning.strings,count=strings.length;
        const el=show('采样录制',
            '<label>录制方式<select id="lab-duration">'+
            (count?'<option value="1">逐弦录制 · 手动换弦</option>':'')+
            '<option value="0">自由录制</option></select></label>'+
            '<div id="lab-guide"><p>选择起始弦</p><div class="lab-strings" role="group" aria-label="起始弦"></div></div>'+
            '<p id="lab-instruction"></p>'+
            '<p>倒数 2 秒后开始，最多录 60 秒，可随时结束。离开调音器会取消录制。'+(result?'录完将替换上一次样本。':'')+'</p>'+
            '<footer><button data-cancel>取消</button><button class="primary" id="lab-start">开始录制</button></footer>');
        const mode=byId('lab-duration');
        const line=el.querySelector('.lab-strings');
        let first=0;
        line.style.setProperty('--strings',count<=6?count:Math.ceil(count/2));
        line.style.setProperty('--narrow',count<=4?count:Math.ceil(count/2));
        for(const [i,s] of strings.entries()){
            const mark=document.createElement('button');mark.textContent=s.number+' 弦';
            const name=document.createElement('b');name.textContent=s.note;mark.append(name);line.append(mark);
            mark.setAttribute('aria-pressed',String(i===first));
            mark.onclick=()=>{
                line.children[first].setAttribute('aria-pressed','false');
                first=i;
                mark.setAttribute('aria-pressed','true');
            };
        }
        const sync=()=>{
            byId('lab-guide').hidden=!+mode.value;
            byId('lab-instruction').textContent=+mode.value?
                '弹完制音，点「下一弦」，看到新弦号再弹。只录一根就点「结束」。':
                '按自己的节奏弹奏，复现滑音、跳弦等问题。';
        };
        mode.onchange=sync;
        sync();
        el.querySelector('[data-cancel]').onclick=()=>el.close();
        byId('lab-start').onclick=()=>{
            el.close();
            start(+mode.value?first:null);
        };
    }
    function banner(){
        const el=document.createElement('section');
        el.id='lab-monitor';
        el.setAttribute('aria-label','正在采样');
        el.innerHTML='<div class="lab-live"><strong aria-live="polite"></strong><output></output></div>'+
            '<progress max="1" value="0"></progress><div class="lab-live"><span></span><button data-pause hidden>暂停</button><button data-next hidden>下一弦</button><button data-stop>取消</button></div>';
        document.body.append(el);
        return el;
    }
    function monitor(take){
        const bar=take.bar,elapsed=offset(take)/1000,{guide,tuning}=take;
        const s=take.string==null?null:tuning.strings[take.string];
        const title=bar.querySelector('strong');
        const text=take.phase==='connecting'?'正在连接麦克风':take.phase==='count'?'准备弹奏':
            take.phase==='switching'?'正在换弦':take.phase==='pausing'?'正在暂停':
            take.phase==='paused'?'已暂停':take.phase==='stopping'?'正在整理采样':s?'请弹第 '+s.number+' 弦 · '+s.note:'自由录制';
        if(title.textContent!==text)title.textContent=text;
        bar.querySelector('output').textContent=take.phase==='count'?Math.max(1,Math.ceil((take.due-performance.now())/1000))+' 秒后开始':
            Math.min(guide.seconds,elapsed).toFixed(1)+' / '+guide.seconds+' 秒';
        bar.querySelector('progress').value=elapsed/guide.seconds;
        const live=take.pitches[take.pitches.length-1];
        const phase=live?.[15]?'':live?.[4]?'过门限 ':'候选 ';
        bar.querySelector('span').textContent=live?(live[1]>0?phase+live[1].toFixed(1)+' Hz':'未识别')+' · '+db(live[2]):'等待单音输入';
        const pause=bar.querySelector('[data-pause]');
        pause.hidden=!['recording','paused'].includes(take.phase);
        pause.textContent=take.phase==='paused'?'继续':'暂停';
        bar.querySelector('[data-next]').hidden=take.phase!=='recording'||!s||take.string+1>=tuning.strings.length;
        bar.querySelector('[data-stop]').hidden=['pausing','stopping','switching'].includes(take.phase);
        bar.querySelector('[data-stop]').textContent=['recording','paused'].includes(take.phase)?'结束':'取消';
    }
    function offset(take){
        return take.until??(take.elapsed+(take.phase==='recording'?performance.now()-take.begin:0));
    }
    function pitch(data,now){
        const t=active;
        if(t?.phase!=='recording')return;
        t.pitches.push([t.elapsed+now-t.begin,clean(data.freq),clean(data.rms),clean(data.confidence),+!!data.valid,
            clean(data.gate),clean(data.sampleEnd),clean(data.sequence),clean(data.ageMs),+(data.hybrid??(TunerAssist.active!=='yin')),
            clean(data.readMs),clean(data.analyzedMs),clean(data.postedMs),clean(data.receivedMs),null,
            typeof data.accepted==='boolean'?+data.accepted:null,clean(data.noiseFloor),clean(data.gain),
            data.gainMode==null?null:+(data.gainMode==='auto')]);
    }
    function frame(){
        const t=active;
        if(t?.phase!=='recording')return;
        const number=i=>Number.isInteger(i)&&i>=0?Tuner.targetStrings.length-i:0;
        if(PACKAGED_ANDROID){
            const metrics=UltraEntry.device().frames;
            if(metrics&&metrics!==t.lastMetrics){
                t.lastMetrics=metrics;
                t.audio.frameWindows.push({ms:Math.round(offset(t)),...metrics});
            }
        }
        t.frames.push([offset(t),Tuner.needleAngle,Tuner.targetAngle,Tuner.displayFreq,Tuner.displayCents,
            number(Tuner.confirmedStringIdx),number(Tuner.lockedString)]);
    }
    function stopPart(t){
        if(t.audio.engine==='Rust')window.UltraPitch.stopCapture();
        else t.abort?.abort();
    }
    function detach(t){
        clearInterval(t.timer);
        clearTimeout(t.count);
        t.bar.remove();
        active=null;
    }
    function leave(page){
        if(page==='settings')panel?.close();
        if(page!=='tuner'||!active)return;
        const t=active;
        detach(t);
        if(t.phase==='recording')stopPart(t);
    }
    function fail(t,message){
        if(t!==active)return;
        detach(t);
        if(App.currentPage==='tuner')App.goPage('settings');
        toast(message,4000);
    }
    function finish(t){
        if(t!==active)return;
        if(!t.size)return fail(t,'没有录到声音样本，请重试');
        const samples=new Int16Array(t.size);
        let cursor=0;
        for(const part of t.parts){samples.set(part,cursor);cursor+=part.length;}
        const {device,audio,tuning,rate,frames,pitches,guide}=t;
        result={samples,rate,device,audio,tuning,frames,pitches,guide,
            description:'',created:t.created,version:document.documentElement.dataset.appVersion};
        result.summary=io.summarize(result);
        detach(t);
        App.goPage('settings');
        tools.open=true;
        refresh();
        review(false);
    }
    async function recordPart(t){
        if(active!==t)return;
        try{
            const seconds=t.rate?(t.guide.seconds*t.rate-t.size)/t.rate:t.guide.seconds;
            if(seconds<=0)return finish(t);
            t.phase='recording';
            t.abort=new AbortController();
            t.begin=performance.now();
            t.until=null;
            const firstPitch=t.pitches.length;
            const native=t.audio.engine==='Rust';
            const captured=length=>{
                if(active!==t)return;
                t.until=t.elapsed+length*1000;
                if(t.phase==='recording')t.phase='stopping';
                monitor(t);
            };
            const capture=native?UltraPitch.capture(seconds,captured):io.webCapture(seconds,t.modern,t.abort.signal);
            monitor(t);
            const part=await capture;
            if(active!==t)return;
            if(!part.rate||(t.rate&&part.rate!==t.rate))throw Error('采样率变化，请重新录制');
            t.rate=part.rate;
            const chunk=part.samples.subarray(0,t.rate*t.guide.seconds-t.size);
            // A native pitch posted just before recording can arrive after it starts.
            // Keep the UI time and the exact end point in the concatenated WAV separate.
            if(native){
                const start=part.metadata.sampleStart;
                const segment=t.pitches.splice(firstPitch);
                for(const row of segment){
                    const end=row[6]-start;
                    if(end>0&&end<=chunk.length){
                        row[14]=t.size+end;
                        t.pitches.push(row);
                    }
                }
            }
            t.until=null;
            if(chunk.length){
                // A manual string change ends a PCM segment. Pausing mid-string
                // also ends a segment but must not create a new string marker.
                if(t.string!=null){
                    const {marks}=t.guide,number=t.tuning.strings[t.string].number;
                    if(marks[marks.length-1]?.number!==number)marks.push({number,wavOffset:t.size});
                }
                // Short stopped takes otherwise retain the full capacity of the tap.
                t.parts.push(chunk.byteLength===chunk.buffer.byteLength?chunk:chunk.slice());
                t.audio.segments.push({wavOffset:t.size,length:chunk.length,...part.metadata});
                t.size+=chunk.length;
            }
            t.elapsed=1000*t.size/t.rate;
            while(t.frames[t.frames.length-1]?.[0]>t.elapsed)t.frames.pop();
            const windows=t.audio.frameWindows;
            if(windows)while(windows[windows.length-1]?.ms>t.elapsed)windows.pop();
            // Native rows were already clipped on the sample clock, not the UI clock.
            if(!native)while(t.pitches[t.pitches.length-1]?.[0]>t.elapsed)t.pitches.pop();
            if(t.phase==='pausing'&&t.elapsed<t.guide.seconds*1000){
                t.phase='paused';monitor(t);return;
            }
            if(t.phase==='switching'&&t.size<t.rate*t.guide.seconds){
                const {marks}=t.guide;
                if(marks[marks.length-1]?.number===t.tuning.strings[t.string].number)t.string++;
                return recordPart(t);
            }
            finish(t);
        }catch(error){fail(t,error.message||'采样中断，请检查麦克风');}
    }
    async function start(string){
        if(active||document.hidden||App.currentPage!=='settings'||ToolboxData.busy())return;
        const guide={step:0,seconds:io.maxSeconds};
        if(string!=null)guide.marks=[];
        const t={guide,string,phase:'connecting',bar:banner(),elapsed:0,frames:[],pitches:[],parts:[],size:0,...io.snapshot()};
        active=t;
        const seal=phase=>{
            if(t.phase!=='recording')return;
            t.until=offset(t);
            t.phase=phase;
            monitor(t);
            stopPart(t);
        };
        t.bar.querySelector('[data-next]').onclick=()=>{
            if(t.string!=null&&t.string+1<t.tuning.strings.length)seal('switching');
        };
        t.bar.querySelector('[data-stop]').onclick=()=>{
            if(t.phase==='paused')return finish(t);
            if(t.phase==='recording')return seal('stopping');
            if(t.phase==='connecting'||t.phase==='count')fail(t,'已取消录制');
        };
        t.bar.querySelector('[data-pause]').onclick=()=>{
            if(t.phase==='paused')return recordPart(t);
            seal('pausing');
        };
        App.goPage('tuner');
        monitor(t);
        try{
            const ok=await UltraEntry.requestMic();
            if(active!==t)return;
            if(!ok)throw Error('麦克风未开启，请允许录音后重试');
            Object.assign(t,io.snapshot());
            t.audio.segments=[];
            if(PACKAGED_ANDROID){t.audio.frameWindows=[];t.lastMetrics=UltraEntry.device().frames;}
            if(t.audio.engine!=='Rust')t.modern=await io.prepare(AudioEngine.ctx);
            if(active!==t)return;
            t.created=new Date().toISOString();
            t.phase='count';t.due=performance.now()+2000;
            monitor(t);
            t.timer=setInterval(()=>monitor(t),100);
            t.count=setTimeout(()=>recordPart(t),2000);
        }catch(error){fail(t,error.message);}
    }

    function details(el,data){
        const grid=document.createElement('dl');
        grid.className='lab-grid';
        for(const [label,value] of Object.entries(data)){
            if(value==null||value==='')continue;
            const dt=document.createElement('dt'),dd=document.createElement('dd');
            dt.textContent=label;dd.textContent=String(value);
            grid.append(dt,dd);
        }
        el.append(grid);
    }
    function drawWave(canvas,samples){
        const ctx=canvas.getContext('2d');
        const w=canvas.width=680,h=canvas.height=112;
        ctx.fillStyle=getComputedStyle(document.body).getPropertyValue('--prim').trim();
        for(let x=0;x<w;x+=5){
            const start=Math.floor(x/w*samples.length),end=Math.floor((x+5)/w*samples.length);
            let max=0;
            for(let i=start;i<end;i++)max=Math.max(max,Math.abs(samples[i]));
            const height=Math.max(2,Math.round(Math.sqrt(max/32768)*(h-4)));
            ctx.fillRect(x,(h-height)/2,3,height);
        }
    }
    function describe(data){
        const s=data.summary;
        if(!s.peak)return '采样全程静音。请检查麦克风权限或当前输入设备。';
        const notes=[];
        if(s.clipped>0)notes.push(s.clipped+' 个采样点达到满幅，建议稍微远离麦克风。');
        if(s.rms<.002)notes.push('输入较弱，建议靠近麦克风。');
        if(!s.candidates)notes.push('没有检测到候选音高。');
        else if(!s.passed)notes.push('有候选音高，但未通过门限。');
        else if(s.accepted===0)notes.push('有读数通过门限，表针未采纳。');
        if(s.longFrames)notes.push('有 '+s.longFrames+' 次画面更新间隔超过 33.3 毫秒。');
        return notes.join('')||'未发现满幅削波或超过 33.3 毫秒的长帧。';
    }
    function inputDetails(audio){
        const inputs=audio.segments.flatMap(part=>[part.input,part.finalInput]).filter(Boolean);
        if(!inputs.length)return {};
        const list=select=>[...new Set(inputs.map(select).filter(Boolean))].join(' → ');
        const names={UNPROCESSED:'未处理',VOICE_RECOGNITION:'语音识别',VOICE_COMMUNICATION:'通话',MIC:'麦克风',
            MAINBODY:'机身',MAINBODY_MOVABLE:'活动部件',PERIPHERAL:'外设',UNKNOWN:'未知',
            OMNI:'全向',BI_DIRECTIONAL:'双向',CARDIOID:'心形',HYPER_CARDIOID:'强心形',SUPER_CARDIOID:'超心形'};
        const label=value=>Object.hasOwn(names,value)?names[value]:value;
        const sources=list(input=>{
            const source=input.activeSource||input.source;
            return Object.hasOwn(names,source)?label(source)+' · '+source:source;
        });
        const mics=list(input=>Array.isArray(input.activeMicrophones)?input.activeMicrophones.map(mic=>{
            const position=mic?.position;
            const xyz=Array.isArray(position)&&position.length===3&&position.every(Number.isFinite)?
                '\n('+position.map(x=>+x.toFixed(3)).join(', ')+') 米':'';
            return [mic?.location,mic?.directionality].filter(Boolean).map(label).join(' · ')+xyz;
        }).join('\n'):null);
        return {'输入路径':list(input=>input.route),'采集来源':sources,
            '硬件采样率':list(input=>input.hardwareRate?input.hardwareRate+' Hz':null),
            '系统效果':list(input=>Array.isArray(input.effects)?input.effects.join(' · ')||'未报告效果':null),
            '活动麦克风':mics||(inputs.some(input=>Array.isArray(input.activeMicrophones))?'系统未提供位置':'未记录位置')};
    }
    function setupPreview(el,data){
        const play=el.querySelector('[data-play]'),mode=el.querySelector('[data-preview]');
        const gain=io.previewGain(data.samples,data.rate);
        const note=el.querySelector('.lab-gain span');
        const describeMode=()=>{
            const amount=gain>1?' +'+(20*Math.log10(gain)).toFixed(1)+' dB':'';
            note.textContent=mode.checked?'响度补偿'+amount+' · 仅试听':'响度补偿已关 · 原声试听';
        };
        describeMode();
        const audio=new Audio();
        let revision=0;
        const release=()=>{
            revision++;
            audio.pause();
            if(audio.src)URL.revokeObjectURL(audio.src);
        };
        const load=()=>{
            const wav=io.wav(data.samples,data.rate,mode.checked?gain:null);
            audio.src=URL.createObjectURL(new Blob([wav],{type:'audio/wav'}));
        };
        const resume=async()=>{
            const current=revision;
            try{await audio.play();if(current===revision)play.textContent='暂停';}
            catch{if(current===revision){play.textContent='试听';toast('无法播放，请检查音频输出');}}
        };
        audio.onended=()=>{play.textContent='试听';};
        play.onclick=()=>{
            if(!audio.src)load();
            if(!audio.paused){audio.pause();play.textContent='继续';return;}
            resume();
        };
        mode.onchange=()=>{
            describeMode();
            if(!audio.src)return;
            const playing=!audio.paused,time=audio.ended?0:audio.currentTime;
            release();
            load();
            audio.currentTime=time;
            if(playing)resume();
        };
        el.addEventListener('close',release,{once:true});
        el.querySelector('[data-share]').addEventListener('click',()=>{
            if(!audio.paused){audio.pause();play.textContent='继续';}
        });
    }
    function exportName(){
        const now=new Date(),pad=n=>String(n).padStart(2,'0');
        const day=[now.getFullYear(),pad(now.getMonth()+1),pad(now.getDate())].join('-');
        const time=[now.getHours(),now.getMinutes(),now.getSeconds()].map(pad).join('-');
        return 'MTU-Diagnostic-'+day+'_'+time+'.zip';
    }
    function download(el,blob,filename){
        const link=document.createElement('a');
        link.href=URL.createObjectURL(blob);
        link.download=filename;
        link.hidden=true;
        el.append(link);link.click();link.remove();
        setTimeout(()=>URL.revokeObjectURL(link.href),60000);
    }
    function email(el,blob,filename,include){
        const pane=el.querySelector('.lab-mail');
        el.querySelector('.lab-review').hidden=true;
        el.querySelector('header strong').textContent='邮件反馈';
        pane.hidden=false;
        el.scrollTop=0;
        const name=pane.querySelector('.lab-file-name'),time=document.createElement('span');
        const boundary=filename.indexOf('_')+1;
        time.textContent=filename.slice(boundary);
        name.replaceChildren(filename.slice(0,boundary),document.createElement('wbr'),time);
        pane.querySelector('[data-contents]').textContent='含真实录音、问题描述与调音记录'+(include?'，已附设备信息。':'，未附设备信息。');
        const state=el.querySelector('.lab-saved');
        state.textContent='';
        const back=pane.querySelector('[data-back]');
        back.onclick=()=>{
            pane.hidden=true;
            back.onclick=attach.onclick=save.onclick=null;
            el.querySelector('.lab-review').hidden=false;
            el.querySelector('header strong').textContent=el.getAttribute('aria-label');
            state.textContent='';
            el.querySelector('[data-share]').focus();
        };
        const address=pane.querySelector('input');
        pane.querySelector('[data-copy]').onclick=async()=>{
            try{await navigator.clipboard.writeText(feedbackEmail);state.textContent='邮箱地址已复制。';}
            catch{address.focus();address.select();state.textContent='请长按复制邮箱地址。';}
        };
        const attach=pane.querySelector('[data-attach]'),save=pane.querySelector('[data-download]');
        const compose=pane.querySelector('a'),hint=pane.querySelector('[data-hint]');
        compose.hidden=PACKAGED_ANDROID;
        const subject='音乐工具箱 Ultra · 调音反馈';
        if(!PACKAGED_ANDROID){
            compose.href='mailto:'+feedbackEmail+'?subject='+encodeURIComponent(subject)+
                '&body='+encodeURIComponent('反馈包：'+filename);
        }
        // Web Share needs a fresh tap after asynchronous ZIP generation.
        const message={title:subject};
        if(!PACKAGED_ANDROID){
            message.files=[new File([blob],filename,{type:'application/zip'})];
            attach.hidden=!(navigator.share&&navigator.canShare?.(message));
        }
        hint.textContent=PACKAGED_ANDROID?'请在邮箱应用中核对收件人和附件，确认后发送。':
            (attach.hidden?'':'分享时选择邮件应用，粘贴收件地址。')+'使用「写邮件」请先导出 ZIP，再手动添加附件。';
        const dispatch=async share=>{
            if(exporting)return;
            exporting=true;
            attach.disabled=save.disabled=back.disabled=true;
            refresh();
            try{
                if(PACKAGED_ANDROID){
                    state.textContent=share?'正在准备邮件附件…':'正在保存…';
                    const ok=await (share?UltraEntry.shareDiagnostic(blob,filename):UltraEntry.saveDiagnostic(blob,filename));
                    state.textContent=ok?(share?'已打开邮件应用，请在应用中确认发送。':'反馈包已保存。'):'已取消。';
                }else if(share){
                    await navigator.share(message);
                    state.textContent='请在所选应用中确认发送。';
                }else{
                    download(el,blob,filename);
                    state.textContent='请在下载中找到 ZIP，并作为邮件附件。';
                }
            }catch(error){
                state.textContent=error.name==='AbortError'?'已取消分享。':
                    PACKAGED_ANDROID?error.message:'此浏览器无法分享 ZIP，请先导出再手动添加附件。';
            }finally{
                exporting=false;
                attach.disabled=save.disabled=back.disabled=false;
                refresh();
            }
        };
        attach.onclick=()=>dispatch(true);
        save.onclick=()=>dispatch(false);
        (attach.hidden?save:attach).focus();
    }
    function review(edit){
        const data=result;
        if(!data)return;
        const s=data.summary;
        const el=show(edit?'导出反馈':'采样结果',
            '<div class="lab-review"><div class="lab-player"><button data-play>试听</button><canvas aria-label="录音波形"></canvas><output></output></div>'+
            '<label class="lab-gain"><input type="checkbox" data-preview checked aria-label="试听响度补偿"><span></span></label>'+
            '<div class="lab-analysis"></div><label>遇到了什么问题？<textarea maxlength="1200" rows="3" placeholder="例如：第 2 弦延音时，指针突然甩向左侧"></textarea></label>'+
            '<label class="device-consent"><input type="checkbox">附上设备与系统信息</label>'+
            '<p>ZIP 包含录音、问题描述、音频参数、音高与动画记录。分享前请检查录音中有无私人对话。</p>'+
            '<footer><button data-delete>删除</button><button data-save>导出 ZIP</button><button class="primary" data-share>邮件反馈</button></footer></div>'+
            '<div class="lab-mail" hidden><span>收件人 · 黄鸡</span>'+
            '<div class="lab-address"><input readonly aria-label="反馈邮箱" value="'+feedbackEmail+'"><button data-copy>复制</button></div>'+
            '<div class="lab-attachment"><b class="lab-file-name"></b><p data-contents></p></div>'+
            '<footer><button class="primary" data-attach>'+(PACKAGED_ANDROID?'选择邮箱应用':'分享 ZIP 附件')+'</button></footer>'+
            '<p data-hint></p><footer><button data-back>返回</button><button data-download>导出 ZIP</button><a>写邮件</a></footer></div>'+
            '<p class="lab-saved" role="status"></p>');
        const player=el.querySelector('.lab-player');
        player.querySelector('output').textContent=s.seconds.toFixed(1)+' s';
        drawWave(el.querySelector('canvas'),data.samples);
        setupPreview(el,data);
        const analysis=el.querySelector('.lab-analysis');
        const line=document.createElement('p');
        line.textContent=describe(data);
        analysis.append(line);
        const fold=document.createElement('details');
        const sum=document.createElement('summary');
        sum.textContent='采样分析 · '+(s.accepted==null?s.passed+' 次通过门限':s.accepted+' 次采纳');
        fold.append(sum);
        analysis.append(fold);
        const range=(values,format)=>values?[...new Set(values.map(format))].join(' – '):null;
        const mode=data.audio.gainMode;
        details(fold,{'分析帧':s.analyzed,'候选音高':s.candidates,'通过门限':s.passed,'表针采纳':s.accepted??'旧版未记录',
            '实际门限':range(s.gate,db),'噪声底':range(s.noiseFloor,db),
            '门限模式':mode==='auto'?'自动':mode==='manual'?'手动':null,
            '分析增益':range(s.gain,x=>x.toFixed(2)+'×')||data.audio.gain.toFixed(2)+'×',
            '引擎':data.audio.engine,'采样率':s.rate+' Hz','原声平均':db(s.rms),'原声峰值':db(s.peak),
            '指针更新':s.drawingFps==null?'—':s.drawingFps+' 帧/秒','帧间隔 P95':s.frameP95ms==null?'—':s.frameP95ms+' ms',
            '采样设备':data.device?.model,...inputDetails(data.audio),'系统刷新率':data.device?.screenHz?data.device.screenHz+' Hz':null});
        if(s.strings.length){
            const label=document.createElement('p');
            label.textContent='逐弦连续读数的中位数。候选值仅供复查，延音可能来自上一弦。';
            fold.append(label);
            const values={};
            for(const row of s.strings){
                const state={accepted:'采纳',passed:'过门限',candidate:'候选'}[row.evidence];
                const comparison=row.continued?'前段延音':(row.cents>0?'+':'')+row.cents+' 音分';
                values[row.number+' 弦 · '+row.note+'\n'+row.seconds.toFixed(1)+' 秒']=row.hz?
                    row.hz.toFixed(1)+' Hz · '+comparison+'\n'+state+' '+row.count+' 帧':'无连续读数';
            }
            details(fold,values);
        }
        const field=el.querySelector('textarea');
        field.value=data.description;
        field.oninput=()=>{data.description=field.value;};
        const include=el.querySelector('.device-consent input');
        const save=el.querySelector('[data-save]'),remove=el.querySelector('[data-delete]'),share=el.querySelector('[data-share]');
        remove.onclick=()=>{
            if(!confirm('删除本次录音和诊断记录？已导出的文件会保留。'))return;
            el.close();result=null;refresh();
        };
        const pack=async forEmail=>{
            if(exporting)return;
            exporting=true;
            save.disabled=remove.disabled=share.disabled=field.disabled=include.disabled=true;
            const state=el.querySelector('.lab-saved');
            state.textContent='正在打包…';
            refresh();
            try{
                const filename=exportName();
                const blob=await io.archive(data,field.value.trim(),include.checked);
                if(!el.open)return;
                if(forEmail)return email(el,blob,filename,include.checked);
                if(PACKAGED_ANDROID){
                    const ok=await UltraEntry.saveDiagnostic(blob,filename);
                    state.textContent=ok?'反馈包已保存，可以分享给开发者。':'已取消保存。';
                }else{
                    download(el,blob,filename);
                    state.textContent='请在下载中找到 ZIP 文件，也可点「邮件反馈」。';
                }
                if(state.textContent.includes('分享')||state.textContent.includes('下载')){
                    const contact=document.createElement('button');
                    contact.textContent='联系与反馈';
                    contact.onclick=()=>{el.close();ContactSupport.openContact();};
                    state.append(contact);
                }
            }catch(error){state.textContent=error.message||'导出失败，请检查存储空间';}
            finally{exporting=false;save.disabled=remove.disabled=share.disabled=field.disabled=include.disabled=false;refresh();}
        };
        save.onclick=()=>pack(false);
        share.onclick=()=>pack(true);
    }
    async function importFile(event){
        const file=event.target.files[0];
        event.target.value='';
        if(!file||importing)return;
        if(result&&!confirm('导入后替换当前临时样本？已导出的文件会保留。'))return;
        importing=true;refresh();
        try{
            const received=await io.read(file);
            result=received;
            if(App.currentPage==='settings')review(false);
        }catch{toast('无法读取，请选择音乐工具箱导出的完整采样 ZIP',3800);}
        finally{importing=false;refresh();}
    }
    function more(){
        const el=show('更多工具',
            '<div class="lab-list"><button data-open>导入反馈包</button><button data-view>试听与分析</button><button data-compare>对比音高算法</button></div>'+
            '<div id="lab-comparison" role="status"></div><h4>本机与音频</h4><div class="lab-device"></div>'+
            '<p>采样时同步记录音频电平、实时音高和表针帧时间。点击「导入反馈包」可复查其他设备的录音。</p>');
        el.querySelector('[data-open]').onclick=()=>{el.close();byId('lab-file').click();};
        const view=el.querySelector('[data-view]'),compare=el.querySelector('[data-compare]');
        view.disabled=compare.disabled=!result;
        view.onclick=()=>review(false);
        compare.onclick=async()=>{
            const data=result,controller=new AbortController(),area=byId('lab-comparison');
            el.addEventListener('close',()=>controller.abort(),{once:true});
            compare.disabled=true;
            area.textContent='正在对比同一段采样…';
            try{
                const c=data.comparison||await io.compare(data,controller.signal);
                if(!el.open||!c)return;
                data.comparison=c;
                area.textContent='';
                details(area,{'采样窗口':c.rows.length,'标准周期检测':c.validA+' 次','宽音域 YIN':c.validB+' 次',
                    '相差不超过 5 音分':c.pairs?c.similar+' / '+c.pairs+' 次':'没有共同读数'});
                const note=document.createElement('p');
                note.textContent='每 80 毫秒比较一次离线周期估计。导出时附上对比表。';
                area.append(note);
            }catch{area.textContent='本次采样无法完成对比。';}
            finally{compare.disabled=false;}
        };
        const {device:d,audio:a}=io.snapshot();
        details(el.querySelector('.lab-device'),{'设备':d.model||d.platform,'Android':d.android,'架构':d.abi,'WebView':d.webview,
            '窗口':innerWidth+' × '+innerHeight,'系统刷新率':d.screenHz?d.screenHz+' Hz':null,
            '申请刷新率':d.preferredHz?d.preferredHz+' Hz':null,
            '最近窗口绘帧 P95':d.frames?.samples?d.frames.p95Ms+' ms':null,
            '超时帧':d.frames?.samples?d.frames.late+' / '+d.frames.samples:null,
            '输出设备':d.output,'原生调音':PACKAGED_ANDROID?(byId('native-pitch-enabled')?.checked?'已开启':'已关闭'):null,
            '采集预设':AudioEngine.captureProfiles[a.profile].label,'麦克风':a.engine,'音频上下文':a.rate?a.rate+' Hz':null,
            '输出延迟估计':a.outputLatency>0?Math.round(a.outputLatency*1000)+' ms':null});
        if(result&&!result.imported&&result.audio.engine==='Rust'){
            const heading=document.createElement('h4');
            heading.textContent='上次录制的麦克风';
            const device=el.querySelector('.lab-device');
            device.append(heading);
            details(device,inputDetails(result.audio));
        }
    }
    window.UltraLab={pitch,frame,leave,get busy(){return active!==null&&active!==undefined;}};
    document.addEventListener('DOMContentLoaded',mount,{once:true});
    document.addEventListener('visibilitychange',()=>{if(document.hidden&&active)leave('tuner');});
    window.addEventListener('pagehide',()=>{if(active)leave('tuner');});
})();
