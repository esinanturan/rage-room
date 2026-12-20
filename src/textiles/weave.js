// Coordinates in the original tangent plane, even after the edge has curled.
export const weaveShader = `
#ifdef SOFT_WEAVE
varying vec3 drapeOffset;
varying float crease;
// Textiles 10 / 12. Alternate the upper yarn at each crossing. Filter
// before a thread falls below a pixel; larger brushed patches survive.
float clothFinish(vec3 rest,vec3 dx,vec3 dy,float wear,inout vec3 dye,inout float finish){
  vec2 uv=vec2(rest.x+.63*rest.z,rest.y-.87*rest.z);
  float pixel=max(length(dx),length(dy));
  // The nap lies in little clumps. Sample the brushed streaks in the
  // undeformed cloth, so they travel with a fold instead of the camera.
  #ifdef APARTMENT
    vec3 nap=textureLod(finishGrain,uv*vec2(2.7,3.8),max(0.,log2(pixel*2640.))).rgb-vec3(.47,.51,.51);
    float comb=.58*nap.r+.37*nap.g+.17*nap.b;
  #else
    float comb=pulp(uv*vec2(21.,48.))-.5;
  #endif
  vec2 pitch=use_RUG_PILE?vec2(260.,310.):use_THIN_WEAVE?vec2(695.,730.):vec2(465.,510.);
  float resolved=1.-smoothstep(.32,.91,pixel*pitch.y);
  float loft=0.;
  if(resolved>0.){
    vec2 grid=uv*pitch+vec2(.61,-.47)*comb;
    vec2 lane=fract(grid)-.5;
    float over=mod(dot(floor(grid),vec2(1.)),2.);
    vec2 yarn=sqrt(max(vec2(0.),1.-4.*lane*lane));
    float crown=mix(yarn.x,yarn.y,over);
    float twist=cos(13.*mix(lane.x,lane.y,over)+6.*mix(lane.y,lane.x,over));
    loft=resolved*(crown-.79+.13*twist)*(.4+.6*yarn.x*yarn.y);
  }
  if(use_LOOP_PILE){
    // The tips of raised terry loops stand above the ground weave.
    // A filtered height tile replaces the study's tube intersection loop.
    float pile=texture2D(contactRelief,uv*14.).r-.422;
    loft+=pile*1.28;
    finish-=.077*pile;
  }
  #ifdef APARTMENT
    loft+=.39*nap.b*(1.-smoothstep(.0015,.004,pixel));
  #endif
  float freeNap=(1.-crease)*(1.-wear);
  dye*=1.-crease+freeNap*(.158*comb+.44*loft);
  finish=clamp(finish-freeNap*(.162*comb+.15*loft),.44,1.);
  return freeNap*(.87+.54*comb+.64*loft);
}
void weaveScar(vec2 q,float depth,float stage,float pixel,inout vec3 color,inout float relief,inout float wear){
  if(use_RUG_PILE){
    // Worn pile exposes the lighter warp. The actual opening is cut through
    // both skins, so there is no ink-black slit painted over the floor.
    float span=.045+.047*stage;
    vec2 p=-q.yx*span;
    float run=p.y-.0072*sin(48.*p.x)-.0029*sin(170.*p.x+30.*p.y);
    float r=length(vec2(p.x/(.045+.035*stage),run/(.01+.022*stage)));
    float strand=pulp(p*vec2(54.,460.))-.5;
    float broken=pulp(p*vec2(115.,71.))-.5;
    float edge=r+.19*broken+.21*strand;
    float worn=(1.-smoothstep(.72,1.35,edge))*(1.-smoothstep(.2,.38,depth))*(stage<2.?.17:1.);
    float nap=1.-smoothstep(.02,.075,pixel);
    float warp=smoothstep(-.15,.45,broken+.82*strand*nap);
    color=mix(color,vec3(.44,.31,.17)*(.94+.69*strand*nap),worn*(.23+.75*warp));
    color*=1.-worn*.41*(1.-warp);
    relief+=worn*(.56*strand*nap+.41*broken-.19);
    wear=max(wear,worn);
    return;
  }
  float across=q.x+.26*q.y+.029*sin(q.y*17.);
  if(stage<1.5){
    // The compressed nap darkens on the first stroke. There is no black
    // opening or exposed core while the stitches are still intact.
    float press=exp(-4.*dot(q,q))*(1.-smoothstep(.08,.32,depth));
    float wrinkle=sin(36.*across+4.*sin(7.*q.y))*(1.-smoothstep(.05,.16,pixel));
    color*=1.+press*(.083*wrinkle-.14);
    relief+=press*(.19*wrinkle-.28);
    wear=max(wear,.36*press);
    return;
  }
  float fray=pulp(q*vec2(21.,49.))-.5;
  float thread=pulp(q*vec2(8.,124.));
  float len=abs(q.y);
  float width=(.019+.058*(stage-1.))*max(.0,1.-len*len*1.22);
  float edge=abs(across)-width+(.02+.058*width)*fray+.035*(thread-.5);
  float fade=(1.-smoothstep(.71,.9,len))*(1.-smoothstep(.16,.42,depth));
  float aa=max(.006,pixel);
  float open=(1.-smoothstep(-aa,aa,edge))*fade;
  float lip=exp(-19.*abs(edge))*fade;
  float tension=sin(51.*len+across*16.+fray*.7)*exp(-6.*abs(edge))*fade;
  color*=1.+.22*tension-.34*lip;
  color+=(.46*color+vec3(.064))*lip*smoothstep(.42,.91,thread);
  vec3 lining=vec3(.028,.017,.009);
  if(!use_THIN_WEAVE){
    float roll=pulp(q*vec2(16.,23.));
    vec3 batting;
    if(use_DOWN_FILL){
      batting=vec3(.92,.87,.79);
    }else{
      float cell=pulp(q*vec2(81.,94.));
      float pit=(1.-smoothstep(.14,.34,cell))*(1.-smoothstep(.006,.031,pixel));
      batting=vec3(.78,.525,.241)*(1.-.61*pit);
      relief-=.41*open*pit;
    }
    float cavity=1.-smoothstep(.03,.19,-edge);
    float tuft=smoothstep(.13,.78,roll+.51*fray);
    float backing=smoothstep(3.,5.,stage)*(1.-smoothstep(.02,.15,abs(across)+.09*roll));
    lining=mix(lining,batting*(.38+.53*tuft+.26*thread),
      smoothstep(1.,3.,stage)*(1.-.74*cavity)*(1.-backing));
  }
  color=mix(color,lining,open);
  relief+=.29*tension+.59*lip+open*(-.77+.54*fray);
  wear=max(wear,max(lip,open));
}
#endif`;
