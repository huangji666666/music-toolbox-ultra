/* Only the packaged Android host can attach these origin-bound message ports. */
(() => {
    'use strict';
    if (!PACKAGED_ANDROID) return;
    const byId = id => document.getElementById(id);
    const size = bytes => (bytes < 1000000 ? Math.ceil(bytes/1000)+' KB' : (bytes/1000000).toFixed(1)+' MB');
    const labels = {check:'检查更新',download:'下载新版',resume:'继续下载',pause:'暂停下载',install:'安装更新'};
    let port, dialog, latest, offered, noticeTimer;
    const starting={state:'checking',title:'正在检查更新',detail:'正在连接 GitHub',action:'',
        channel:'stable',wifiOnly:true,current:document.documentElement.dataset.appVersion,history:[],count:0};
    function send(action,options={}) {
        if (!port) return toast('更新服务正在启动');
        port.postMessage(JSON.stringify({action,...options}));
    }
    function renderPanel() {
        const s=latest;
        const find=selector=>dialog.querySelector(selector);
        const title=find('.apk-line strong'), version=find('.apk-line small');
        title.textContent=s.title;
        version.textContent=s.current?'v'+s.current+(s.count?' → '+s.version:''):'';
        find('.apk-detail').textContent=s.detail;
        const transfer=s.state==='downloading'||s.state==='paused';
        const bar=find('progress');
        bar.hidden=!transfer&&!['checking','verifying'].includes(s.state);
        if (transfer&&s.total) bar.value=s.progress; else bar.removeAttribute('value');
        const speed=find('.apk-speed');
        speed.hidden=!transfer;
        if (transfer) speed.textContent=s.progress+'% · '+size(s.done)+' / '+size(s.total)+
            (s.speed?' · '+size(s.speed)+'/秒':'')+(s.eta>0?' · 约 '+s.eta+' 秒':'');
        const log=find('.apk-history');
        log.hidden=!s.count;
        const key=s.channel+':'+s.versionCode;
        if (log.dataset.release!==key) {
            log.replaceChildren();
            log.dataset.release=key;
            if (s.count>1) {
                const n=document.createElement('p');
                n.textContent='共 '+s.count+' 个版本，直接安装最新版即可。';
                log.append(n);
            }
            for (const item of s.history) {
                const h=document.createElement('strong'), list=document.createElement('ul');
                h.textContent='v'+item.version+' · '+item.date;
                for(const text of item.notes){
                    const li=document.createElement('li');
                    li.textContent=text;
                    list.append(li);
                }
                log.append(h,list);
            }
        }
        find('select').value=s.channel;
        find('select').disabled=['downloading','verifying','installing'].includes(s.state);
        find('input').checked=s.wifiOnly;
        find('[data-cancel]').hidden=!transfer;
        const action=find('button.primary');
        action.hidden=!s.action;
        action.textContent=s.state==='permission'?'前往授权':labels[s.action]||'重试';
    }

    function show() {
        if (dialog?.open) return;
        MusicTips.close();
        dialog=document.createElement('dialog');
        dialog.className='mtu-dialog';
        dialog.id='apk-update-panel';
        dialog.setAttribute('aria-label','应用更新');
        dialog.innerHTML='<header><strong>应用更新</strong><button aria-label="关闭">×</button></header>'+
            '<div class="apk-line"><strong role="status"></strong><small></small></div><p class="apk-detail"></p>'+
            '<progress class="apk-progress" aria-label="更新进度" max="100"></progress><p class="apk-speed"></p>'+
            '<div class="apk-history" tabindex="0" aria-label="新版本内容"></div>'+
            '<details class="apk-settings"><summary>更新设置</summary>'+
            '<label class="device-option">版本渠道<select><option value="stable">稳定版</option><option value="beta">体验版</option></select></label>'+
            '<label class="device-option">免费 Wi-Fi 下自动下载<input type="checkbox"></label>'+
            '<p>从 GitHub Releases 获取安装包，安装前由你确认。</p></details>'+
            '<footer><button data-cancel>取消下载</button><button data-dismiss>稍后</button><button class="primary"></button></footer>';
        const current=dialog;
        current.querySelector('header button').onclick=current.querySelector('[data-dismiss]').onclick=()=>current.close();
        current.querySelector('[data-cancel]').onclick=()=>send('cancel');
        current.querySelector('button.primary').onclick=()=>{
            if (latest.action==='install' && ToolboxData.busy()) {current.querySelector('.apk-detail').textContent='请先结束播放或录音，再安装更新。';return;}
            if (latest.action) send(latest.action);
        };
        current.onchange=()=>send('settings',{channel:current.querySelector('select').value,wifiOnly:current.querySelector('input').checked});
        current.onclick=event=>{if(event.target===current)current.close();};
        current.onclose=()=>current.remove();
        document.body.append(current);
        renderPanel();
        current.showModal();
    }
    function receive(data) {
        latest=data;
        const {state,title,detail,progress,current}=data;
        const downloading=state==='downloading', checking=['checking','verifying','installing'].includes(state);
        const text=downloading?'下载中 '+progress+'%':title;
        const hub=byId('hub-download');
        hub.querySelector('strong').textContent=text;
        hub.querySelector('small').textContent=detail;
        hub.querySelector('progress').hidden=!downloading;
        if(downloading)hub.querySelector('progress').value=progress;
        byId('hub-update').textContent=data.count||checking?'更新详情':'检查更新';
        const version=document.querySelector('.hub-brand small');
        if(current)version.textContent='BY 黄鸡 · Android v'+current;
        const small=byId('settings-update-check');
        if(small){
            small.dataset.state=state;
            small.querySelector('output').textContent=text;
            const meter=small.querySelector('progress');
            meter.hidden=!checking&&!downloading;
            if(downloading)meter.value=progress;else meter.removeAttribute('value');
        }
        UltraEntry.updateStatus(state,title,detail,progress);
        if(dialog?.open)renderPanel();
        if (['available','ready'].includes(state)&&offered!==data.versionCode) {
            offered=data.versionCode;
            clearTimeout(noticeTimer);
            noticeTimer=setTimeout(()=>{
                if (!['available','ready'].includes(latest.state)||latest.versionCode!==offered||document.hidden||
                    ToolboxData.busy()||AudioEngine.micStream?.active||window.UltraPitch?.active||
                    document.querySelector('dialog[open],.practice-modal,#music-tip-card')||
                    !byId('start-mask').hidden||App.currentPage!=='tuner')return;
                show();
            },byId('start-mask').hidden?120:2000);
        }
    }
    function check() {
        show();
        if(['offline','latest','ahead','error'].includes(latest.state)&&latest.action==='check') send('check');
    }

    function configureAudio() {
        const section=document.createElement('details');
        section.className='settings-section';
        section.id='android-options';
        section.innerHTML='<summary class="settings-title">安卓音频与后台播放</summary>';
        function option(id,key,title,subtitle,event) {
            const row=document.createElement('label');
            row.className='device-option';
            row.innerHTML='<span>'+title+'<small>'+subtitle+'</small></span><input type="checkbox" id="'+id+'">';
            const input=row.querySelector('input');
            try{input.checked=localStorage.getItem(key)!=='0';}catch{}
            input.onchange=()=>{
                try{localStorage.setItem(key,input.checked?'1':'0');}
                catch{input.checked=!input.checked;toast('无法保存此选项');return;}
                if(id==='background-beat-enabled'&&input.checked) {
                    const native=byId('native-beat-enabled');
                    if(!native.checked) {
                        native.checked=true;
                        localStorage.setItem('mtu_native_beat_v42','1');
                    }
                    UltraEntry.send({action:'notifications'});
                }
                if(id==='native-beat-enabled') {
                    const background=byId('background-beat-enabled');
                    if(!input.checked) background.checked=false;
                    localStorage.setItem('mtu_bg_beat_v42',background.checked?'1':'0');
                }
                window.dispatchEvent(new Event(event));
            };
            section.append(row);
        }
        option('native-pitch-enabled','mtu_native_pitch_v42','原生调音','仅用于调音器。设备不支持时自动切回兼容模式。','mtu-pitch-preference');
        option('native-beat-enabled','mtu_native_beat_v42','低延迟节拍','采样音色、混响关闭时使用原生音频。','mtu-beat-preference');
        option('background-beat-enabled','mtu_bg_beat_v42','后台节拍','同时启用低延迟节拍。可在系统通知中暂停或结束。','mtu-beat-preference');
        byId('mtu-backup').before(section);
        if (!byId('native-beat-enabled').checked) byId('background-beat-enabled').checked=false;
        section.addEventListener('change',()=>permissions(UltraEntry.device()));
    }
    function init() {
        byId('start-update-check').hidden=true;
        const hub=byId('hub-download');
        hub.hidden=false;
        hub.innerHTML='<strong></strong><progress class="apk-progress" max="100" aria-label="安装包下载进度" hidden></progress><small></small>';
        configureAudio();
        receive(starting);
        addEventListener('message',event=>{
            if (event.data!=='ultra:updates'||event.ports?.length!==1||event.source)return;
            port?.close();
            port=event.ports[0];
            port.onmessage=e=>receive(JSON.parse(e.data));
            send('status');
        });
    }
    function permissions(device) {
        const background=byId('background-beat-enabled');
        if (background) background.previousElementSibling.querySelector('small').textContent=
            !device.notifications&&background.checked ? (device.notificationAsked ?
                '当前仅支持前台播放。在系统设置中打开通知即可使用后台节拍。' :
                '首次播放时允许通知，即可在后台暂停、继续或结束。') :
            '同时启用低延迟节拍。可在系统通知中暂停或结束。';
    }
    window.ApkUpdates={init,check,permissions};
})();
