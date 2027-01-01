precision highp float;
in vec2 uv;
out vec4 pixel;
uniform vec2 size;
uniform vec2 center;
uniform vec2 halfSize;
uniform vec3 drop;
uniform float refraction;
uniform float pulse;
uniform bool coating;
#ifdef RULER
uniform sampler2D scene;
uniform float offset;
uniform float tile;
vec2 sampleAt(vec2 p){return vec2((p.x+offset)/tile,clamp(p.y/size.y,.001,.999));}
#else
uniform vec3 tint;
uniform float ink;
uniform float gloss;
#endif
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
  float fresnel=.035+.965*pow(1.-normal.z,3.);
  float shine=pow(max(0.,dot(normal,normalize(vec3(-.55,-.68,.52)))),8.);
  float light=dot(grad,normalize(vec2(-.42,-.92)));
  float aa=max(.52,.66*fwidth(d));
  float edge=1.-smoothstep(.05,1.45+aa,abs(d+.85));
  float reflection=edge*(.045+.46*pow(abs(light),5.))+shine*.21+fresnel*rim*.57;
  float coverage=1.-smoothstep(-aa,aa,d);
#ifdef RULER
  vec3 rgb=vec3(texture(scene,sampleAt(coord+prism)).r,texture(scene,sampleAt(coord)).g,texture(scene,sampleAt(coord-prism)).b);
  pixel=vec4(mix(rgb,vec3(1.),min(.78,reflection)),coverage);
#else
  // A single overhead light, never a repeating image. The DOM supplies the surface color.
  vec3 sky=clamp(1.-(coord.y+vec3(prism.y,0.,-prism.y))/size.y,0.,1.);
  if(coating){
    float glint=shine*.10+fresnel*rim*.19+.035*max(light,0.)*rim;
    pixel=vec4(.94+.06*sky,.015+.035*sky.g+glint);
  }else{
    float highlight=min(.78,(reflection+.045*sky.g)*gloss);
    float opacity=mix(ink,1.,highlight);
    pixel=vec4(mix(tint,.94+.06*sky,highlight/opacity),coverage*opacity);
  }
#endif
}
