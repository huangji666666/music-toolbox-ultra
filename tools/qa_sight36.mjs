// Playwright lives in the QA environment, never in the offline package.
// Usage: node tools/qa_sight36.mjs [index.html | *Standalone.html]
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const engine = process.env.QA_ENGINE || 'chromium';
const browser = await createRequire(import.meta.url)('playwright')[engine].launch({executablePath:process.env.QA_BROWSER});
const failures = [];
const check = (label, passed, detail) => {
    if (!passed) failures.push(label);
    console.log(passed ? 'PASS' : 'FAIL', label, JSON.stringify(detail));
};
try {
    const p = await browser.newPage({viewport:{width:390,height:844}});
    const errors=[];
    p.on('pageerror', e=>errors.push(e.message));
    await p.addInitScript(()=>{
        let allowed=false;
        Object.defineProperty(navigator,'permissions',{value:{
            query:async({name})=>({state:allowed&&name==='microphone'?'granted':'prompt'})
        }});
        navigator.mediaDevices.getUserMedia = async () => {
            allowed=true;
            const ctx=AudioEngine.ctx, oscillator=ctx.createOscillator(), gain=ctx.createGain(), output=ctx.createMediaStreamDestination();
            oscillator.connect(gain).connect(output);
            gain.gain.value=0;
            oscillator.start();
            window.qaAudio={ctx,oscillator,gain};
            return output.stream;
        };
    });
    await p.goto(process.argv[2]?pathToFileURL(process.argv[2]).href:new URL('../index.html',import.meta.url).href);
    await p.waitForSelector('#start-mask',{state:'hidden'});await p.waitForFunction(()=>document.documentElement.dataset.coreReady==='true');await p.locator('#tuner-mic-retry').click();
    await p.waitForFunction(()=>AudioEngine.micStream?.active && SightSinging.exercise);
    await p.evaluate(()=>App.goPage('practice'));
    const report=await p.evaluate(()=>{
        const S=SightSinging, $=id=>document.getElementById('sight-'+id);
        $('notation').value='jianpu'; S.scoreLayout='horizontal';
        const pieces=SightCurriculum.catalog.filter(x=>x.training!=='rhythm');
        let missing=0, events=0;
        for (const item of pieces) {
            S.exercise=S.build(0,item); SightCurriculum.applySegment(S.exercise,'full'); S.renderScore();
            missing+=$('score').querySelectorAll('[aria-label^="· 级音"]').length;
            events+=$('score').querySelectorAll('.jianpu-note').length;
        }
        const degrees={};
        let wrongPitch=0;
        for(const mode of ['Major','Natural Minor','Harmonic Minor','Melodic Minor','Lydian','Dorian','Phrygian','Mixolydian']){
            const template=MusicTheory.scaleTemplates[mode];
            const midis=Array.from({length:12},(_,i)=>60+i);
            S.exercise={root:0,mode,training:'melody',meter:'4/4',bars:3,midis,durations:midis.map(()=>1)};
            S.renderScore();
            const labels=[...$('score').querySelectorAll('.jianpu-pitch b')].map(n=>n.textContent);
            if(labels.length!==12)wrongPitch++;
            labels.forEach((label,pitch)=>{
                const delta=label.startsWith('♯')?1:label.startsWith('♭')?-1:0;
                if(template[Number(label.at(-1))-1]+delta!==pitch)wrongPitch++;
            });
            if(mode==='Major'||mode==='Natural Minor')degrees[mode]=labels;
        }
        $('source').value='generated'; $('meter').value='4/4';
        const levels={};
        for(const training of ['melody','rhythm']) {
            $('training').value=training;
            const generate=d=>{ $('difficulty').value=d; return Array.from({length:24},(_,i)=>S.build(i).fullSeq); };
            const easy=generate('easy'),medium=generate('medium'),hard=generate('hard');
            levels[training]=easy.filter((seq,i)=>new Set([seq,medium[i],hard[i]].map(x=>JSON.stringify(x))).size===3).length;
        }
        let badBars=0,styles=0;
        for(const kind of ['melody','rhythm'])for(const meter of ['2/4','3/4','4/4','6/8','7/8'])for(const difficulty of ['easy','medium','hard']){
            $('training').value=kind; $('meter').value=meter; $('difficulty').value=difficulty;
            const [n,d]=meter.split('/').map(Number),span=n*4/d,variations=new Set();
            for(const style of ['classical','folk','pop','modal','rhythm']){
                $('style').value=style;
                const ex=S.build(8);
                variations.add(JSON.stringify(ex.fullSeq));
                let time=0;
                for(const [,duration] of ex.fullSeq){
                    if(time%span+duration>span||duration<=0)badBars++;
                    time+=duration;
                }
                if(time!==span*8||ex.meter!==meter||ex.style!==style)badBars++;
            }
            if(variations.size===5)styles++;
        }
        $('training').value='rhythm'; $('notation').value='drum';
        S.scoreLayout='one';
        S.exercise={root:0,mode:'Major',training:'rhythm',meter:'4/4',baseBpm:80,bpm:80,midis:[null,60,60,60,60,60],durations:[1,1,1,1,1,1],bars:2};
        const score=times=>{
            S.rhythmHits=times.map(start=>({valid:true,start,end:start+.06,midi:60}));
            const before=S.stats.sum; S.attempts++; S.evaluate();return S.stats.sum-before;
        };
        const expected=[.75,1.5,2.25,3,3.75],correct=score(expected),markers=$('score').querySelectorAll('.drum-detected-hit').length;
        const scores={correct,late:score(expected.map(t=>t+.08)),wrong:score([.51,.71,.91,1.11,1.33]),miss:score(expected.slice(1)),extra:score([.1,...expected]),scrambled:score([.75,1.6,2.15,3.1,3.65])};
        const P=ProgressionTraining,E=EarTraining;
        E.level='harmony'; P.selection=new Set(['maj']); const points=E.score;
        try {P.question=P.generate();E.answered=false;P.answer(P.question.label);}catch(e){if(!e.message.includes('至少')&&!e.message.includes('不足'))throw e;}
        const earned=E.score-points; P.selection.add('min');const choices=P.generate().options;
        return {pieces:pieces.length,missing,events,levels,scores,markers,earned,choices,wrongPitch,degrees,badBars,styles};
    });
    check('曲库变化音完整',report.pieces>=244&&report.events>0&&report.missing===0,[report.pieces,report.events,report.missing]);
    check('固定拍号难度区分',report.levels.melody===24&&report.levels.rhythm===24,report.levels);
    check('八种调式逐半音还原',report.wrongPitch===0&&report.degrees.Major[6]==='♯4'&&report.degrees.Major[3]==='♭3'&&report.degrees['Natural Minor'][11]==='♯7',report.degrees);
    check('五种拍号、五种风格逐小节闭合',report.badBars===0&&report.styles===30,[report.badBars,report.styles]);
    const s=report.scores;
    check('休止、延迟、错拍、漏拍、多拍',s.correct>99.9&&s.late>95&&s.wrong<40&&s.miss<90&&s.extra<90&&s.scrambled<95,s);
    check('多行谱面只显示所属拍点',report.markers===5,report.markers);
    check('单选不加分，双选保留干扰项',report.earned===0&&new Set(report.choices).size===2,[report.earned,report.choices]);
    const durations=await p.evaluate(async()=>{
        const S=SightSinging, $=id=>document.getElementById('sight-'+id);
        $('training').value='melody'; $('notation').value='staff'; $('source').value='library';
        $('tempo-mode').value='manual'; $('bpm').value='40'; S.practiceLength='full';
        const piece=SightCurriculum.catalog.find(x=>x.id.includes('twinkle'));
        S.exercise=S.build(0,piece);
        await S.toggleRecord(); const whole=Practice.maxDuration; S.finishRecord(); await Promise.resolve();
        const spans=[];
        for (const [meter,beats] of [['2/2',4],['6/8',3],['7/8',3.5]]) {
            S.exercise={...S.exercise,meter,midis:[60],durations:[beats],seq:[[0,beats]],bpm:120,baseBpm:120,bars:1};
            await S.toggleRecord(); spans.push([Practice.maxDuration,SightMetronome._measureDuration()]); S.finishRecord();await Promise.resolve();
        }
        const before=S.stats.total;
        for(let i=0;i<2;i++){
            S.next(1); await S.toggleRecord(); S.finishRecord(); S.finishRecord();
        }
        const marked=S.stats.total-before;
        App.goPage('tuner');return {whole,spans,marked};
    });
    check('整首与分母拍时长',durations.whole>=72&&durations.whole<74&&durations.spans.every(([d,m])=>d>=m&&d<m+.5),durations);
    check('连续两题首次评分且不重复记分',durations.marked===2,durations.marked);
    await p.waitForTimeout(550);
    check('停止视唱后立即调音',await p.evaluate(()=>!!AudioEngine.micStream?.active));
    const cancelled=await p.evaluate(async()=>{
        App.goPage('practice');
        const input=navigator.mediaDevices.getUserMedia;
        let resolve,signal;
        const called=new Promise(done=>signal=done);
        navigator.mediaDevices.getUserMedia=async()=>{signal();await new Promise(done=>resolve=done);return input();};
        const pending=SightSinging.toggleRecord();
        await called;
        SightSinging.setMode('free');resolve();await pending;
        navigator.mediaDevices.getUserMedia=input;
        return !SightSinging.recording&&!Practice.isRecording&&!AudioEngine.micStream?.active;
    });
    check('等待麦克风许可时切换模式取消旧请求',cancelled);
    await p.evaluate(async()=>{
        await Practice.toggleRec();
        const {ctx,oscillator,gain}=qaAudio,t=ctx.currentTime+.15;gain.gain.setValueAtTime(.2,t);
        [57,62,64,60,61].forEach((m,i)=>oscillator.frequency.setValueAtTime(440*2**((m-69)/12),t+i*.82));
        gain.gain.setValueAtTime(0,t+4.1);
    });
    await p.waitForTimeout(5300);
    const free=await p.evaluate(()=>({duration:Practice.maxDuration,notes:Practice.notes.map(n=>n.midi),mic:!!AudioEngine.micStream?.active,recording:Practice.isRecording}));
    check('连续换音和自由练习自动结束',free.duration===5&&!free.recording&&!free.mic&&free.notes.join()==='57,62,64,60,61',free);
    check('没有页面异常',!errors.length,errors);
    assert.deepEqual(failures,[]);
} finally { await browser.close(); }
