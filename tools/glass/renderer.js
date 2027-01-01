import shader from './lens.glsl';
const vertex=`#version 300 es
out vec2 uv;
void main(){
 vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
 uv=vec2(p.x,1.-p.y);
 gl_Position=vec4(2.*p-1.,0.,1.);
}`;
export const optics={material:'clear',refraction:44,spring:30.42};
// Only the comparison page needs an actual image behind the lens.
function ruler(){
 const src=document.createElement('canvas');src.width=384;src.height=192;
 const g=src.getContext('2d');
 const colors=['#1149db','#018bff','#22d8fb','#00bf99','#d3f442','#ffd347','#ff7147','#ff3969','#c24bf8','#7246ff','#444af6','#184df3'];
 colors.forEach((c,i)=>{g.fillStyle=c;g.fillRect(i*32,0,32,192)});
 g.fillStyle='#fff';g.fillRect(0,75,384,42);g.fillStyle='#0b101b';
 for(let i=0;i<48;i++){const length=i%4===0?42:i%2===0?25:13;g.fillRect(i*8,75,i%4===0?4:2,length);g.fillRect(i*8,111,4,6)}
 g.fillRect(0,75,384,2);g.fillRect(0,115,384,2);
 return src;
}
function pipeline(gl,src){
 const program=gl.createProgram();
 const fragment='#version 300 es\n'+(src?'#define RULER\n':'')+shader;
 for(const [type,code] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]){
  const s=gl.createShader(type);gl.shaderSource(s,code);gl.compileShader(s);
  if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s));
  gl.attachShader(program,s);gl.deleteShader(s);
 }
 gl.linkProgram(program);if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));
 gl.useProgram(program);
 const uniforms={};
 for(const key of ['size','center','halfSize','drop','offset','pulse','ink','tint','refraction','tile','coating','gloss'])uniforms[key]=gl.getUniformLocation(program,key);
 gl.uniform1f(uniforms.refraction,optics.refraction);
 let texture;
 if(src){
  texture=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,texture);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,src);
  gl.uniform1f(uniforms.tile,src.width);
 }
 return {u:uniforms,release(){if(texture)gl.deleteTexture(texture);gl.deleteProgram(program)}};
}
const contextOptions={alpha:true,premultipliedAlpha:false,depth:false,stencil:false,antialias:false,powerPreference:'low-power'};

// Render reusable, transparent lenses once. Dynamic controls inherit them without DOM walks.
export async function makeCoatings(){
 const canvas=document.createElement('canvas');
 const gl=canvas.getContext('webgl2',contextOptions);
 if(!gl)return null;
 let state;
 try{
  state=pipeline(gl);
  const {u}=state;
  gl.uniform1i(u.coating,1);
  const images=[];
  for(const [name,w,h] of [['pill',108,44],['square',50,44],['round',48,48],['wide',240,48]]){
   canvas.width=w*2;canvas.height=h*2;gl.viewport(0,0,canvas.width,canvas.height);
   gl.uniform2f(u.size,w,h);gl.uniform2f(u.center,w/2,h/2);gl.uniform2f(u.halfSize,w/2,h/2);
   gl.clear(gl.COLOR_BUFFER_BIT);gl.drawArrays(gl.TRIANGLES,0,3);
   if(gl.isContextLost())return null;
   images.push(new Promise(resolve=>canvas.toBlob(blob=>resolve([name,blob]))));
  }
  const results=await Promise.all(images);
  if(results.some(([,blob])=>!blob))return null;
  return Object.fromEntries(results.map(([name,blob])=>[name,`url(${URL.createObjectURL(blob)})`]));
 }finally{
  state?.release();gl.getExtension('WEBGL_lose_context')?.loseContext();
 }
}
export function attach(host,canvas,reference,controls,onError){
 const demo=!!reference,theme=getComputedStyle(document.body);
 const src=demo?ruler():null;
 const surfaces=demo?[reference,host]:host?[host]:[];
 if(!window.ResizeObserver){onError();return ()=>{}}
 const gl=canvas.getContext('webgl2',contextOptions);
 if(!gl){onError();return ()=>{}}
 const nativeTabs=!demo&&location.hostname==='appassets.androidplatform.net';
 const limit=nativeTabs?gl.getParameter(gl.MAX_RENDERBUFFER_SIZE):0;
 let tabs=[],tabX=[],tabW=[],tabH=[],tabY=[];
 let pipelineState,frame=0,prev=0,offset=0,width,height,goal,x,iconX,v=0,bump=0,disposed=false;
 const media=matchMedia('(prefers-reduced-motion: reduce)');
 const reduced=()=>media.matches||document.documentElement.dataset.motion==='reduced';
 const schedule=()=>{if(!frame&&!disposed&&!document.hidden&&pipelineState&&width)frame=requestAnimationFrame(draw)};
 function layout(){
  if(!host)return;
  width=host.clientWidth;height=host.clientHeight;
  if(!width||!height)return;
  const scale=nativeTabs?Math.min(devicePixelRatio,limit/Math.max(width,height)):
    Math.min(devicePixelRatio,1.5,Math.sqrt(145000/(width*height)));
  const w=Math.floor(width*scale),h=Math.floor(height*scale);
  if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h}
  if(demo)reference.style.setProperty('--scene-height',height+'px');
  if(!demo){
   // A nested menu occupies one slot. Its summary has a different offset parent.
   tabs=Array.from(host.querySelectorAll(':scope > button, :scope > details > summary'));
   if(tabs.length<2){width=0;return}
   const origin=canvas.getBoundingClientRect(),bounds=tabs.map(b=>b.getBoundingClientRect());
   tabX=bounds.map(r=>r.left-origin.left+r.width/2);tabY=bounds.map(r=>r.top-origin.top+r.height/2);
   // Inset the bare two- and four-way tracks just like the padded tracks.
   const inset=Math.max(1,3-tabs[0].offsetTop);
   tabW=bounds.map(r=>r.width/2-inset);tabH=bounds.map(r=>r.height/2-inset);
  }
  gl.viewport(0,0,canvas.width,canvas.height);select();
 }
 function select(){
  const active='[aria-pressed=true],[aria-selected=true],.active';
  const next=demo?controls.current.side:Math.max(0,tabs.findIndex(tab=>tab.matches(active)||
    (tab.tagName==='SUMMARY'&&tab.parentElement.querySelector(active))));
  if(x===undefined)x=next;
  if(next!==goal&&goal!==undefined){
   bump=1;
   if(!demo){
    const icon=tabs[next]?.querySelector('svg');
    const rect=icon?.getBoundingClientRect();
    iconX=rect?rect.left+rect.width/2-canvas.getBoundingClientRect().left:tabX[next];
   }
  }
  goal=next;schedule();
 }
 function draw(now){
  frame=0;if(disposed||!pipelineState||!width||!height||document.hidden)return;
  const dt=prev?Math.min((now-prev)/1000,.05):0;prev=now;
  const animate=demo&&controls.current.play&&!reduced();
  if(reduced()){x=goal;v=bump=0}
  // Damped spring, angular frequency in rad/s. Integrate in small steps even at 30 Hz.
  const w=optics.spring;
  for(let t=dt;t>0;t-=1/120){const step=Math.min(t,1/120);v+=((goal-x)*w*w-1.38*w*v)*step;x+=v*step}
  bump=Math.max(0,bump-dt*2.2);
  if(animate)offset=(offset+dt*46)%src.width;
  const pulse=Math.min(1,Math.abs(v)*.08+Math.sin(bump*Math.PI));
  const interpolate=values=>{
   const i=Math.max(0,Math.min(values.length-2,Math.floor(x)));
   return values[i]+(values[i+1]-values[i])*(x-i);
  };
  const cx=demo?width*(.33+.20*x):interpolate(tabX),cy=demo?height/2:interpolate(tabY);
  const hw=demo?width*.224:interpolate(tabW)*(1+.042*pulse),hh=demo?Math.min(height*.335,60):interpolate(tabH)*(1-.06*pulse);
  const radius=Math.min(24,width*.063),dx=cx+hw+radius*(1.55-.96*x-1.42*pulse);
  if(demo)for(const node of surfaces){
    node.style.setProperty('--lg-offset',-offset+'px');
    node.style.setProperty('--lg-x',cx+'px');node.style.setProperty('--lg-drop',dx+'px');
  }
  const u=pipelineState.u;
  gl.uniform2f(u.size,width,height);gl.uniform2f(u.center,cx,cy);gl.uniform2f(u.halfSize,hw,hh);
  // A small lens grows at the incoming tab icon and joins the travelling selection.
  const bead=demo?radius:Math.max(0,Math.min(hh*.77,14)*Math.sin(Math.PI*bump));
  gl.uniform3f(u.drop,demo?dx:(iconX??cx),cy,bead);gl.uniform1f(u.pulse,pulse);
  if(demo)gl.uniform1f(u.offset,offset);
  gl.clear(gl.COLOR_BUFFER_BIT);gl.drawArrays(gl.TRIANGLES,0,3);
  if(animate||Math.abs(x-goal)>.0002||Math.abs(v)>.005||bump>0)schedule();else prev=0;
 }
 function init(){
  try{pipelineState=pipeline(gl,src)}catch(e){console.warn(e);onError();return}
  if(demo){
   const url=`url(${src.toDataURL()})`;
   for(const el of surfaces)el.style.setProperty('--lg-texture',url);
  }else paintTheme();
  for(const el of surfaces)el.classList.add('lg-ready');
  layout();
 }
 function paintTheme(){
  if(!pipelineState)return;
  const shade=theme.getPropertyValue('--prim').trim();
  const rgb=/^#[0-9a-f]{6}$/i.test(shade)?shade.slice(1).match(/../g).map(s=>parseInt(s,16)/255):[0,.48,1];
  const night=document.body.dataset.theme==='dark';
  gl.uniform3f(pipelineState.u.tint,...rgb);
  gl.uniform1f(pipelineState.u.ink,night?.32:.295);
  gl.uniform1f(pipelineState.u.gloss,night?.46:.9);
  schedule();
 }
 function lost(e){e.preventDefault();cancelAnimationFrame(frame);frame=0;pipelineState=null;host?.classList.remove('lg-ready');host?.classList.add('lg-lost')}
 function restore(){host?.classList.remove('lg-lost');init()}
 function visibility(){prev=0;cancelAnimationFrame(frame);frame=0;schedule()}
 const palette=new MutationObserver(paintTheme);
 if(!demo)palette.observe(document.body,{attributes:true,attributeFilter:['data-theme','data-skin']});
 const ro=new ResizeObserver(layout);
 const mo=new MutationObserver(select);
 function watch(){
  if(!host)return;
  ro.observe(host);
  if(!demo)mo.observe(host,{subtree:true,attributes:true,attributeFilter:['aria-selected','aria-pressed','class']});
 }
 watch();
 if(!demo)controls.retarget=next=>{
  if(next===host)return;
  cancelAnimationFrame(frame);ro.disconnect();mo.disconnect();
  host?.classList.remove('lg-ready','lg-lost');
  width=height=frame=prev=v=bump=0;x=goal=iconX=undefined;
  tabs=[];surfaces.length=0;
  host=next;
  if(!host)return;
  surfaces.push(host);
  host.classList.add(pipelineState?'lg-ready':'lg-lost');
  watch();layout();
 };
 canvas.addEventListener('webglcontextlost',lost);canvas.addEventListener('webglcontextrestored',restore);
 document.addEventListener('visibilitychange',visibility);media.addEventListener?.('change',visibility);
 controls.update=select;init();
 return ()=>{
  disposed=true;palette.disconnect();ro.disconnect();mo.disconnect();cancelAnimationFrame(frame);controls.update=controls.retarget=null;
  document.removeEventListener('visibilitychange',visibility);media.removeEventListener?.('change',visibility);
  canvas.removeEventListener('webglcontextlost',lost);canvas.removeEventListener('webglcontextrestored',restore);
  pipelineState?.release();gl.getExtension('WEBGL_lose_context')?.loseContext();
  for(const el of surfaces){el.classList.remove('lg-ready','lg-lost');for(const key of ['texture','offset','x','drop'])el.style.removeProperty('--lg-'+key)}
 };
}
