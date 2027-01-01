// Three deterministic one-shot banks. The player uses the same PCM path as the existing drums.
import {mkdirSync,writeFileSync} from 'node:fs';
import {Buffer} from 'node:buffer';

const root=new URL('../',import.meta.url);
const rate=32000, tau=Math.PI*2;
const labels={kick:'底鼓',snare:'军鼓',hat:'闭镲',clap:'手拍',openhat:'开镲',bass:'低音',rim:'边击',crash:'吊镲'};
const levels={kick:.26,snare:.21,hat:.145,clap:.205,openhat:.17,bass:.26,rim:.18,crash:.17};

// Frequencies in Hz, times in milliseconds. Each partial can glide into its resonance.
function render(ms,seed,play){
    const x=new Float64Array(Math.round(ms*rate/1000));
    function tone(hz,decay,gain,bend=0,slide=8){
        for(let i=0;i<x.length;i++){
            const t=i*1000/rate;
            const cycles=hz*t+bend*slide*(1-Math.exp(-t/slide));
            x[i]+=gain*Math.sin(tau*cycles/1000)*Math.exp(-t/decay);
        }
    }
    // Seeded contact noise. The second low-pass softens the top end on the acoustic voices.
    function brush(low,high,decay,gain,start=0,rise=.22){
        let upper=0,lower=0,band=0;
        const a=1-Math.exp(-tau*high/rate),b=1-Math.exp(-tau*low/rate);
        for(let i=Math.round(rate*start/1000);i<x.length;i++){
            seed=(Math.imul(seed,1664525)+1013904223)>>>0;
            const noise=seed/2147483648-1,t=i*1000/rate-start;
            upper+=a*(noise-upper);
            lower+=b*(noise-lower);
            band+=a*(upper-lower-band);
            x[i]+=gain*band*Math.min(1,t/rise)*Math.exp(-t/decay);
        }
    }
    // Close partials beat against each other as the cymbal rings out.
    function metal(hz,decay,gain){
        const ratios=[1,1.019,1.417,1.735,2.11,2.136,2.508,2.95];
        ratios.forEach((ratio,i)=>tone(hz*ratio,decay/(1+i*.12),gain/(1+i*.3),hz*.06,3.5));
    }
    play(tone,brush,metal);
    const cut=Math.exp(-tau*90/rate);
    let hp=0,prev=0;
    for(let i=0;i<x.length;i++){
        const sample=Math.tanh(x[i]);
        hp=cut*(hp+sample-prev);prev=sample;
        const fade=Math.min(1,i/(rate*.00022),(x.length-1-i)/(rate*.011));
        x[i]=hp*Math.sin(Math.PI*.5*fade)**2;
    }
    return x;
}

const kits=[
    {id:'cedar',name:'原木敲击',seed:6301,voices:{
        kick:[153,(tone,brush)=>{
            tone(148,34,1.2,137,9);tone(302,22,.53,26);tone(570,16,.24);tone(948,7,.24);
            brush(260,2550,6,.8);
        }],
        snare:[170,(tone,brush)=>{
            tone(280,32,.75,46);tone(492,21,.58);tone(795,13,.44);tone(2120,5,.33);
            brush(700,3800,17,1.44);brush(1800,5200,31,.81,3,3);
        }],
        hat:[76,(tone,brush)=>{
            tone(3740,6,.28);tone(5150,6,.22);brush(2750,6700,5,2.3);
            for(const start of [3,7,14])brush(1600,5600,6,1.5,start);
        }],
        clap:[145,(tone,brush)=>{
            tone(880,12,.24);tone(1290,8,.14);
            for(const start of [0,8,13])brush(470,3600,13,1.6,start);
            brush(1400,5900,27,.96,14);
        }],
        openhat:[229,(tone,brush)=>{
            tone(3110,12,.27);tone(4420,28,.22);
            for(const start of [0,5,10,16,28,34,39])brush(2200,6900,9,1.58,start);
            brush(1400,4900,35,.75,32,16);
        }],
        bass:[315,(tone,brush)=>{
            tone(121,78,1.15,36,6);tone(242,65,.61,18);tone(484,35,.13);
            tone(720,27,.15);brush(260,3700,4,.47);
        }],
        rim:[97,(tone,brush)=>{
            tone(847,17,.95);tone(1319,16,.59);tone(2240,10,.39);tone(3320,3,.18);
            brush(700,6500,4,.83);
        }],
        crash:[412,(tone,brush,metal)=>{
            metal(1610,115,.28);brush(1080,8800,60,1.15);brush(2460,6700,91,1.18,4,20);
        }]
    }},
    {id:'brush',name:'爵士鼓刷',seed:17327,voices:{
        kick:[191,(tone,brush)=>{
            tone(116,46,1.22,123,12);tone(233,26,.64,195,8);tone(444,13,.37);
            brush(190,2420,10,1.7);
        }],
        snare:[236,(tone,brush)=>{
            tone(204,33,.44,43);tone(363,25,.16);
            brush(410,3800,11,1.6);brush(850,4550,51,1.88,1,14);brush(1350,7400,42,1.25,35,47);
        }],
        hat:[108,(tone,brush,metal)=>{
            metal(2390,24,.124);brush(2950,11600,17,1.84);brush(4100,8200,23,1,3,4);
        }],
        clap:[155,(tone,brush)=>{
            tone(410,19,.24,87);tone(870,14,.19);
            for(const start of [0,5,17,24])brush(550,3200,10,1.95,start,.65);
            brush(1240,6100,20,.86,22,5);
        }],
        openhat:[252,(tone,brush,metal)=>{
            metal(2640,70,.085);brush(2200,11700,44,2);brush(4900,12500,58,1.48,1,18);
        }],
        bass:[361,(tone,brush)=>{
            tone(110,92,1.15,14,9);tone(220,65,.53,48);tone(330,67,.36);tone(556,21,.21);
            brush(530,4100,7,.52);
        }],
        rim:[93,(tone,brush)=>{
            tone(515,15,.54);tone(1123,13,.5);tone(1831,8,.21);
            brush(460,5100,8,1.25);brush(2050,6750,17,.83,4,8);
        }],
        crash:[540,(tone,brush,metal)=>{
            metal(1960,153,.14);metal(3195,105,.062);
            brush(1240,11600,96,1.62);brush(3900,13100,120,1.96,2,28);
        }]
    }},
    {id:'pulse',name:'数码脉冲',seed:45787,voices:{
        kick:[139,(tone,brush)=>{
            tone(127,28,1.35,505,6.1);tone(254,22,.42,1010,6.1);tone(1390,3,.34,-720,1.7);
            brush(610,8100,2,.45);
        }],
        snare:[119,(tone,brush)=>{
            tone(235,24,.84,480,7);tone(705,12,.34,1440,7);
            brush(1350,9200,12,1.94);brush(2850,11500,6,1.4,21);
        }],
        hat:[55,(tone,brush,metal)=>{
            metal(3360,8,.27);brush(4140,13600,5,2.4);brush(2360,13000,4,1.45,8);
        }],
        clap:[119,(tone,brush)=>{
            tone(635,10,.29,695,1.9);
            for(const start of [0,10,20])brush(1400,8050,6,2.27,start);
            brush(2300,6000,15,1.4,20);
        }],
        openhat:[173,(tone,brush,metal)=>{
            metal(3100,37,.23);brush(3830,12600,29,2.3);brush(3420,13400,22,2,27,4);
        }],
        bass:[326,(tone)=>{
            tone(116,85,1.48,136,5);tone(232,77,.31,272,5);
            tone(348,41,.27,408,5);tone(464,26,.24,544,5);
        }],
        rim:[63,(tone)=>{
            tone(1260,11,1,1030,1.5);tone(2520,6,.22,2060,1.5);tone(3690,4,.14);
        }],
        crash:[380,(tone,brush,metal)=>{
            metal(3130,91,.22);tone(1460,42,.35,2110,16);
            brush(2630,12750,73,2);brush(940,6600,55,.81,16,14);
        }]
    }}
];

function encode(x,role){
    // Match the player's 50 ms energy window; retain headroom for sample-rate conversion.
    let peak=0,power=0,strongest=0;
    const width=rate*.05;
    for(let i=0;i<x.length;i++){
        peak=Math.max(peak,Math.abs(x[i]));
        power+=x[i]**2;
        if(i>=width)power-=x[i-width]**2;
        strongest=Math.max(strongest,power/width);
    }
    const scale=Math.min(.86/peak,levels[role]/Math.sqrt(strongest));
    const bytes=Buffer.alloc(44+x.length*2);
    bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);
    bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);
    bytes.writeUInt32LE(rate,24);bytes.writeUInt32LE(rate*2,28);bytes.writeUInt16LE(2,32);
    bytes.writeUInt16LE(16,34);bytes.write('data',36);bytes.writeUInt32LE(x.length*2,40);
    for(let i=0;i<x.length;i++)bytes.writeInt16LE(Math.round(x[i]*scale*32767),44+i*2);
    return bytes;
}

const samples=[];
mkdirSync(new URL('assets/drums/',root),{recursive:true});
for(const kit of kits){
    for(const [index,role] of Object.keys(labels).entries()){
        const [duration,play]=kit.voices[role];
        const data=render(duration,kit.seed+index*113,play);
        const bytes=encode(data,role),file='assets/drums/'+kit.id+'-'+role+'.wav';
        writeFileSync(new URL(file,root),bytes);
        samples.push({id:'drum_'+kit.id+'_'+role,file,name:kit.name+' · '+labels[role],role,
            source:'Original deterministic synthesis: tools/build_percussion.mjs',author:'音乐工具箱 Ultra · 原创程序合成',
            license:'CC0-1.0',sampleRate:rate,channels:1,duration:data.length/rate,bytes:bytes.length});
    }
}
writeFileSync(new URL('licenses/percussion-sources.json',root),JSON.stringify({version:'13.5.41',samples},null,2)+'\n');
console.log(samples.length,'one-shots,',samples.reduce((n,s)=>n+s.bytes,0),'bytes');
