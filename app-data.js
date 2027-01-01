/* Local music data is portable. Device permissions, update files and sessions stay local. */
(() => {
    'use strict';
    const byId = id => document.getElementById(id);
    const maxSize = 8 * 1024 * 1024;
    const record = value => value && typeof value==='object' && !Array.isArray(value);
    function portable(key) {
        return /^(?:protuner_(?:app|ear_stats|instrument_[a-z0-9_]+|metro_[a-z0-9_]+|settings|shared_custom_tuning|sight_stats_v13|theme|theme_manual)|music_toolbox_(?:accent_[a-z0-9_]+|beat_voice(?:_v3)?|chord_label_mode|custom_[a-z0-9_]+|danmaku_hidden_v21|drum_[a-z0-9_]+|ear_[a-z0-9_]+|explore_orientation|global_capo_v1351|instrument_tone_v1351|metro_default_v[0-9]+|sight_[a-z0-9_]+|skin|motion|glass|special_tuning_usage_v1353|tip_[a-z0-9_]+|tuner_[a-z0-9_]+|peg_[a-z0-9_]+|tuning_filter_[a-z0-9_]+)|mtu-(?:tips-folded|guide-v23|fret-record-v1))$/.test(key);
    }
    function snapshot() {
        const data={};
        for(let i=0;i<localStorage.length;i++){
            const key=localStorage.key(i);
            if(portable(key))data[key]=localStorage.getItem(key);
        }
        return {format:'music-toolbox-ultra',schema:1,version:document.documentElement.dataset.appVersion,
            createdAt:new Date().toISOString(),data};
    }
    function inspect(value,depth=0) {
        if (depth>24) throw Error('数据层数超出范围');
        if (value && typeof value==='object') {
            for (const [k,v] of Object.entries(value)) {
                if (['__proto__','prototype','constructor'].includes(k)) throw Error('备份含有无效字段');
                inspect(k,depth+1);
                inspect(v,depth+1);
            }
        } else if (typeof value==='string' && (/<[!/?a-z]|javascript\s*:|[\s"']on[a-z]+\s*=/i.test(value))) {
            throw Error('备份包含不安全的文本');
        }
    }
    function parseBackup(text) {
        if(typeof text!=='string'||text.length>maxSize) throw Error('备份文件过大');
        const backup=JSON.parse(text);
        if(backup?.format!=='music-toolbox-ultra'||backup.schema!==1||!record(backup.data))
            throw Error('请选择音乐工具箱导出的备份');
        const entries=Object.entries(backup.data);
        if(!entries.length) throw Error('备份没有可恢复的内容');
        for(const [key,raw] of entries){
            if(!portable(key)||typeof raw!=='string') throw Error('备份包含未知设置');
            const item=/^\s*[[{]/.test(raw)?JSON.parse(raw):raw;
            inspect(item);
            if (['protuner_app','protuner_settings','protuner_metro_v9'].includes(key) && !record(item))
                throw Error('设置格式错误');
            if (key===CustomTuningLibrary.key && (!Array.isArray(item)||item.some(t=>{
                const notes=t?.tuning||t?.notes;
                return !Array.isArray(notes)||notes.length<4||notes.length>12||!notes.every(n=>typeof n==='string');
            }))) throw Error('调弦格式错误');
            if (key===DrumWorkshop.key && (!DrumWorkshop.validState(item?.state)||
                !record(item.saved)||!Object.values(item.saved).every(s=>DrumWorkshop.validState(s))))
                throw Error('节奏编排格式错误');
        }
        return entries;
    }
    function restore(text) {
        if(busy())throw Error('请先结束播放或录音');
        const entries=parseBackup(text);
        if (!confirm('恢复 '+entries.length+' 项数据？备份中的同类设置与作品会覆盖本机内容。确认后重新打开应用。'))return;
        const prior=entries.map(([key])=>[key,localStorage.getItem(key)]);
        try {
            for (const [key,value] of entries) localStorage.setItem(key,value);
        } catch {
            for(const [key] of prior)localStorage.removeItem(key);
            for(const [key,value] of prior)if(value!==null)localStorage.setItem(key,value);
            throw Error('存储空间不足，已保留原数据');
        }
        App._suppressSaveV34=true;
        location.reload();
    }
    function receive(message) {
        if(message.type==='backup') {
            try { restore(message.text); }
            catch(error) { toast(error instanceof SyntaxError ? '备份文件已损坏' : error.message,3500); }
        } else if (message.type==='saved') toast('备份已保存');
        else if (message.type==='error') toast(message.message);
    }
    function busy() {
        return window.UltraLab?.busy||Practice.isRecording||SightSinging.recording||Metro.playing||Metro.ramp?.running||
            DrumWorkshop.playing||SightMetronome.playing||window.UltraBeat?.active;
    }
    function exportBackup(){
        try {
            App.save();
            const text=JSON.stringify(snapshot());
            const name='Music-Toolbox-'+new Date().toISOString().slice(0,10)+'.json';
            if(new Blob([text]).size>maxSize)throw Error('备份超过 8 MB');
            if(PACKAGED_ANDROID) {
                if(!UltraEntry.send({action:'save',text}))throw Error('文件服务尚未就绪');
                return;
            }
            const link=document.createElement('a');
            link.href=URL.createObjectURL(new Blob([text],{type:'application/json'}));
            link.download=name;
            document.body.append(link);
            link.click();
            link.remove();
            setTimeout(()=>URL.revokeObjectURL(link.href),20000);
        } catch(error) {toast('保存失败：'+error.message);}
    }
    async function getFile(input) {
        const file=input.files?.[0];
        if(!file)return;
        input.value='';
        if (file.size>maxSize)return toast('备份文件过大');
        try { receive({type:'backup',text:await file.text()}); }
        catch {toast('文件读取失败');}
    }

    const labels={tuner:'调音器',metro:'节拍器',chord:'和弦',instrument:'乐器',ear:'练耳',practice:'视唱',theory:'乐理',circle:'五度圈',settings:'设置'};
    function diagnostics(){
        const d=UltraEntry.device(), ctx=AudioEngine.ctx;
        const lines=['音乐工具箱 Ultra '+document.documentElement.dataset.appVersion+' · '+document.documentElement.dataset.finalBuild,
            '页面：'+labels[App.currentPage],
            d.model ? d.model+' · Android '+d.android+' · '+d.abi+' · WebView '+d.webview : navigator.userAgent,
            '窗口：'+innerWidth+' × '+innerHeight+' · '+devicePixelRatio+'x'+(d.hz?' · '+Math.round(d.hz)+' Hz':''),
            '主题：'+document.body.dataset.theme+' / '+document.body.dataset.skin+' · 玻璃 '+(document.body.classList.contains('glass-controls')?'开':'关'),
            ctx?'Web Audio：'+ctx.state+' · '+ctx.sampleRate+' Hz · '+AudioEngine.analyser.fftSize+' 点':'Web Audio：未启动',
            '麦克风：'+(window.UltraPitch?.active?'原生 '+UltraPitch.sampleRate+' Hz':AudioEngine.micStream?.active?'使用中':AudioEngine.micError||'未启用')];
        if (d.output) lines.push('输出：'+d.output);
        if (PACKAGED_ANDROID) lines.push('原生音频设置：'+['native-pitch-enabled','native-beat-enabled','background-beat-enabled']
            .map(id=>byId(id)?.checked?'开':'关').join(' / '));
        if (recent.length)lines.push('异常位置：'+recent.join('、'));
        return lines.join('\n');
    }
    // Keep only the location, never message strings, captured notes, recordings, or paths.
    const recent=[];
    addEventListener('error',event=>{
        if (!event.lineno) return;
        const file=(event.filename||'').split('/').pop();
        recent.push((/^[a-z0-9-]+\.js$/i.test(file)?file:'页面')+':'+event.lineno);
        if(recent.length>4)recent.shift();
    });
    function feedback(){
        const dialog=document.createElement('dialog');
        dialog.className='mtu-dialog';
        dialog.setAttribute('aria-label','反馈问题');
        dialog.innerHTML='<form method="dialog"><header><strong>反馈问题</strong><button aria-label="关闭">×</button></header>'+
            '<label>发生在哪个页面？<select></select></label>'+
            '<textarea maxlength="1300" rows="4" aria-label="问题描述" placeholder="做了什么？遇到了什么问题？"></textarea>'+
            '<label class="device-consent"><input type="checkbox">附上设备和音频信息</label><pre hidden></pre>'+
            '<p>复制后可通过抖音私信反馈。GitHub 问题会公开，请先检查内容。</p>'+
            '<footer><button type="button" data-copy>复制报告</button><a target="_blank" rel="noopener noreferrer">前往 GitHub</a></footer></form>';
        document.body.append(dialog);
        const pick=dialog.querySelector('select'), field=dialog.querySelector('textarea'), include=dialog.querySelector('input');
        const pre=dialog.querySelector('pre'), link=dialog.querySelector('a');
        for(const [value,label] of Object.entries(labels))pick.add(new Option(label,value));
        pick.value=App.currentPage;
        pre.textContent=diagnostics();
        const report=()=>labels[pick.value]+' · '+field.value.trim()+(include.checked?'\n\n'+pre.textContent:'');
        function sync(){
            pre.hidden=!include.checked;
            link.href='https://github.com/huangji666666/music-toolbox-ultra/issues/new?title='+
                encodeURIComponent('['+labels[pick.value]+'] '+field.value.trim().slice(0,40))+'&body='+encodeURIComponent(report());
        }
        dialog.oninput=sync;
        dialog.querySelector('[data-copy]').onclick=async()=>{
            try {await navigator.clipboard.writeText(report());dialog.close();toast('已复制反馈内容');}
            catch {const output=document.createElement('textarea');output.value=report();dialog.append(output);output.select();
                if(document.execCommand('copy')){dialog.close();toast('已复制反馈内容');}else{output.readOnly=true;}}
        };
        dialog.onclick=e=>{if(e.target===dialog)dialog.close();};
        dialog.onclose=()=>dialog.remove();
        sync();
        dialog.showModal();
    }
    function init(){
        const tools=document.createElement('details');
        tools.id='mtu-backup';tools.className='settings-section';
        tools.innerHTML='<summary class="settings-title">数据与反馈</summary><p>备份调弦、编排、练习记录、收藏和外观设置。</p>'+
            '<div class="hub-actions"><button data-backup>导出备份</button><button data-restore>恢复备份</button><button data-report>反馈问题</button></div>'+
            '<input type="file" hidden accept=".json,application/json"><button type="button" class="intro-demo">试听启动音</button>';
        const actions=document.querySelector('#page-settings .settings-actions');
        if(actions)actions.before(tools);else byId('page-settings').append(tools);
        if (!PACKAGED_ANDROID && location.protocol !== 'file:') {
            const reset=byId('start-reset-btn');
            reset.textContent='重置缓存与本机数据';
            tools.append(reset);
        }
        tools.querySelector('[data-backup]').onclick=exportBackup;
        tools.querySelector('[data-report]').onclick=feedback;
        const input=tools.querySelector('input');
        input.onchange=()=>getFile(input);
        tools.querySelector('[data-restore]').onclick=()=>{
            if (busy())return toast('请先结束播放或录音');
            if (!PACKAGED_ANDROID)input.click();
            else if (!UltraEntry.send({action:'open'}))toast('文件服务尚未就绪');
        };
        tools.querySelector('.intro-demo').onclick=async()=>{await AudioEngine.init();AudioEngine.playIntro();};
    }
    window.ToolboxData={init,receive,feedback,busy};
})();
