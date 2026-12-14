#version 300 es
precision highp float;
in vec2 uv;
out vec4 pixel;
uniform sampler2D scene;
uniform vec2 size;
uniform vec2 center;
uniform vec2 halfSize;
uniform vec3 drop;
uniform vec3 tint;
uniform float offset;
uniform float tile;
uniform float refraction;
uniform float pulse;
uniform float ink;
uniform bool coating;
uniform float gloss;
float smoothMin(float a, float b, float k){
  float h = max(k-abs(a-b),0.)/k;
  return min(a,b)-h*h*k*.25;
}
float surface(vec2 p){
  float r=min(min(halfSize.x,halfSize.y),28.);
  vec2 q=abs(p-center)-halfSize+r;
  float box=length(max(q,0.))+min(max(q.x,q.y),0.)-r;
  if(drop.z<=0.)return box;
  return smoothMin(box,length(p-drop.xy)-drop.z,drop.z*.78);
}
vec2 sampleAt(vec2 p){return vec2((p.x+offset)/tile,clamp(p.y/size.y,.001,.999));}
void main(){
  vec2 p=uv*size;
  float d=surface(p);
  if(!coating && d>2.) discard;
  vec2 grad=vec2(surface(p+vec2(.5,0))-surface(p-vec2(.5,0)),surface(p+vec2(0,.5))-surface(p-vec2(0,.5)));
  float rim=1.-smoothstep(0.,min(halfSize.y*.72,24.),-d);
  vec3 normal=normalize(vec3(grad*rim*1.65,1.));
  vec3 ray=refract(vec3(0.,0.,-1.),normal,1./1.47);
  vec2 lens=p-center;
  if(drop.z>0.){
    float weight=1.-smoothstep(.1,1.1,distance(p,drop.xy)/drop.z);
    lens=mix(lens,p-drop.xy,weight);
  }
  vec2 delta=ray.xy*refraction-lens*(.085+.16*pulse)*(1.-rim);
  vec2 coord=p+delta;
  vec2 prism=grad*rim*rim*2.2;
  vec3 rgb=vec3(texture(scene,sampleAt(coord+prism)).r,texture(scene,sampleAt(coord)).g,texture(scene,sampleAt(coord-prism)).b);
  float fresnel=.035+.965*pow(1.-normal.z,3.);
  float shine=pow(max(0.,dot(normal,normalize(vec3(-.55,-.68,.52)))),8.);
  float light=dot(grad,normalize(vec2(-.42,-.92)));
  if(coating){
    // Reflect the light field only. The host owns the silhouette and clips this to its radius.
    float energy=dot(rgb,vec3(.2126,.7152,.0722));
    float glint=shine*.10+fresnel*rim*.19+.035*max(light,0.)*rim;
    pixel=vec4(mix(vec3(1.),rgb,.12),energy*.07+glint);
  }else{
    float aa=max(.52,.66*fwidth(d));
    float edge=1.-smoothstep(.05,1.45+aa,abs(d+.85));
    float reflection=edge*(.045+.46*pow(abs(light),5.))+shine*.21+fresnel*rim*.57;
    rgb=mix(rgb,tint,ink);
    rgb=mix(rgb,vec3(1.),min(.78,reflection*gloss));
    pixel=vec4(rgb,1.-smoothstep(-aa,aa,d));
  }
}
