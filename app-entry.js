/* Startup, audio consent and the shared information panel. */
(() => {
    'use strict';
    const byId = id => document.getElementById(id);
    const read = key => { try { return localStorage.getItem(key); } catch { return null; } };
    const write = (key,value) => { try { localStorage.setItem(key,value); } catch {} };
    const reduced = () => document.documentElement.dataset.motion === 'reduced' ||
        matchMedia('(prefers-reduced-motion: reduce)').matches;
    const welcome = byId('start-mask');
    const pill = byId('music-tip-pill');
    const toggle = pill.querySelector('button');
    const embedded = window.top && window !== window.top;
    const retry = byId('tuner-mic-retry');
    let devicePort, device = {}, permission, userStarted = false, waking = false, micPending;
    let feedbackTimer, welcomeTimer, welcomed = false;
    const ring = document.createElementNS('http://www.w3.org/2000/svg','svg');
    ring.setAttribute('viewBox','0 0 44 44');
    ring.setAttribute('aria-hidden','true');
    ring.classList.add('hub-ring');
    ring.innerHTML = '<circle cx="22" cy="22" r="20" pathLength="100"/>';
    const hint = document.createElement('span');
    hint.className = 'hub-status';
    hint.setAttribute('role','status');
    pill.append(ring,hint);

    function syncTheme() {
        const dark = document.body.dataset.theme === 'dark';
        const color = getComputedStyle(document.body).getPropertyValue('--bg').trim();
        document.querySelector('meta[name="theme-color"]').content = color;
        document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
        if (devicePort) devicePort.postMessage(JSON.stringify({
            action:'theme', mode:App.themeManual ? document.body.dataset.theme : 'auto', color
        }));
    }

    function dismissWelcome(quick=false) {
        if (welcomed) return;
        welcomed = true;
        clearTimeout(welcomeTimer);
        write('music_toolbox_welcomed','1');
        const mark = welcome.firstElementChild;
        const icon = mark.querySelector('img');
        const dst = pill.getBoundingClientRect(), src = icon.getBoundingClientRect();
        const finish = () => {
            welcome.hidden = true;
            if (!quick && !reduced()) toggle.animate?.([
                {transform:'scale(.87)'},{transform:'scale(1.09)',offset:.55},{transform:'scale(1)'}
            ], {duration:275,easing:'ease-out'});
        };
        welcome.style.pointerEvents='none';
        if (quick || reduced() || !icon.animate || !src.width) { finish(); return; }
        const x = dst.left + dst.width/2 - src.left - src.width/2;
        const y = dst.top + dst.height/2 - src.top - src.height/2;
        welcome.animate([{opacity:1},{opacity:0}],{duration:360,fill:'forwards',easing:'ease-in-out'});
        mark.style.transformOrigin = '50% ' + (src.top-mark.getBoundingClientRect().top+src.height/2) + 'px';
        const flight=mark.animate([
            {transform:'translate(0,0) scale(1)'},
            {transform:'translate(' + x*.19 + 'px,' + y*.47 + 'px) scale(.68)',offset:.44},
            {transform:'translate(' + x + 'px,' + y + 'px) scale(.25)'}
        ],{duration:385,fill:'forwards',easing:'cubic-bezier(.5,0,.2,1)'});
        flight.onfinish=flight.oncancel=finish;
    }

    function showWelcome() {
        if (document.body.dataset.returning || embedded) {
            welcome.hidden = true;
            return;
        }
        welcome.addEventListener('click',()=>dismissWelcome(true),{once:true});
        document.addEventListener('keydown',()=>dismissWelcome(true),{once:true});
        welcomeTimer = setTimeout(()=>dismissWelcome(),reduced()?750:1370);
    }

    // Permission state is never inferred from a previous success alone.
    function micGranted() {
        userStarted = true;
        write('music_toolbox_mic_used','1');
        if (App.currentPage !== 'tuner') return;
        if (window.UltraPitch?.active) { AudioEngine.showMicRetry(false); return; }
        const context = AudioEngine.ctx;
        if (!context) return;
        const refresh = () => {
            if (document.hidden || App.currentPage !== 'tuner' || !AudioEngine.micStream?.active) return;
            const stopped = context.state !== 'running';
            if (stopped) retry.textContent = '轻点恢复调音';
            AudioEngine.showMicRetry(stopped);
        };
        if (!context._mtuWatch) {
            context._mtuWatch = true;
            context.addEventListener?.('statechange',refresh);
        }
        refresh();
    }

    function micFailed(reason) {
        retry.textContent = reason === 'NotAllowedError' ? '重试麦克风' : '重新连接';
        userStarted=false;
        write('music_toolbox_mic_used','0');
    }

    function requestMic() {
        if (document.hidden || App.currentPage !== 'tuner' || window.UltraAndroid?.paused) return;
        if (micPending) {
            AudioEngine.resumeOutput()?.catch(()=>{});
            return micPending;
        }
        retry.disabled=true;
        retry.textContent='连接中…';
        AudioEngine._micRecoveries=0;
        micPending=AudioEngine.ensureMicrophone().then(ok=>{
            if (!ok && !document.hidden && App.currentPage==='tuner') {
                micFailed(AudioEngine.micError);
                AudioEngine.showMicRetry(true);
            }
            return ok;
        }).catch(()=>{
            micFailed();
            AudioEngine.showMicRetry(true);
            toast('请轻点重新连接麦克风');
        }).finally(()=>{
            retry.disabled=false;
            micPending=null;
        });
        return micPending;
    }

    async function restoreMic() {
        if (waking || !App._readyV34 || App.currentPage!=='tuner' || document.hidden ||
            window.UltraAndroid?.paused || micPending || AudioEngine._micPromise) return;
        if (AudioEngine.micStream?.active || window.UltraPitch?.active) { micGranted(); return; }
        retry.textContent = '轻点启用麦克风';
        AudioEngine.showMicRetry(true);
        if (!userStarted && (embedded || read('music_toolbox_mic_used')!=='1')) return;
        waking = true;
        try {
            if (!PACKAGED_ANDROID && !permission && navigator.permissions?.query) {
                try {
                    permission=await navigator.permissions.query({name:'microphone'});
                    permission.onchange=()=>{
                        if (permission.state === 'granted') return;
                        AudioEngine.releaseMicrophone();
                        micFailed('NotAllowedError');
                        AudioEngine.showMicRetry(true);
                    };
                } catch {}
            }
            if (PACKAGED_ANDROID ? device.mic === true : permission?.state === 'granted') {
                if (App.currentPage === 'tuner' && !AudioEngine.micStream?.active && !window.UltraPitch?.active) requestMic();
            }
        } finally { waking=false; }
    }

    function unlock(event) {
        if (!event.isTrusted || event.target.closest?.('#start-mask,#music-tip-pill,#quick-theme,.theme-btn')) return;
        if (event.type === 'keydown' && !['Enter',' '].includes(event.key)) return;
        if (AudioEngine.ctx) {
            if (AudioEngine.ctx.state !== 'running') AudioEngine.resumeOutput()?.catch(()=>{});
            return;
        }
        if (!(window.AudioContext || window.webkitAudioContext) ||
            event.target.closest?.('#tuner-mic-retry,nav,#page-settings,.top-bar,#music-tip-card,.mtu-dialog,#support-modal,#contact-modal,.hub-backdrop')) return;
        AudioEngine.init().catch(()=>toast('音频初始化失败，请轻点重试'));
    }

    function updateStatus(state,title,detail,percent) {
        const words = {checking:'检查更新中',latest:'已是最新版本',ready:'新版本已就绪',
            offline:'当前离线',error:'检查失败，可重试',local:'本地单文件',downloading:'正在下载',applying:'正在更新'};
        const hasProgress = state==='downloading' && Number.isFinite(percent) &&
            (PACKAGED_ANDROID || /\d+\/\d+/.test(detail));
        const status = state==='error' && PACKAGED_ANDROID ? title : hasProgress ? '下载中 '+ Math.round(percent)+'%' : words[state] || title;
        const previous=pill.dataset.update;
        pill.dataset.update=state;
        pill.classList.toggle('hub-busy',['checking','applying','verifying','installing'].includes(state)||state==='downloading'&&!hasProgress);
        pill.classList.toggle('hub-progress',hasProgress);
        if(hasProgress)ring.firstElementChild.style.strokeDasharray=Math.max(0,Math.min(100,percent))+' 100';
        else ring.firstElementChild.style.removeProperty('stroke-dasharray');
        toggle.title='工具箱 · '+status;
        toggle.setAttribute('aria-label','工具箱信息与乐理贴士，'+status);
        if (!embedded && previous !== state && ['latest','error','offline','ready','available','downloaded'].includes(state)) {
            clearTimeout(feedbackTimer);
            hint.textContent=status;
            hint.classList.add('show');
            feedbackTimer=setTimeout(()=>hint.classList.remove('show'),2160);
        }
    }

    function checkUpdates(manual) {
        if (PACKAGED_ANDROID) return window.ApkUpdates?.check(manual);
        if (location.protocol==='file:') return toast('本地单文件请下载新版网页文件');
        if (PWAUpdate.lastState?.[0]==='ready') return PWAUpdate.apply();
        return PWAUpdate.checkNow();
    }

    let exportSession, exportId=0;
    function exportDiagnostic(blob,filename,share) {
        if (!devicePort) return Promise.reject(Error('请等应用准备就绪后导出'));
        if (exportSession) return Promise.reject(Error('正在处理另一份反馈包'));
        if (!(blob instanceof Blob) || blob.size<4 || blob.size>32*1024*1024) return Promise.reject(Error('反馈包大小需在 32 MB 以内'));
        return new Promise((resolve,reject)=>{
            const id=++exportId;
            devicePort.postMessage(JSON.stringify({action:'diagnostic',id,bytes:blob.size,filename,share}));
            exportSession={id,blob,share,resolve,reject};
        });
    }
    const saveDiagnostic=(blob,filename)=>exportDiagnostic(blob,filename,false);
    const shareDiagnostic=(blob,filename)=>exportDiagnostic(blob,filename,true);
    function nextChunk(data) {
        const session=exportSession;
        if (!session || session.id!==data.id) return;
        if (data.status!=='read') {
            exportSession=null;
            if (data.status==='noMail') session.reject(Error('未找到支持 ZIP 的邮箱应用，请先导出，再手动添加附件。'));
            else if (data.status==='error') session.reject(Error(session.share?'无法分享，请导出 ZIP 后手动添加附件。':'反馈包保存失败，请重试'));
            else session.resolve(data.status===(session.share?'shared':'saved'));
            return;
        }
        const reader=new FileReader();
        const {offset,id}=data;
        reader.onloadend=()=>{
            if (session!==exportSession) return;
            const chunk=reader.result?.split(',')[1]||'';
            devicePort.postMessage(JSON.stringify({action:'diagnosticChunk',id,offset,chunk}));
        };
        reader.readAsDataURL(session.blob.slice(offset,offset+96*1024));
    }

    function inset(pixels) {
        device.topInset=Number(pixels);
        document.documentElement.style.setProperty('--safe-t',device.topInset/devicePixelRatio+'px');
    }

    function initDevice() {
        if (!PACKAGED_ANDROID) return;
        document.addEventListener('click',event=>{
            if (!event.isTrusted || reduced() || window.UltraPitch?.active || AudioEngine.micStream?.active) return;
            if (event.target.closest?.('nav [data-page],#quick-theme button,#android-options input,.music-tip-toggle')) {
                devicePort?.postMessage('{"action":"selection"}');
            }
        },true);
        window.addEventListener('message',event=>{
            if (event.data!=='ultra:device' || event.ports?.length!==1 || event.source) return;
            exportSession?.reject(Error('应用已重启，请重新导出'));
            exportSession=null;
            devicePort?.close();
            devicePort=event.ports[0];
            devicePort.onmessage=message=>{
                const data=JSON.parse(message.data);
                if (data.type==='device') {
                    device={...data,frames:device.frames};
                    inset(data.topInset||0);
                    window.ApkUpdates?.permissions(data);
                    if (!App.themeManual && (document.body.dataset.theme==='dark')!==data.night) App.setTheme(data.night?'dark':'light',false);
                    restoreMic();
                } else if (data.type==='inset') inset(data.text);
                else if (data.type==='diagnostic') nextChunk(data);
                else if (data.type==='frames') {
                    device.hz=data.hz;
                    device.preferredHz=data.preferredHz;
                    device.frames=data.frames;
                } else window.ToolboxData?.receive(data);
            };
            devicePort.postMessage('{"action":"status"}');
            syncTheme();
        });
    }

    function bind() {
        byId('hub-update').onclick=()=>checkUpdates(true);
        byId('hub-help').onclick=()=>{MusicTips.close();Settings.showInfo();};
        byId('hub-diagnostics').onclick=()=>{MusicTips.close();window.ToolboxData.feedback();};
        if (location.protocol==='file:') {
            byId('start-install-btn').hidden=true;
            byId('start-install-hint').hidden=true;
            byId('hub-update').textContent='版本说明';
            byId('hub-update').onclick=()=>{const log=byId('toolbox-about').querySelector('details');log.open=true;log.scrollIntoView({block:'nearest'});};
        }
        document.addEventListener('click',unlock,true);
        document.addEventListener('keydown',unlock,true);
        document.addEventListener('pointerdown',unlock,true);
        document.addEventListener('pointerup',unlock,true);
        if (PWAUpdate.lastState) updateStatus(...PWAUpdate.lastState);
        initDevice();
        syncTheme();
        window.ToolboxData.init();
        if (PACKAGED_ANDROID) window.ApkUpdates.init();
    }

    window.UltraEntry={requestMic,restoreMic,micGranted,micFailed,syncTheme,updateStatus,checkUpdates,saveDiagnostic,shareDiagnostic,
        device:()=>device, send:request=>{
            if(!devicePort) return false;
            devicePort.postMessage(JSON.stringify(request));
            return true;
        }};
    document.addEventListener('DOMContentLoaded',async()=>{
        if (embedded) welcome.hidden=true;
        try {
            bind();
            if (!App._readyV34) await App.startApp();
            showWelcome();
            restoreMic();
        } catch (error) {
            console.error('工具箱未能启动',error);
            welcome.hidden=true;
            toast('启动未完成，请重新打开音乐工具箱',5000);
        }
    },{once:true});
})();
