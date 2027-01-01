import React,{useLayoutEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {attach,makeCoatings} from './renderer';
import css from './style.css';

const style=document.createElement('style');style.textContent=css;document.head.append(style);
function Sound(){return <svg aria-hidden="true" viewBox="0 0 40 40" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round"><path d="M6 18v4m7-10v16m7-22v28m7-23v18m7-12v6"/></svg>}
function Sample({reference,stage,canvas}){
 return <section className="lg-sample">
  <h2>{reference?'CSS 毛玻璃':'WebGL2 液态玻璃'}<small>{reference?'模糊 9 px':'清透 · 折射 44'}</small></h2>
  <div className="lg-scene" ref={stage} aria-hidden="true">
   {reference?<><i className="lg-frost"/><i className="lg-disc"/></>:<canvas ref={canvas}/>}
   <div className="lg-mark"><Sound/></div><div className="lg-plus">+</div>
  </div>
 </section>
}
function Lab({close}){
 const canvas=useRef(),lower=useRef(),upper=useRef();
 const controls=useRef({play:!matchMedia('(prefers-reduced-motion: reduce)').matches&&document.documentElement.dataset.motion!=='reduced',side:0});
 const [error,fail]=useState(false),[values,set]=useState(controls.current);
 function change(diff){controls.current={...controls.current,...diff};set(controls.current);controls.update?.()}
 useLayoutEffect(()=>attach(lower.current,canvas.current,upper.current,controls,()=>fail(true)),[]);
 const [reduced,setReduced]=useState(!controls.current.play);
 useLayoutEffect(()=>{
  const mq=matchMedia('(prefers-reduced-motion: reduce)');
  const update=()=>setReduced(mq.matches||document.documentElement.dataset.motion==='reduced');
  mq.addEventListener?.('change',update);
  return ()=>mq.removeEventListener?.('change',update);
 },[]);
 return <div className="lg-lab">
  <header><h1>液态玻璃对照</h1>{close&&<button onClick={close} aria-label="关闭对照">完成</button>}</header>
  {error?<p role="status">当前设备无法启动 WebGL2，已保留原有界面。</p>:<>
   <Sample reference stage={upper}/><Sample stage={lower} canvas={canvas}/>
   <div className="lg-options"><div role="group" aria-label="镜片位置">
    {['分离','融合'].map((text,i)=><button key={i} aria-pressed={values.side===i} onClick={()=>change({side:i})}>{text}</button>)}
   </div><button disabled={reduced} onClick={()=>change({play:!values.play})}>{reduced?'减少动效':values.play?'暂停滚动':'继续滚动'}</button></div>
   <p>观察黑白刻度穿过镜片边缘时的弯折。切换「融合」，看右侧圆钮与镜片相连。</p>
  </>}
 </div>
}
function Tabs({host,onError}){
 const canvas=useRef(),controls=useRef({});
 // The renderer belongs to this canvas, not the current page.
 useLayoutEffect(()=>attach(host,canvas.current,null,controls,onError),[]);
 useLayoutEffect(()=>controls.retarget?.(host),[host]);
 return <canvas ref={canvas} aria-hidden="true"/>;
}
let mounted,observe,enabled=false,modal,coatings,loading;
const tabHosts='.page.active :is(.metro-subtabs,.board-tabs,.practice-mode-tabs,.chord-page-tabs,.ear-level-select,.cof-view-tabs)';
function detach(){if(mounted){mounted.root.unmount();mounted.node.remove();mounted=null}}
function sync(){
 const host=enabled&&coatings&&!modal&&document.querySelector(tabHosts);
 if(!mounted){
  if(!host)return;
  const node=document.createElement('div');
  node.className='lg-layer';node.setAttribute('aria-hidden','true');
  mounted={root:createRoot(node),node,host:null};
 }
 if(host===mounted.host&&(!host||mounted.node.parentNode===host))return;
 const {node,root}=mounted;
 mounted.host=host;
 if(host)host.prepend(node);else node.remove();
 root.render(<Tabs host={host} onError={()=>queueMicrotask(()=>{if(mounted?.root===root)detach()})}/>);
}
async function enable(on){
 if(on===enabled)return;
 enabled=on;observe?.disconnect();detach();
 if(on){
  if(!coatings){
   if(loading)return;
   loading=true;
   try{coatings=await makeCoatings()}catch(error){console.warn('Glass:',error)}finally{loading=false}
   if(!coatings||!enabled)return;
  }
  for(const [key,value] of Object.entries(coatings))document.body.style.setProperty('--lg-'+key,value);
  observe=new MutationObserver(sync);
  for(const page of document.querySelectorAll('.page'))observe.observe(page,{attributes:true,attributeFilter:['class']});
  sync();
 }
}
function compare(){
 if(modal)return;
 detach();const dialog=modal=document.createElement('dialog');dialog.className='lg-dialog';dialog.setAttribute('aria-label','液态玻璃对照');
 document.body.append(dialog);const root=createRoot(dialog);
 const done=()=>{root.unmount();dialog.remove();modal=null;sync()};
 if(dialog.showModal){dialog.onclose=done;dialog.showModal()}else dialog.setAttribute('open','');
 root.render(<Lab close={()=>dialog.close?dialog.close():done()}/>);
}
window.UltraGlass={enable,compare};
const standalone=document.getElementById('glass-lab');if(standalone)createRoot(standalone).render(<Lab/>);
