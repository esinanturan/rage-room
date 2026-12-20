import { paintLookup } from './spray-pages.js';
import { gridShader, gridLoop } from './strike-grid.js';

// IDs are from the world's own palette. The photo and the meshes share one footprint in source pixels.
export function surfaceShader(colors) {
  const ids = ['wood', 'metal', 'glass', 'fabric', 'plastic', 'paper', 'ceramic', 'screen']
    .map((k) => `const float MAT_${k.toUpperCase()}=${colors.indexOf(k)}.;`)
    .join('\n');
  return `${ids}
  uniform vec4 impact; // object, elapsed simulation time, display stage, electric
  float grit(vec2 p){
    vec3 a=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973));
    a+=dot(a,a.yzx+33.33);return fract((a.x+a.y)*a.z);
  }
  float pulp(vec2 p){
    vec2 f=fract(p);f=f*f*(3.-2.*f);p=floor(p);
    return mix(mix(grit(p),grit(p+vec2(1,0)),f.x),mix(grit(p+vec2(0,1)),grit(p+1.),f.x),f.y);
  }
  float luminanceOf(vec3 c){return dot(c,vec3(.2126,.7152,.0722));}
  vec2 bank(vec2 uv){
    vec2 d=1./resolution;
    return vec2(texture2D(scars,uv-vec2(d.x,0)).a-texture2D(scars,uv+vec2(d.x,0)).a,
                texture2D(scars,uv-vec2(0,d.y)).a-texture2D(scars,uv+vec2(0,d.y)).a);
  }
  float grainAxis(float code){return mod(floor(code/16.),4.);}
  bool gap(vec2 uv,float id,float kind){
    vec4 other=skin(uv);
    return other.r==id&&(kind<0.||kind==other.g)&&stateOf(other.b).r>.5;
  }
  bool facingGap(vec2 uv,vec2 d,float id,float kind){
    return gap(uv+vec2(d.x,0),id,kind)||gap(uv-vec2(d.x,0),id,kind)
        ||gap(uv+vec2(0,d.y),id,kind)||gap(uv-vec2(0,d.y),id,kind);
  }
  vec3 marked(vec3 base,vec2 uv,vec4 px,vec3 eye,out float relief,out float wear){
    relief=0.;wear=0.;
    vec4 ink=texture2D(scars,uv);
    float k=px.g,code=floor(stateOf(px.b).a*255.+.5);
    vec2 q=uv*resolution;
    // Only a newly exposed joint gets a torn lip. The outside silhouette against a wall,
    // adjoining objects and intact seams are never outlined. Works in the photo and on the mesh.
    if((k==MAT_WOOD||k==MAT_FABRIC)&&stateOf(px.r).g>0.&&stateOf(px.b).r<.5){
      bool cloth=k==MAT_FABRIC;
      float tooth=grit(floor(q));
      vec2 reach=(cloth?vec2(13.):vec2(7.))*(.4+.79*tooth)/resolution;
      // Unclipping a grille exposes the case; it doesn't tear the case itself.
      float adjacent=code>=64.?k:-1.;
      if(facingGap(uv,reach,px.r,adjacent)){
        float fibre=pulp(cloth?q*.24:q*vec2(.086,.98));
        bool tip=facingGap(uv,reach*(.22+.62*fibre),px.r,adjacent);
        vec3 torn=cloth?(code>=64.?vec3(.31,.29,.27):vec3(.95,.71,.37)):vec3(.61,.31,.104);
        float amount=(tip?.69:.13)+.22*tooth;
        base=mix(base,tip?torn*(.25+.64*fibre+.29*tooth):base*.16,amount);
        relief=(tip?.64:-.57)+fibre*.52;
        wear=amount;
      }
    }
    if(ink.a<.003)return base;
    float a=ink.a,light=luminanceOf(ink.rgb);
    wear=a;
    vec3 c=mix(base,ink.rgb,a);
    if(k==MAT_METAL||(k==MAT_PLASTIC&&code<128.)){
      // The stamp stores the depression in coverage and the two lips of each scrape in G/B.
      vec2 slope=bank(uv);
      float dent=a*ink.r,cut=a*ink.g,ridge=a*ink.b;
      float edge=dot(slope,normalize(vec2(.44,-.86)+eye.xy*.35));
      float scuff=pulp(q*vec2(.13,1.5));
      float spec=pow(clamp(edge*3.9,0.,1.),2.);
      relief=-dent*3.8-cut*.48+ridge*.35;
      c=base*clamp(1.-dent*.66+edge*3.5,.21,1.65);
      vec3 exposed=k==MAT_METAL?vec3(.63,.68,.73):mix(base,vec3(.73,.69,.61),.76);
      float stress=k==MAT_PLASTIC?clamp(.32*dent+1.4*ridge,0.,1.):ridge;
      c=mix(c,exposed*(.56+.55*scuff),stress)+spec*exposed*.54;
      float cavity=smoothstep(.2,.82,cut);
      c=mix(c,vec3(.008,.011,.016)*(.6+scuff),cavity);
      relief+=ridge*.53-cavity*1.39;
    }else if(k==MAT_GLASS||code>=128.){
      vec2 slope=bank(uv);
      vec2 bent=uv+(slope*3.4+eye.xy*1.8)/resolution;
      vec3 other=texture2D(photograph,vec2(bent.x,1.-bent.y)).rgb;
      float glint=pow(max(0.,dot(normalize(vec3(slope*1.7,1.)),normalize(vec3(.47,-.35,.81)+eye*.31))),14.);
      relief=a*(light-.38)*.94;
      c=mix(base,mix(other*.76,ink.rgb,.71)+vec3(.71,.9,1.)*glint*.72,a);
    }else if(k==MAT_SCREEN){
      // Broken row/column drivers pulse locally, then settle. Black LCD pools do not emit light.
      float live=step(.012,light)*step(.055,max(ink.r,max(ink.g,ink.b)));
      float elapsed=impact.y;
      float phase=abs(impact.x-px.r)<.5&&impact.z>0.&&impact.z<3.?max(0.,1.-elapsed*.85):0.;
      float row=grit(vec2(floor(q.y/4.),floor(elapsed*21.)));
      float band=exp(-abs(fract(q.y*.0039-elapsed*1.62)-.5)*44.);
      float rgb=max(ink.r,max(ink.g,ink.b))-min(ink.r,min(ink.g,ink.b));
      float boost=(1.38+phase*(1.4*band+.72*step(.82,row)))*smoothstep(.014,.27,rgb);
      c+=ink.rgb*live*boost*a*(1.+.48*impact.w*phase);
      c*=1.-phase*step(.94,row)*.58;
      relief=live*a*(light-.22)*.32;
    }else if(k==MAT_CERAMIC){
      float chip=grit(floor(q*1.6));
      c=mix(base,mix(vec3(.052,.031,.021),vec3(.94,.8,.59),smoothstep(.26,.77,light))*(.65+chip*.46),a);
      relief=(light-.71)*a*1.35;
    }else if(k==MAT_WOOD){
      float axis=grainAxis(code);
      vec2 g=axis==1.?q.yx:q;
      float fibres=pulp(g*vec2(.071,1.34)+.5*pulp(g*.052));
      float crack=1.-smoothstep(.016,.15,light);
      float ridge=smoothstep(.18,.61,light);
      float rim=dot(bank(uv),vec2(.52,-.43)+eye.xy*.29);
      // The dark valley, exposed sapwood and raised lip have different heights and finishes.
      vec3 flecks=ink.rgb*(.57+.74*fibres+.22*ridge);
      c=mix(base,flecks*(1.-crack*.59),a);
      c+=a*max(0.,rim)*vec3(.68,.46,.23)*(.52+ridge);
      relief=a*(-.49-1.66*crack+.83*ridge+.51*(fibres-.5));
    }else if(k==MAT_FABRIC){
      float tuft=pulp(q*.13),lint=grit(floor(q*1.67));
      float fill=smoothstep(.045,.4,light);
      float pore=1.-smoothstep(.084,.24,pulp(q*.89)+.11*lint);
      float fray=smoothstep(.52,.93,light);
      vec2 lip=bank(uv);
      float angle=clamp(dot(eye.xy,lip),-.7,.7);
      float fuzz=fill*(.23+tuft*.42+lint*.35);
      vec3 batting=ink.rgb*(.61+fuzz*.6-pore*.6);
      // Fibres sit above the pinched seam. The occluded backing stays dark at grazing angles.
      batting+=vec3(.33,.26,.14)*fray*(.28+max(0.,angle)+lint*.28);
      c=mix(base,batting*clamp(1.+angle,.5,1.6),a);
      relief=a*(-2.05+1.76*fill+.44*fray+.53*fuzz-.34*pore);
    }else{
      float grain=grit(floor(q*1.8));
      c=mix(base,ink.rgb*(.82+.38*grain),a);
      relief=a*(light+.26*grain-1.);
    }
    return max(c,vec3(0.));
  }`;
}

// Position in the unbroken model, never world or screen space. Grain follows the part's long axis.
export const fractureShader = `
varying vec3 restPoint;
uniform sampler2D localHits;
uniform bool sideDamage;
#ifdef APARTMENT
uniform highp sampler2DArray sprayPaint;
${paintLookup}
float paintCover=0.;
float paintShell=1.;
float bareMetal=0.;
float paintHeight=0.,paintWet=0.;

// Deposit detail lives in metres in the original face, independent of atlas
// slots or the order panels were first touched. Texture alpha is dose; RGB carries the accumulated pigments.
vec3 sprayCoat(vec3 base,float kind,vec2 p,vec3 dye,float alpha,float pixel){
  bool cloth=kind==MAT_FABRIC;
  float resolved=1.-smoothstep(.0014,.0047,pixel);
  float tooth=resolved*(pulp(p*vec2(107.,134.))-.5);
  float dust=0.,bead=0.;
  if(pixel<.0028){
    float fine=1.-smoothstep(.00056,.00194,pixel);
    dust=fine*(pulp(p*(cloth?vec2(219.,524.):vec2(391.))+.57*tooth)-.5);
    // Jitter each centre inside a rotated cell. Filter the round cap and
    // blend back to the continuous film before it becomes subpixel.
    vec2 q=mat2(.8,.6,-.6,.8)*p*157.;
    vec2 key=floor(q);
    vec2 centre=.24+.52*vec2(grit(key),grit(key+17.3));
    float seed=grit(key-8.7);
    float size=.067+.159*seed;
    float aa=clamp(pixel*91.,.012,.24);
    bead=(1.-smoothstep(size-aa,size+aa,length(fract(q)-centre)))*
      smoothstep(.82-.69*alpha,.99-.69*alpha,seed)*smoothstep(0.,.034,alpha)*
      (1.-smoothstep(.001,.0028,pixel));
  }
  float dose=clamp(alpha+alpha*(1.-alpha)*(1.08*tooth+1.79*dust),0.,1.);
  float wet=smoothstep(.37,.97,dose);
  float film=dose*(1.74-.74*dose);
  float pigment=mix(film,1.,bead*(cloth?.38:.86));
  dye*=1.08-.16*smoothstep(.04,.73,dose);
  if(cloth){
    // A wick rather than a raised clearcoat. Preserve the dyed yarn's
    // original light/dark pattern even under a saturated pass.
    dye*=.36+.76*sqrt(max(0.,luminanceOf(base)))+.17*dust;
  }else{
    float rim=4.*film*(1.-film);
    dye*=1.+.081*tooth+.072*dust-.17*wet;
    paintWet=max(paintWet,max(wet,.78*bead));
    paintHeight+=film*(.00027+.00046*wet+.00022*tooth+.00013*dust)
                +.00018*rim+.00029*bead*(1.-film);
  }
  paintCover+=pigment*(1.-paintCover);
  return mix(base,dye,pigment);
}

// Evaluate the whole quad before masking. Convert the film thickness to a
// bounded view-space slope so the meniscus catches real window reflections.
void sprayFinish(float kind,vec3 view,inout float finish,inout vec3 n){
  if(!sideDamage)return;
  vec2 slope=vec2(dFdx(paintHeight),dFdy(paintHeight));
  vec3 sx=-dFdx(view),sy=-dFdy(view);
  if(paintCover<=0.||kind==MAT_FABRIC)return;
  vec3 rx=cross(sy,n),ry=cross(n,sx);
  float det=dot(sx,rx);
  vec3 bend=(slope.x*rx+slope.y*ry)*(sign(det)/max(abs(det),1.e-10));
  n=normalize(n-paintCover*bend*inversesqrt(1.+15.*dot(bend,bend)));
  finish=mix(finish,mix(.41,.155,paintWet),paintCover);
}
#if defined(TILED_FINISH) || defined(METAL_DETAIL)
  // Linear, tileable masks: two firing crack scales, angular aggregate,
  // evaporated droplets. The cell searches are baked, not per fragment.
  uniform sampler2D patinaMap;
#endif
#if defined(SCULPTED_FINISH) || defined(METAL_DETAIL) || defined(CITRUS)
  uniform vec3 finishCentre;
#endif
#ifdef CITRUS
  uniform vec4 citrusShape; // inverse radii; w is the painted top of an existing half
  // Axial wedges and pith occupy a single solid. The two sides of a cut
  // agree even after the pieces turn, including a cut through a painted half.
  vec3 orangeSection(vec3 q,float pixel,out float bump,out float wet){
    float r=length(q.xz),aa=clamp(pixel*citrusShape.x,.001,.17);
    float detail=1.-smoothstep(.012,.061,aa);
    float phase=grit(floor(finishCentre.xz*300.));
    float rays=9.+floor(phase*3.);
    float a=atan(q.z,q.x+.000001)+phase*6.2831853+.074*q.y;
    // The same periodic distortion on either side of atan's seam.
    float arc=a*rays*.15915494+.048*sin(8.*r+phase*13.+3.*a)+.12*sin(4.*a);
    float slice=floor(arc),s=fract(arc)-.5;
    float fromWall=(.5-abs(s))*r*6.2831853/rays;
    float pulpSeed=grit(vec2(mod(slice,rays),phase));
    // The sac axes fan out from the core. Use the distance along each
    // segment, not the angle alone: cells keep their width near the pith.
    float sector=s*6.2831853/rays;
    vec2 along=r*vec2(cos(sector),sin(sector));
    vec2 offset=pulpSeed*vec2(.38,.71);
    float lod=max(0.,log2(aa*330.));
    vec2 uv=along*vec2(.198,.436)+q.y*vec2(.119,.291)+offset;
    vec4 cell=textureLod(finishGrain,uv,lod);
    // The white sponge crosses the wedges. An independent, isotropic
    // mapping keeps it continuous around the peel and over fresh cuts.
    vec2 tissue=textureLod(finishGrain,(q.xz+q.y*vec2(.51,-.67))*.53+phase,lod+.26).ba;
    float sac=cell.a-.52,fleck=tissue.x-.51,fibre=tissue.y-.52;
    float rim=length(q)+.009*sin(9.*a+phase*6.)+.005*sin(18.*a+q.y)+.019*fibre;
    float axis=r+.017*sin(a*6.+phase*23.)+.018*fibre;
    float core=1.-smoothstep(.056-.4*aa,.098+.37*aa,axis);
    float membrane=1.-smoothstep(.002,.011+.62*aa,fromWall+.009*fibre);
    float pith=max(core,smoothstep(.852-aa*.42,.885+aa*.4,rim+.021*fleck));
    float rind=smoothstep(.942-aa*.42,.965+aa*.37,rim);
    float white=max(pith,membrane*(.62+.27*pulpSeed));
    float edge=smoothstep(.0,.052,fromWall);
    float body=smoothstep(-.24,.19,sac);
    vec3 juice=mix(vec3(.76,.064,.001),vec3(1.,.329,.013),.23+.29*pulpSeed+.17*edge+.24*body);
    juice*=1.+detail*(.91*sac+.23*fleck);
    juice+=vec3(.34,.21,.065)*smoothstep(.124,.36,sac)*detail;
    vec3 sponge=vec3(.92,.685,.353)*(1.+.57*fleck+.42*fibre);
    vec3 skin=vec3(1.,.186,.005)*(1.+.25*fleck-.16*fibre);
    wet=(1.-white)*(1.-rind)*clamp(.86+.69*sac,0.,1.);
    bump=detail*(.00021*body*wet+.00031*sac*wet+.00013*fleck-.00017*membrane)-.00025*core;
    return mix(mix(juice,sponge,white),skin,rind);
  }
#endif
// Complement the relief in the texture alpha. Coordinates and heights are metres
// in the original room: neither a moving part nor a fracture starts a new pattern.
void apartmentFinish(float kind,float code,float piece,float outside,float wear,vec3 dx,vec3 dy,vec3 view,
                     #ifdef WAX_LEAF
                       vec2 leafUV,
                     #endif
                     inout vec3 albedo,inout float finish,float metallic,inout vec3 n,float baseFinish){
  #if defined(CITRUS) || defined(OPEN_CRUMB) || defined(SOFT_WEAVE)
    return;
  #elif !defined(WAX_LEAF)
    if(kind==MAT_FABRIC)return;
  #endif
  float pixel=max(length(dx),length(dy));
  float detail=1.-smoothstep(.0014,.0046,pixel);
  float fine=1.-smoothstep(.00045,.00155,pixel);
  vec3 face=abs(cross(dx,dy));
  face/=max(length(face),1.e-12);
  float height=0.,tone=1.,polish=0.;
  #if defined(WAX_LEAF)
    vec2 uv=leafUV;
    float width=abs(uv.x-.5)*2.;
    float mid=1.-smoothstep(.005,.042,width);
    // GLSL Studies, Leaves 06: stagger the two fans, then reconnect the
    // laterals in arches just inside the margin. UVs here follow the loft.
    float flank=sign(uv.x-.5);
    float fork=uv.y*16.-width*(.87+.61*width)+.12*sin(uv.y*29.+flank)-.18*flank;
    float d=abs(fract(fork)-.5),aa=fwidth(fork);
    float arch=.80+.084*sin(3.14159*d)+.032*sin(27.*uv.y+flank);
    float bridge=1.-smoothstep(.004,.024+fwidth(width),abs(width-arch));
    float lateral=(1.-smoothstep(.009,.069+.18*aa,d))*(1.-smoothstep(.54,.94,width));
    float forklet=abs(fract(fork+.18*sin(31.*uv.y)+.47*width)-.5);
    float twig=(1.-smoothstep(.01,.065,forklet))*smoothstep(.12,.47,width)*(1.-smoothstep(.63,.89,width));
    float branch=max(lateral,.47*bridge+.36*twig)*(1.-smoothstep(.2,.83,aa));
    float mottling=pulp(uv*vec2(6.,13.)+restPoint.z*19.);
    float edge=smoothstep(.925,.998,width+.043*mottling);
    float dry=smoothstep(.76,.98,uv.y)*smoothstep(.54,.91,mottling);
    float rib=mid+.49*branch;
    float cell=pulp(uv*vec2(29.,52.));
    height=.00075*mid+.00024*branch+.00034*mottling+.00013*cell;
    tone=.86+.31*cell;
    albedo*=mix(vec3(1.),vec3(1.36,1.53,1.07)*(.75+.48*mottling),1.-wear);
    albedo=mix(albedo,vec3(.31,.39,.092),(.4*rib+.22*edge)*(1.-wear));
    albedo=mix(albedo,vec3(.24,.092,.026),dry*(1.-wear));
    finish=mix(finish,.19+.16*mottling+.14*rib+.21*dry+.17*(1.-uv.y),outside*(1.-wear));
  #elif defined(TILED_FINISH)
    if(use_PLANTER){
      // Throwing lines and a dipped, iron-speckled slip. Map in rest metres
      // so the glaze ends at the same height on either side of a fracture.
      vec2 uv=vec2(restPoint.x+.73*restPoint.z,restPoint.y);
      float pool=pulp(uv*vec2(37.,9.));
      float gritSize=pulp(uv*267.);
      float fleck=smoothstep(.76,.91,gritSize)*detail;
      float ring=sin(uv.y*1330.+pool*2.)*detail;
      // GLSL Studies, Ceramics 05 and 10: a porous foot wicks moisture
      // from the saucer. The glaze gathers in thicker runs below the band.
      float trail=pulp(uv*vec2(83.,7.)+pool);
      float wet=1.-smoothstep(.052,.077,uv.y+.022*(pool-.5)+.004*ring);
      float run=smoothstep(.52,.97,.56*pool+.44*trail);
      float lip=uv.y+.008*pool+.002*gritSize;
      float glaze=smoothstep(.196,.2,lip+.034*run)*(1.-smoothstep(.284,.288,lip));
      float border=smoothstep(.207,.209,lip)*(1.-smoothstep(.214,.216,lip));
      vec3 slip=mix(vec3(.072,.225,.209),vec3(.25,.46,.37),pool);
      float depth=.35+.9*run+.41*trail;
      vec3 transmission=exp(-vec3(2.7,1.3,1.9)*depth);
      slip=mix(slip,vec3(.36,.147,.056),transmission);
      slip=mix(slip,vec3(.51,.377,.196),border);
      albedo=mix(albedo,slip,glaze*outside*(1.-wear));
      height=.00048*pool+.00019*ring-.00025*fleck+.0012*glaze*depth;
      tone+=.18+.16*(pool-.5)+.058*ring-.69*fleck-.39*wet;
      float fired=mix(.73-.17*wet,.155+.085*pool,glaze)+.05*fleck;
      finish=mix(finish,fired,outside*(1.-wear));
    }else if(use_CELADON){
      vec2 uv=vec2(restPoint.x-restPoint.z,restPoint.y);
      float pool=pulp(uv*vec2(26.,14.))-.5;
      float fissure=texture2D(patinaMap,uv*2.36).r;
      float line=fissure*smoothstep(-.47,.21,pool)*detail;
      // Fine crazing under a continuous coat, not a structural fracture.
      float slip=pulp(uv*vec2(107.,229.)+pool)-.5;
      float salt=smoothstep(.79,.97,pulp(uv*393.))*fine;
      height=.00094*pool+.00018*slip-.000095*line-.00016*salt;
      albedo*=mix(vec3(1.),vec3(.78,.95,.93),(.5+pool)*outside*(1.-wear));
      tone+=.095*pool+.05*slip-.44*line-.33*salt;
      polish=.036+.058*pool-.024*slip-.065*line;
    }else{
      vec2 uv=restPoint.xz;
      float chip=texture2D(patinaMap,uv*1.73).g-.5;
      float fleck=texture2D(patinaMap,uv.yx*4.21).g-.5;
      float crystal=smoothstep(.11,.35,abs(chip));
      float matrix=1.-crystal;
      float grit=pulp(uv*285.)-.5;
      // Cleaved chips lie flush with the cement; only the binder pits.
      float pit=matrix*detail*smoothstep(.28,.47,grit);
      height=.00018*chip+.00008*fleck-.00021*pit;
      tone+=.47*chip+.23*fleck-.27*pit;
      polish=.055+.13*crystal-.084*pit+.047*fleck;
    }
  #elif defined(SCULPTED_FINISH)
    if(use_CAST_IRON||use_TURNED_RING){
      vec2 st=restPoint.xz-finishCentre.xz;
      float r=length(st);
      float cut=face.y>.8?r:restPoint.y;
      float tool=pulp(vec2(cut*542.,1.7))-.5;
      float feed=detail*(pulp(vec2(cut*1040.,dot(st,vec2(17.,9.))))-.5);
      float dust=pulp(st*397.)-.5;
      if(use_CAST_IRON){
        float stipple=pulp(st*88.)-.5;
        float pit=smoothstep(.26,.46,dust+.25*stipple)*detail;
        float grooves=cos(3290.*r)*detail*face.y*smoothstep(.009,.016,r);
        height=.00042*stipple+.00019*dust-.00024*pit+.000102*grooves;
        // Seasoned iron still scatters light from the high points of the casting.
        albedo+=vec3(.014,.013,.012)*outside*(1.-wear);
        tone=1.34+.38*stipple+.27*dust+.17*grooves-.41*pit;
        polish=.046+.054*tool+.037*grooves-.105*pit;
      }else{
        height=.00011*tool+.000051*feed+.000044*dust;
        tone+=.14*tool+.09*feed+.04*dust;
        polish=.082+.075*tool+.078*feed;
      }
    }else if(use_POTTING_SOIL){
      vec2 uv=restPoint.xz;
      float clod=pulp(uv*115.),grain=pulp(uv*327.);
      float perlite=smoothstep(.71,.88,grain)*smoothstep(.45,.63,clod);
      height=.004*clod+.002*grain+.001*perlite;
      tone=.32+1.4*clod*grain+.58*clod;
      albedo=mix(albedo,vec3(.48,.37,.24),perlite*(1.-wear));
    }else{
      vec2 uv=vec2(restPoint.x+.78*restPoint.z,restPoint.y);
      float groove=pulp(uv*vec2(360.,39.));
      float node=smoothstep(.83,.99,sin(uv.y*93.+uv.x*24.));
      height=.00059*groove+.00073*node;
      tone=.58+.78*groove+.32*node;
    }
  #else
  if(kind==MAT_PLASTIC||kind==MAT_PAPER||kind==MAT_GLASS||kind==MAT_SCREEN){
    // Matte moulding, the calendered fibres of a printed page and a faint
    // wipe across glazing all respond differently to a moving light.
    vec2 uv=face.y>.72?restPoint.xz:vec2(restPoint.x-restPoint.z,restPoint.y);
    vec3 stock=textureLod(finishGrain,uv*4.3,max(0.,log2(pixel*3300.))).rgb-vec3(.47,.51,.51);
    float dotGrain=detail*stock.b,drag=stock.r+.59*stock.g;
    if(kind==MAT_PLASTIC){
      float mould=smoothstep(.21,.67,baseFinish);
      height=.000128*dotGrain*(.42+mould)+.000036*stock.r;
      tone+=.125*dotGrain+.054*drag;
      polish=.039+.167*dotGrain+.076*stock.r-.026*mould;
    }else if(kind==MAT_PAPER){
      height=.00016*dotGrain+.000052*stock.g;
      tone+=.24*dotGrain+.09*drag;
      polish=.027+.19*stock.g-.18*dotGrain;
    }else{
      float wipe=smoothstep(.048,.31,stock.r+.32*stock.b);
      height=.000027*dotGrain;
      polish=.018-.084*wipe*detail;
    }
  }else if(kind==MAT_CERAMIC&&baseFinish>.8){
    // The apartment packs masonry as ceramic. Project continuously across the
    // wall panels, including the two rows either side of their invisible joint.
    vec2 uv=face.y>.7?restPoint.xz:vec2(restPoint.x-restPoint.z,restPoint.y);
    vec2 t=mat2(.96,.28,-.28,.96)*uv;
    float wash=pulp(t*vec2(3.8,8.6))-.5;
    float drag=pulp(t*vec2(13.,52.)+.86*wash)-.5;
    vec2 mineral=textureLod(finishGrain,t*2.73,max(0.,log2(pixel*2100.))).ba;
    float sand=detail*(mineral.x-.51);
    float pit=fine*(1.-smoothstep(.22,.41,mineral.y+.31*sand));
    // Isolated scuffs in the paint above the 10 cm skirting, not a dark border.
    float rub=(1.-smoothstep(.10,.27+.13*wash,restPoint.y))*smoothstep(.16,.46,drag+.34*wash);
    height=.0012*wash+.00057*drag+.00034*sand-.00018*pit;
    tone+=.073*wash+.051*drag+.09*sand-.18*pit-.095*rub;
    polish=.062*drag-.084*sand-.09*pit+.13*rub;
    #ifdef LIME_COAT
      // Shallow, overlapping trowel sweeps underneath the rolled finish.
      // The same mineral stains continue across the two courses of plaster.
      vec2 sweep=mat2(.83,.557,-.557,.83)*uv;
      float slurry=pulp(sweep*vec2(2.1,3.7)+.13*wash)-.5;
      float lip=pulp(sweep*vec2(3.7,28.)+slurry*1.6)-.5;
      float chalk=smoothstep(.12,.39,slurry+.32*wash);
      float tooth=detail*(mineral.y-.52+.43*sand);
      height+=.0019*slurry+.00068*lip+.00068*tooth-.00019*pit;
      tone+=.124*slurry+.076*lip+.183*tooth-.041*chalk;
      albedo*=mix(vec3(1.),vec3(1.045,1.009,.962),chalk*outside*(1.-wear));
      polish+=.083*lip-.058*chalk;
    #endif
  }else if(kind==MAT_CERAMIC){
    // A thin glaze rolls over the decoration; painted lines aren't deep grooves.
    // Let rough earthenware and terrazzo retain more of their packed relief.
    float porous=smoothstep(.3,.69,baseFinish);
    vec2 uv=vec2(restPoint.x-.5*(restPoint.y+restPoint.z),.866*(restPoint.y-restPoint.z));
    float flow=pulp(uv*31.)-.5;
    vec2 slip=textureLod(finishGrain,uv*3.86,max(0.,log2(pixel*2965.))).ba;
    float tooth=detail*(slip.x-.51);
    float dimple=fine*(1.-smoothstep(.19,.34,slip.y));
    height=.00039*flow+(.00012+.00021*porous)*tooth-.00008*dimple;
    tone+=(.023+.062*porous)*flow-.085*dimple;
    polish=.72*(finish-baseFinish)*(1.-porous)+.058*flow+.044*tooth-.085*dimple;
  }else{
    float axis=grainAxis(code);
    vec3 v=axis==1.?restPoint.yxz:axis==2.?restPoint.zyx:restPoint;
    float end=axis==1.?face.y:axis==2.?face.z:face.x;
    // Follow a board around its long edges. At the ends, pick up the same
    // growth centre as the exposed cross-section instead of stretching a line.
    vec2 uv=vec2(v.x,v.y+v.z);
    if(end>.91)uv=kind==MAT_WOOD?vec2(v.y,length(v.yz-vec2(.19,.09))):v.yz;
    if(kind==MAT_WOOD){
      #ifdef USE_MAP
        float open=1.-.74*smoothstep(.49,.81,luminanceOf(albedo));
      #else
        float open=.26; // painted mouldings
      #endif
      // The long channel is cut through springwood pores; oil pools there.
      // Two filtered channels replace separate per-pixel noise octaves.
      float oil=pulp(uv*vec2(4.,21.))-.5;
      uv.y+=.004*oil;
      vec2 grainUV=uv*vec2(1.38,2.67)+fract(piece*vec2(.2749,.1493));
      vec2 oak=textureLod(finishGrain,grainUV,max(0.,log2(pixel*1760.))).rg;
      float band=oak.r-.47,fibre=(oak.g-.51)*detail;
      float pore=(1.-smoothstep(.16,.385,oak.g+.48*band))*detail;
      float buff=face.y*smoothstep(-.14,.32,oil+.91*band+.42*fibre);
      height=open*(.00041*oil+.00056*band+.00032*fibre-.00016*pore);
      tone+=open*(.093*oil+.37*band+.16*fibre-.14*pore);
      polish=open*(.091*oil+.24*band+.143*fibre-.097*pore+.092*buff-.065*end);
      polish+=.067*face.y*(1.-smoothstep(.45,.65,baseFinish));
    }else{
      // Only exposed metal shows the long draw of a brush. The refrigerator,
      // enamel pans and painted rails have short, almost isotropic orange peel.
      float steel=smoothstep(.24,.78,metallic);
      float wipe=pulp(uv*vec2(12.,26.))-.5;
      vec3 drawn=textureLod(finishGrain,uv*vec2(2.8,4.7),max(0.,log2(pixel*2960.))).rgb-vec3(.47,.51,.51);
      float brush=detail*mix(drawn.b,drawn.g,steel);
      float score=fine*(drawn.g+.49*drawn.r);
      // Powder coating pools into rounded islands. Break up the reflected
      // sash at two frequencies, without engraving the enamel like steel.
      float orange=steel<1.&&detail>0.?pulp(mat2(46.,31.,-31.,46.)*uv+.36*wipe)-.5:0.;
      float flow=orange*(1.-steel)*detail;
      height=.00012*wipe+.000093*brush+.000047*score+.00032*flow;
      tone+=steel*(.043*brush+.057*score)+.055*flow;
      polish=.094*wipe+(.074+.13*steel)*brush+.16*score+.105*flow;
      #ifdef METAL_DETAIL
      if(use_WATER_SCALE){
        // Fold the projection up the sink walls; do not let a dried ring
        // slide when the tap is knocked off or the basin is dented.
        vec2 wetUV=restPoint.xz+restPoint.y*vec2(.73,-.91);
        float scale=texture2D(patinaMap,wetUV*3.64).b;
        float deposit=clamp(scale*(.86+.52*wipe),0.,1.)*outside*(1.-wear);
        albedo=mix(albedo,vec3(.74,.715,.62),deposit*.56);
        height+=.00018*deposit;
        polish-=.39*deposit;
      }else{
        vec3 p=restPoint-finishCentre;
        float grip=1.-smoothstep(.025,.093,abs(p.y));
        float contact=smoothstep(.23,.79,grip*(.65+.35*face.z)+.57*wipe+.32*brush);
        polish+=.067*contact-.058*(1.-contact);
        tone+=.12*contact-.044;
      }
      #endif
    }
  }
  #endif
  // Resolve the height gradient on the view-space tangent plane before masking
  // damage. Differentiating the mask itself would put a raised rim on every hit.
  vec3 sx=-dFdx(view),sy=-dFdy(view);
  vec3 rx=cross(sy,n),ry=cross(n,sx);
  float det=dot(sx,rx);
  vec3 delta=(dFdx(height)*rx+dFdy(height)*ry)*(sign(det)/max(abs(det),1.e-10));
  float intact=outside*(1.-wear)*(1.-paintCover);
  n=normalize(n-intact*delta*inversesqrt(1.+22.*dot(delta,delta)));
  albedo*=mix(1.,tone,intact);
  finish=mix(finish,clamp(finish-polish,.1,1.),intact);
}
#endif
vec3 coreFace(vec3 p,float kind,float axis,bool assembly,out float relief){
  // Keep colour and height defined across every branch when
  // the D3D compiler inlines this function into the strike loop.
  vec3 colour=vec3(0.);
  relief=0.;
  vec3 v=axis==1.?p.yxz:axis==2.?p.zyx:p;
  vec2 q=vec2(v.x+.36*v.z,v.y+.67*v.z);
  float grain=grit(floor(q*690.));
  if(kind==MAT_WOOD){
    // Low-frequency colour survives minification. The actual fibre direction and pore
    // size are resolved once the footprint and orientation of this face are known.
    float stripe=pulp(vec2(v.x*9.,length(v.yz-vec2(.19,.09))*97.));
    relief=.29*stripe;
    colour=mix(vec3(.33,.139,.046),vec3(.84,.522,.244),stripe);
  }else if(kind==MAT_FABRIC){
    if(assembly){
      vec2 threads=abs(fract(q*385.)-.5);
      float yarn=smoothstep(.24,.49,max(threads.x,threads.y));
      relief=.18*yarn+.06*grain;
      colour=vec3(.009,.011,.014)+vec3(.057,.052,.048)*yarn*(.53+grain);
    }else if(axis==3.){
      float tuft=pulp(q*43.+pulp(q*17.));
      float strand=pulp(q*vec2(81.,592.)+tuft*5.);
      relief=.51*tuft+.17*strand+.16*grain;
      colour=mix(vec3(.31,.29,.275),vec3(.98,.95,.9),smoothstep(.14,.84,tuft))*(.67+.37*strand+.21*grain);
    }else{
      float cell=pulp(q*182.);
      float pore=1.-smoothstep(.12,.29,cell+grain*.09);
      float cloud=pulp(q*35.);
      relief=.42*cell+grain*.23-.52*pore;
      colour=mix(vec3(.61,.354,.112),vec3(.98,.87,.65),cloud)*(.62+grain*.38+.2*cell-.52*pore);
    }
  }else if(kind==MAT_PAPER){
    float page=fract(q.y*475.+pulp(q*11.)*.6);
    relief=.2*page;colour=vec3(.83,.765,.61)*(.6+.4*page);
  }else if(kind==MAT_CERAMIC){
    relief=.23*grain;colour=vec3(.72,.545,.375)*(.63+.42*grain);
  }else if(kind==MAT_METAL){
    float shear=pulp(q*vec2(48.,365.));relief=shear*.21+grain*.11;
    colour=vec3(.46,.493,.526)*(.37+shear*.7+grain*.42);
  }else if(kind==MAT_GLASS){
    relief=.04*grain;colour=vec3(.31,.49,.47)*(.8+.24*grain);
  }else{
    float laminate=pulp(q*vec2(12.,98.));relief=.13*laminate;
    colour=mix(vec3(.009,.012,.017),vec3(.052,.059,.071),laminate);
  }
  return colour;
}
// A side or newly exposed face has no photo pixel. Follow just this part's marks in strike order.
vec4 strikeTexel(int address){
  int width=textureSize(localHits,0).x;
  return texelFetch(localHits,ivec2(address%width,address/width),0);
}
${gridShader}
// Cylindrical latewood bands meet longitudinal splits on the same model-space contour.
void splinterFace(vec3 v,float end,float detail,float fine,inout vec3 albedo,inout float height){
  vec2 yz=v.yz-vec2(.19,.09)+.005*vec2(sin(v.x*15.),cos(v.x*11.));
  float radius=length(yz)+.003*pulp(v.yz*32.);
  // Ring-porous oak (GLSL Studies, Materials 07). Open vessels cluster
  // at each spring boundary; the denser grain builds slowly afterwards.
  float year=radius*171.+.31*sin(radius*94.)+.06*sin(radius*413.);
  float phase=fract(year);
  float spring=1.-smoothstep(.05,.28,phase);
  float late=smoothstep(.18,.94,phase)*(1.-smoothstep(.945,1.,phase));
  float lane=radius*399.+.31*sin(v.x*29.);
  float strand=pulp(vec2(v.x*19.,lane));
  float split=smoothstep(.69,.87,strand)*(1.-end);
  float lip=smoothstep(.52,.72,strand)*(1.-split)*(1.-end);
  float pore=smoothstep(.55,.84,pulp(yz*824.))*end*fine*(.19+.81*spring);
  float ray=smoothstep(.86,.98,pulp(yz/max(radius,.006)*93.))*end*fine;
  float thread=(pulp(vec2(v.x*52.,lane*3.3))-.5)*fine*(1.-end);
  vec3 pale=vec3(.39,.305,.17)*(lip+.72*thread+.38*ray);
  albedo=max(vec3(.004),albedo*(1.-detail*(.29*late+.86*split+.58*pore))+detail*pale);
  height+=detail*(.35*lip+.44*thread-.83*split-.13*late-.35*pore);
}

// A later strike on the cross-section takes precedence over its original laminate.
float sideCoverage=0.;
uniform vec4 bafflePlane,baffleBounds;
// The front cloth, routed recess and cabinet break separately. Resolve the concealed
// driver only on the mating face, never on the back, the cloth or new fracture planes.
bool speakerSection(vec3 n,float pixel,float fine,inout vec3 albedo,inout float height,
                    inout float finish,inout float metallic){
  vec2 axis=bafflePlane.xy;
  float depth=bafflePlane.z-dot(restPoint.xz,axis);
  vec2 p=vec2(dot(restPoint.xz,vec2(axis.y,-axis.x)),restPoint.y)-baffleBounds.xy;
  vec2 extent=baffleBounds.zw;
  vec2 edge=extent-abs(p);
  float clearance=min(edge.x,edge.y);
  bool parallel=abs(dot(axis,n.xz))>.999;
  float grain=(grit(floor(p*1260.))-.5)*fine;
  vec3 colour;
  float lift=0.,rough=.78,metal=0.;
  if(parallel&&abs(depth)<.0005&&clearance>-.001){
    // Matte baffle, inset woofer with a rolled surround, then a small dome if it fits.
    if(extent.x>extent.y){p=p.yx;extent=extent.yx;}
    float side=extent.x,tall=extent.y;
    bool pair=tall>1.31*side;
    float radius=side*.86;
    float cy=pair?-tall+radius+.18*side:0.;
    bool tweeter=pair&&p.y>cy+radius+.04*side;
    if(tweeter){
      float freeSpace=tall-(cy+radius);
      cy=tall-.5*freeSpace;
      radius=min(.49*side,.392*freeSpace);
    }
    vec2 q=(p-vec2(0.,cy))/radius;
    float r=length(q),aa=clamp(pixel/radius,.002,.11);
    vec2 direction=q/max(r,.0001);
    float key=dot(direction,vec2(-.47,.88));
    float light=.63+.37*key;
    float flange=1.-smoothstep(1.-aa,1.+aa,r);
    float cone=1.-smoothstep(.77-aa,.77+aa,r);
    float roll=clamp((r-.77)/.116,0.,1.);
    float rubber=sin(roll*3.141593);
    float dust=tweeter?.54:.29;
    float dome=1.-smoothstep(dust-aa,dust+aa,r);
    float bevel=1.-smoothstep(.001,.014+aa,abs(r-.981));
    float seam=1.-smoothstep(.002,.019+aa,abs(r-.897));
    float ridges=cos(r*172.)*(1.-smoothstep(.009,.033,aa));
    float centre=sqrt(max(0.,1.-r*r/(dust*dust)));
    float paper=.027-.013*key+.013*r+.002*ridges+.008*grain;
    float cap=.009+.017*centre+.047*light*(1.-centre)+.005*grain;
    float surround=.008+.018*rubber+.039*rubber*max(0.,key*cos(roll*3.141593));
    float driver=mix(.022+.009*grain+.11*light*bevel-.016*seam,surround,step(.01,rubber));
    driver=mix(driver,mix(paper,cap,dome),cone);
    vec2 bolt=abs(q)-vec2(.657);
    float screw=1.-smoothstep(.024-aa,.024+aa,length(bolt));
    float slot=1.-smoothstep(.001,.007+aa,min(abs(bolt.x),abs(bolt.y)));
    driver=mix(driver,.19*(1.-.9*slot)+.037*grain,screw);
    float board=(.021+.009*grain)*(.44+.56*smoothstep(.0,.016,clearance));
    colour=mix(vec3(board)*vec3(1.07,1.,.92),vec3(driver)*vec3(.95,.99,1.04),flange);
    lift=flange*(.09*bevel-.1*seam+.31*rubber-.77*cone*(1.-r)+.44*centre);
    rough=mix(.77,.41,.64*rubber+.75*dome+.53*bevel);
    metal=.58*max(screw,bevel);
  }else if((abs(edge.x)<.001&&abs(dot(n.xz,vec2(axis.y,-axis.x)))>.999)||
           (abs(edge.y)<.001&&abs(n.y)>.999)||(parallel&&edge.x<0.&&edge.y>0.)){
    // Cloth can wrap around a corner. Both returns of its routed recess are finished,
    // even where they extend behind the baffle. An actual splinter plane stays raw.
    vec2 uv=vec2(dot(restPoint.xz,axis),abs(n.y)>.999?p.x:p.y);
    float veneer=pulp(uv*vec2(310.,15.)+.3*sin(uv.y*31.));
    float shade=.52+.48*smoothstep(0.,.016,abs(depth));
    colour=vec3(.114,.051,.025)*shade*(.74+.4*veneer+.14*grain);
    rough=.56;
  }else if(parallel&&depth>.012&&clearance>.003){
    // Once the front itself is gone, expose the dark lined cavity rather than a second cone.
    float felt=.009+.011*pulp(p*173.)+.008*grain;
    float brace=1.-smoothstep(.004,.005+pixel,abs(p.y));
    colour=mix(vec3(felt),vec3(.085,.042,.021)*(.86+.23*grain),brace);
    lift=.085*grain+.38*brace;
  }else return false;
  albedo=mix(colour,albedo,sideCoverage);
  height=mix(lift,height,sideCoverage);
  finish=mix(rough,finish,sideCoverage);
  metallic=mix(metal,metallic,sideCoverage);
  return true;
}
// Model-space section through an oriented housing. The cut normal suppresses the face of
// the bounding box made by the cut itself: a cross-section is not a solid block of plastic.
void shellSection(int id,float k,vec3 n,float pixel,float fine,inout vec3 albedo,
                  inout float height,inout float finish,inout float metallic){
  int shellAddress=2*(textureSize(localHits,0).x+id);
  vec4 plane=strikeTexel(shellAddress);
  if(dot(plane.xy,plane.xy)<.5)return;
  vec2 across=vec2(plane.y,-plane.x);
  float x=dot(restPoint.xz,across),y=restPoint.y;
  float depth=plane.z-dot(restPoint.xz,plane.xy);
  float thickness=plane.z-plane.w;
  float chip=fine>0.?(pulp(vec2(x+y,depth)*295.)-.5)*fine:0.;
  float aa=max(.00032,pixel*.62);
  if(k==MAT_SCREEN){
    // Cover glass, black polarizer, thin conductor comb on an amber flex, dark rear panel.
    float z=depth+.0018*chip;
    float glassEnd=clamp(thickness*.18,.0014,.0048);
    float pane=1.-smoothstep(glassEnd-aa,glassEnd+aa,z);
    float layer=1.-smoothstep(.00048,.00091+aa,abs(z-glassEnd-.0019));
    float run=(x+y*.87)*356.;
    float foil=.54+.46*fine*cos(run*6.283185);
    float ribbon=layer*smoothstep(.19,.26,fract(run*.046))*(1.-smoothstep(.009,.028,pixel));
    vec3 lcd=vec3(.008,.011,.019)+vec3(.46,.194,.049)*ribbon*foil;
    vec3 cover=vec3(.19,.365,.39)*(.92+.6*chip);
    albedo=mix(mix(lcd,cover,pane)+vec3(.068,.081,.088)*layer,albedo,sideCoverage);
    height=mix(.26*pane+.12*layer+.21*chip,height,sideCoverage);
    finish=.5-.34*pane-.18*layer;
    metallic=.37*ribbon;
    return;
  }
  vec4 bounds=strikeTexel(shellAddress+1);
  vec3 wall=vec3(min(x-bounds.x,bounds.y-x),min(y-bounds.z,bounds.w-y),min(depth,thickness-depth));
  vec3 face=abs(vec3(dot(n.xz,across),n.y,dot(n.xz,plane.xy)));
  wall+=step(vec3(.85),face);
  float d=min(wall.x,min(wall.y,wall.z))+.0029*chip;
  bool sheet=k==MAT_METAL;
  float width=sheet?.0018:.0033;
  float rim=1.-smoothstep(width-aa,width+aa,d);
  float stress=1.-smoothstep(width,width+.004+aa,d);
  float rib=1.-smoothstep(.016,.057+aa*18.,abs(fract((x+depth)*18.)-.5));
  vec3 well=vec3(.007,.009,.013)+vec3(.042,.044,.048)*rib;
  vec3 lip=sheet?vec3(.43,.48,.52):vec3(.36,.33,.29);
  albedo=mix(mix(well,lip*(.77+.61*chip),rim)+vec3(.043)*stress,albedo,sideCoverage);
  height=mix(-.46+.83*rim+.31*chip*stress+.15*rib,height,sideCoverage);
  finish=sheet?mix(.72,.28,rim):mix(.75,.52,stress);
  metallic=sheet?.68*rim:.015;
}
#ifdef LIME_COAT
// Urban 05: F2-F1 outlines thin islands of topcoat at the lip. Only
// evaluate the small neighbourhood where the blow lifted the binder.
vec2 paintPlate(vec2 uv){
  vec2 cell=floor(uv),f=fract(uv);
  float first=8.,second=8.,id=0.;
  for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){
    vec2 off=vec2(i,j),key=cell+off;
    vec2 seed=vec2(grit(key),grit(key+37.));
    vec2 d=off+.13+.74*seed-f;
    float q=dot(d,d);
    second=min(second,max(first,q));
    if(q<first){first=q;id=seed.x;}
  }
  return vec2(sqrt(second)-sqrt(first),id);
}
#endif
#ifdef CLEAR_GLASS
// Ceramics 07: two neighbouring angular faults bound a sector. Arrest
// lines stop on those faults rather than forming complete concentric rings.
float webAngle(float i,float seed){
  return i+.71*(grit(vec2(mod(i,17.),seed))-.5);
}
float glassWeb(vec2 q,float aa,float seed,out float ridge){
  float r=max(length(q),.00001);
  vec2 warp=vec2(pulp(q*14.),pulp(q*19.+7.))-.5;
  q+=warp*min(.014,.11*r);
  float angle=atan(q.y,q.x)*2.705634;
  float i=floor(angle);
  if(webAngle(i,seed)>angle)i--;
  else if(webAngle(i+1.,seed)<angle)i++;
  float lo=webAngle(i,seed),hi=webAngle(i+1.,seed);
  float f=(angle-lo)/(hi-lo);
  vec2 key=vec2(mod(i,17.),seed);
  float salt=grit(key+9.);
  float reach=.52+.48*grit(vec2(mod(i+step(.5,f),17.),seed+3.));
  float fork=smoothstep(.12+.18*salt,.57,r)*(.23+.36*salt);
  float d=min(f,1.-f);
  if(salt>.38)d=min(d,abs(f-fork));
  d*=r*(hi-lo)*.369599;
  float freq=3.8+3.2*salt;
  float band=log(r+.034)*freq+salt;
  float h=grit(key+floor(band));
  float bow=(f-.5)*(h-.5)*.43+.23*f*(1.-f);
  float arc=abs(fract(band)-.5+bow)*(r+.034)/freq;
  if(h>.23&&r<.37+.27*salt)d=min(d,arc*1.26);
  float width=mix(.0022,.00051,min(1.,r));
  float edge=1.-smoothstep(.0,width+aa*.81,d);
  float frost=1.-smoothstep(.016,.061+aa,r+.032*warp.x);
  ridge=mix(.39*warp.y-.42,-.89,frost);
  return max(frost,edge*(1.-smoothstep(.67*reach,reach,r)));
}
#endif
vec3 sideScars(vec3 c,int slot,float code,inout float relief,inout float wear,inout float surface){
  vec3 dx=dFdx(restPoint),dy=dFdy(restPoint);
  float pixel=max(length(dx),length(dy));
  #ifdef APARTMENT
    vec3 faceDir=cross(dx,dy);
    faceDir*=inversesqrt(max(dot(faceDir,faceDir),1.e-24));
  #endif
  vec4 header=strikeTexel(slot);
  if(header.z==0.)return c;
${gridLoop}
    vec3 delta=restPoint-mark.xyz;
    if(dot(delta,delta)>mark.w*mark.w)continue;
    vec4 plane=strikeTexel(record+1);
    vec3 n=plane.xyz;
    vec3 t=normalize(cross(n,abs(n.y)>.91?vec3(1,0,0):vec3(0,1,0)));
    vec2 q=vec2(dot(delta,t),dot(delta,cross(n,t)))/mark.w;
    float k=plane.w,stage=links.z,axis=links.w;
    #ifdef APARTMENT
    if(axis==4.||axis==7.||axis==8.){
      if(k<0.)continue;
      bool wall=axis==4.;
      float depth=abs(dot(delta,n));
      if(wall?depth>.0018:depth>.024)continue;
      // The original skin survives a split. An exposed interior does not
      // inherit its paint, but can itself be sprayed after the break.
      if(!wall&&((axis==8.)!=(paintShell<.5)||dot(gl_FrontFacing?faceDir:-faceDir,n)<.18))continue;
      vec2 uv=wall?(abs(n.x)>.5?delta.zy:delta.xy)/mark.w+.5:q+.5;
      if(any(lessThan(uv,vec2(0)))||any(greaterThanEqual(uv,vec2(1))))continue;
      vec4 paint=readPaint(int(k),uv,wall);
      float alpha=paint.a;
      if(!wall)alpha*=1.-smoothstep(.012,.024,depth);
      if(alpha>0.){
        vec2 point=wall?(abs(n.x)>.5?restPoint.zy:restPoint.xy):
          vec2(dot(restPoint,t),dot(restPoint,cross(n,t)));
        vec3 pigment=sRGBTransferEOTF(vec4(paint.rgb/paint.a,1.)).rgb;
        c=sprayCoat(c,surface,point,pigment,alpha,pixel);
      }
      continue;
    }
    #endif
    #ifdef SIMPLE_DAMAGE
    // Keep the same strike list, paint, hit positions and blade direction.
    // Avoid inlining all the material-specific finishes in a varying loop
    // on drivers that reject the full damage program.
    bool tool=axis==5.||axis==6.||axis>=10.;
    if(abs(dot(delta,n))>(tool?.006:mark.w*.35))continue;
    float distanceToHit=length(q);
    if(axis==6.||axis==10.||axis==11.){
      vec2 dir=vec2(cos(k),sin(k));
      float across=dot(q,vec2(-dir.y,dir.x));
      if(axis==10.)across=abs(across)-.135;
      float width=axis==6.?.009:axis==11.?.006:.004;
      distanceToHit=length(vec2(dot(q,dir),across*mark.w/width));
    }
    float amount=1.-smoothstep(.36,1.+min(.25,pixel/mark.w),distanceToHit);
    c=mix(c,tool?vec3(.019,.010,.006):c*.32,amount);
    relief-=amount;wear=max(wear,amount);paintCover*=1.-amount;
    sideCoverage+=amount*(1.-sideCoverage);
    #else
    #ifdef APARTMENT
    #ifdef CITRUS
      // The fine score stays on the skin. Do not project a plastic kerf
      // over the newly exposed flesh on either side of the blade.
      float depth=abs(dot(delta,n));
      if(axis>=5.&&paintShell>.5&&depth<.003){
        float fibre=pulp(q*47.)-.5;
        float span=axis==5.||axis==12.?length(q):abs(dot(q,vec2(-sin(k),cos(k))));
        float width=axis==5.?.0028:axis==12.?.009:.00125;
        float line=1.-smoothstep(.25*width,width+pixel,span*mark.w+.0008*fibre);
        line*=1.-smoothstep(.0007,.003,depth);
        c=mix(c,vec3(.49,.116,.009)*(.93+.56*fibre),line);
        relief-=.23*line;paintCover*=1.-line;wear=max(wear,line);
      }
      continue;
    #endif
    if(axis==5.||axis==6.||axis>=10.){
      float depth=abs(dot(delta,n));
      if(depth>.006)continue;
      vec2 dir=vec2(cos(k),sin(k));
      vec2 cut=vec2(dot(q,dir),dot(q,vec2(-dir.y,dir.x)));
      float grain=pulp(q*43.);
      float aa=clamp(pixel/mark.w,.003,.32);
      if(axis==12.){
        float d=length(q*vec2(1.,1.18))+.12*(grain-.5);
        float crush=1.-smoothstep(.31-aa,.84+aa,d);
        float ridge=1.-smoothstep(.02,.15+aa,abs(d-.73));
        c*=1.-.27*crush+.12*ridge;relief+=.16*ridge-.78*crush;wear=max(wear,crush);continue;
      }
      float width=axis==6.?.009:axis==11.?.006:.004;
      float across=axis==10.?abs(cut.y)-.135:cut.y;
      float r=axis==5.?length(q):length(vec2(cut.x,across*mark.w/width));
      if(axis!=5.)aa=clamp(pixel/width,.015,.43);
      float d=r+.23*(grain-.5);
      float lip=1.-smoothstep(.74-aa,1.+aa,d);
      float hole=1.-smoothstep(.48-aa,.61+aa,d);
      vec3 edge=surface==MAT_WOOD?vec3(.87,.56,.25):surface==MAT_METAL?vec3(.56,.61,.65):vec3(.65,.61,.53);
      c=mix(c,edge*(.5+.57*grain),lip);
      c=mix(c,vec3(.019,.010,.006),hole*.97);
      paintCover*=1.-hole;relief+=lip*.3-hole*1.8;wear=max(wear,lip);continue;
    }
    #endif
    #ifdef SOFT_WEAVE
      if(k==MAT_FABRIC){
        weaveScar(q,abs(dot(delta,n))/mark.w,stage,pixel/mark.w,c,relief,wear);
        continue;
      }
    #endif
    if(k==MAT_WOOD){
      vec3 along=axis==1.?vec3(0,1,0):axis==2.?vec3(0,0,1):vec3(1,0,0);
      vec2 beam=vec2(dot(t,along),dot(cross(n,t),along));
      if(dot(beam,beam)>.03){
        beam=normalize(beam);
        q=vec2(dot(q,beam),dot(q,vec2(-beam.y,beam.x)));
      }
    }
    #ifdef APARTMENT
    if(k==MAT_CERAMIC&&axis==3.){
      // Use the uncut wall's tangent axes; the recessed brick mustn't slide
      // under its own bevel, and a new panel mustn't restart the bond.
      float depth=-dot(delta,n);
      if(depth<-.0004||depth>.068)continue;
      float r=length(q),aa=max(pixel/mark.w,.001);
      float gritScale=1.-smoothstep(.001,.004,pixel);
      vec2 uv=abs(n.x)>.5?restPoint.zy:abs(n.y)>.5?restPoint.xz:restPoint.xy;
      float chip=pulp(uv*83.)-.5;
      float aggregate=(pulp(uv*314.)-.5)*gritScale;
      float exposed=smoothstep(.0003,.0027,depth+chip*.0012);
      vec3 lime=vec3(.81,.75,.64)*(.91+.36*chip+.45*aggregate);
      vec3 face=mix(lime,vec3(.46,.37,.26)*(.92+.53*chip+.66*aggregate),
                    smoothstep(.008,.013,depth+.003*chip));
      float rim=smoothstep(.002,.004,depth)*(1.-smoothstep(.004,.007,depth));
      face*=1.-.31*rim;
      #ifndef LIME_COAT
      if(depth>.020){
        vec2 bond=(uv+vec2(.04,0.))/vec2(.24,.08);
        bond.x+=.5*floor(bond.y);
        vec2 edge=(.5-abs(fract(bond)-.5))*vec2(.24,.08);
        float joint=min(edge.x,edge.y)+.003*chip+.002*aggregate;
        float mortar=1.-smoothstep(.003,.007+pixel*.45,joint);
        float firing=grit(floor(bond));
        float drag=pulp(uv*vec2(20.,77.)+.55*chip)-.5;
        vec3 clay=mix(vec3(.24,.055,.024),vec3(.54,.167,.071),firing);
        clay*=.90+.47*drag+.41*chip+.55*aggregate;
        vec3 bed=vec3(.47,.405,.311)*(.83+.38*chip+.73*aggregate);
        vec3 block=mix(clay,bed,mortar)*(.73+.27*smoothstep(.004,.013,joint));
        // A broken face leaves a much darker, granular socket behind its arris.
        block=mix(block,vec3(.14,.056,.028)*(.85+.72*chip+.77*aggregate),smoothstep(.036,.051,depth));
        face=mix(face,block,smoothstep(.020,.025,depth+.002*chip+.001*aggregate));
      }
      #endif
      float angle=atan(q.y,q.x+1.e-7)*1.2732395;
      float lane=floor(angle+.5);
      float seed=grit(vec2(lane,mark.x+mark.z+mark.y));
      // Interpolate offsets along the radius only. A 2D noise field in the
      // angular distance can fold back on itself and leave detached loops.
      float path=r*mark.w*43.;
      float a=floor(path);
      float jog=mix(grit(vec2(a,lane)),grit(vec2(a+1.,lane)),fract(path))-.5;
      float fault=angle-lane+.46*(seed-.5)+.006*jog/max(.04,r*mark.w);
      float gap=abs(fault);
      float branch=r-(.41+.19*seed);
      if(branch>0.)gap=min(gap,abs(fault+branch*(seed>.5?.75:-.91)));
      float fissure=(1.-smoothstep(.00022/mark.w,.00072/mark.w+aa*.72,.78*r*gap))*
        (1.-smoothstep(.42+.24*seed,.66+.33*seed,r))*smoothstep(.26,.37,r);
      float dust=1.-smoothstep(.28,.66,r+.12*chip);
      c=mix(c,vec3(.77,.735,.67),dust*.2);
      #ifdef LIME_COAT
        float lift=0.;
        // The flaking edge follows the displaced skin, not a circular decal
        // that would fill the shoulders of a narrow blade or forked tool.
        if(depth>.00004&&depth<.008){
          vec2 plate=paintPlate(uv*58.+vec2(.23*chip,.16*aggregate));
          float lip=(.00135-depth)*7.+.007*chip+.0025*aggregate+.007*(plate.y-.5);
          float raised=(1.-smoothstep(-.003,.015,lip))*(1.-smoothstep(.004,.008,depth));
          float seam=1.-smoothstep(.014,.052+pixel*56.,plate.x);
          float flake=1.-smoothstep(-.0015,.0015+pixel,lip+.002*seam);
          exposed=max(exposed,flake);
          lift=raised*(1.-exposed)*(.17+.5*plate.y);
          face*=.87+.21*plate.y+.33*aggregate;
          c*=1.+.33*lift;
          fissure=max(fissure,seam*raised*(1.-.83*exposed));
        }
        paintCover*=1.-exposed;
      #endif
      c=mix(c,face,exposed);
      fissure*=1.-smoothstep(.005,.017,depth);
      c*=1.-.79*fissure;
      wear=max(wear,max(exposed,fissure));
      relief=min(relief,-fissure*.57-exposed*(.13*chip+.11*aggregate+.13));
      #ifdef LIME_COAT
        relief+=lift;
        wear=max(wear,lift);
      #endif
      continue;
    }
    #endif
    bool brittle=k==MAT_GLASS||k==MAT_CERAMIC||k==MAT_SCREEN||code>=128.;
    float rough=pulp(q*vec2(24.,6.));
    float distanceToPlane=abs(dot(delta,n))/mark.w;
    float d=length(vec2((q.x+q.y*.32)*3.2,q.y))+.22*rough;
    float a=0.;
    if(k==MAT_GLASS){
      #ifdef CLEAR_GLASS
        float ridge=0.;
        float seed=fract(dot(mark.xyz,vec3(37.,93.,51.)))*113.;
        a=glassWeb(q,max(.0001,pixel/mark.w),seed,ridge);
        a*=1.-smoothstep(.03,.12,distanceToPlane);
        c=mix(c,vec3(.12,.24,.26),a);
        relief=mix(relief,ridge,a);
        wear=max(wear,a);
        continue;
      #else
      // Hairlines taper out from a crushed centre. A branch starts on its
      // parent and diverges only beyond the local strain ring.
      float r=length(q),aa=max(.003,pixel/mark.w);
      float angle=atan(q.y,q.x+1.e-7)*1.7507044;
      float sector=floor(angle+.5);
      float seed=grit(vec2(sector,float(slot)));
      float line=angle-sector+(seed-.5)*.49+.21*(rough-.5);
      float fork=r-.17-.21*seed;
      float gap=abs(line);
      if(fork>0.)gap=min(gap,abs(line+(seed>.5?1.:-1.)*fork*.86));
      float width=mix(.0017,.00048,r)/mark.w;
      float ray=1.-smoothstep(width*.22,width*.68+aa,.57*r*gap);
      float ring=abs(r-.19-.082*seed+.043*(rough-.5));
      float arc=(1.-smoothstep(.001,.002+aa,ring))*smoothstep(.25,.62,seed);
      float shell=abs(r-.39-.11*seed-.036*sin(angle*4.)+.034*(rough-.5));
      arc=max(arc,(1.-smoothstep(.0006,.001+aa,shell))*smoothstep(.49,.78,seed));
      float core=1.-smoothstep(.013,.058+aa,r+.038*(rough-.5));
      a=max(core,max(ray,arc)*(1.-smoothstep(.50+.26*seed,.81+.19*seed,r)));
      a*=1.-smoothstep(.08,.36,distanceToPlane);
      if(a<=0.)continue;
      float catchLight=smoothstep(.27,.77,seed+.44*(rough-.5));
      c=mix(c,mix(vec3(.10,.16,.17),vec3(.87,.96,1.),max(core,catchLight)),a);
      relief=mix(relief,-.22-.62*core+.43*(rough-.5),a);
      wear=max(wear,a);surface=k;
      continue;
      #endif
    }
    if(k==MAT_CERAMIC){
      // Unequal hairlines run from a crushed glaze chip. Avoid stamping a
      // repeated radial star across the terrazzo or a curved cup.
      float r=length(q),aa=max(.001,pixel/mark.w);
      float arc=atan(q.y,q.x+1.e-7)*.95492966;
      float sector=floor(arc+.5),seed=grit(vec2(sector,float(slot)));
      float bend=.1*(pulp(vec2(10.*r,sector))-.5);
      float path=arc-sector+.64*(seed-.5)+bend;
      float fork=r-.26-.22*seed;
      float gap=abs(path);
      if(fork>0.)gap=min(gap,abs(path+(seed>.5?.7:-.7)*fork));
      float hair=(1.-smoothstep(.0004/mark.w,.0011/mark.w+aa,gap*r))*
        (1.-smoothstep(.19+.34*seed,.38+.54*seed,r));
      float chip=1.-smoothstep(.048,.072+aa,r+.053*(rough-.5));
      a=max(hair,chip)*(1.-smoothstep(.04,.16,distanceToPlane));
      c=mix(c,mix(vec3(.042,.027,.019),vec3(.4,.28,.175),chip),a*.88);
      relief-=a*.47;wear=max(wear,a);surface=k;
      continue;
    }
    if(brittle)d=length(q)+.74*abs(sin(atan(q.y,q.x)*7.+rough*.54));
    bool dented=k==MAT_METAL||(k==MAT_PLASTIC&&!brittle);
    if(dented)d=length(vec2(q.x,q.y*1.79+q.x*.63))+.25*(rough-.5);
    #ifdef APARTMENT
    if(k==MAT_METAL){
      // A glancing blow cuts several short parallel tracks through the
      // lacquer. The raised burr and polished trough reflect separately.
      vec2 p=vec2(q.x,q.y+.35*q.x+.13*q.x*q.x);
      float row=floor(p.y*26.),seed=grit(vec2(row,float(slot)));
      float along=abs(p.x+.31*(seed-.5));
      float run=(1.-smoothstep(.14,.34+.37*seed,along))*(1.-smoothstep(.014,.22,abs(p.y)));
      float chatter=pulp(vec2(14.*p.x,row));
      float groove=abs(fract(p.y*26.)-.5+.39*(seed-.5)+.28*(chatter-.5));
      float aa=clamp(26.*pixel/mark.w,.025,1.);
      float line=run*smoothstep(.21,.62,chatter+.22*seed)*(1.-smoothstep(.0,.13+aa,groove))*.19/(.19+aa);
      float peel=smoothstep(.54,.7,rough+.39*run)*(1.-smoothstep(.19,.54,d));
      float steel=max(line,peel);
      steel*=1.-smoothstep(.04,.15,distanceToPlane);
      bareMetal=max(bareMetal,steel);
      paintCover*=1.-steel;
      c=mix(c,vec3(.49,.52,.55),steel);
      relief-=.43*steel;
      wear=max(wear,steel);
    }
    #endif
    if(k==MAT_WOOD){
      float fibre=pulp(q*vec2(8.,88.));
      float side=q.y+.044*(pulp(q*vec2(9.,1.))-.5)*smoothstep(.0,.45,abs(q.x));
      float split=side+.016*(fibre-.5)+.018*sin(q.x*11.);
      float fork=abs(q.x)-.23;
      float opening=min(abs(split),abs(split-.19*max(fork,0.)*sign(q.x)));
      float line=(1.-smoothstep(.001,.003+pixel/mark.w,opening))*(1.-smoothstep(.5,.99,abs(q.x)));
      float ridge=abs(side)-(.03+.021*stage)*(.71+.61*fibre);
      float bark=1.-smoothstep(.0,.012+pixel/mark.w,abs(ridge));
      float rim=bark*(1.-smoothstep(.28,.91,abs(q.x)));
      float reach=1.-smoothstep(.03,.16,distanceToPlane);
      c=mix(c,vec3(.018,.007,.002),line*reach);
      c+=vec3(.36,.19,.064)*rim*reach;
      relief+=reach*(.34*rim-.75*line);
      d=length(vec2(q.x*1.42,side/(.057+.032*stage)));
      d+=.69*(fibre-.45)*smoothstep(.16,.76,d);
    }
    if(k==MAT_FABRIC){
      float width=.032+.136*min(stage,3.);
      d=length(vec2((q.x+.4*q.y+.034*sin(q.y*13.))/width,q.y))+.39*(rough-.5);
    }
    a=(1.-smoothstep(.68,1.,d))*(1.-smoothstep(.045,.2,distanceToPlane));
    if(a<=0.)continue;
    float h=0.;vec3 inside=coreFace(restPoint,k,k==MAT_FABRIC?grainAxis(code):axis,code>=64.,h);
    if(code>=128.)inside=vec3(.72,.78,.81);
    float deep=smoothstep(.43,.73,d);
    if(k==MAT_FABRIC){
      float tuft=pulp(q*25.);
      inside*=.61+.43*tuft+.32*rough;
      if(stage<1.5)deep=max(deep,.7*(1.-smoothstep(.06,.29,d)));
      if(stage>=3.)deep=max(deep,1.-smoothstep(.21,.51,d+.19*tuft));
    }
    vec3 face=mix(inside,vec3(.021,.014,.011),deep);
    if(k==MAT_WOOD||k==MAT_FABRIC)face+=smoothstep(.68,.86,d)*rough*vec3(.91,.65,.37);
    if(dented){
      float lip=smoothstep(.37,.55,d)*(1.-smoothstep(.56,.79,d));
      float craze=pulp(q*vec2(26.,76.));
      deep=1.-smoothstep(.29,.5,d);
      vec3 snap=k==MAT_PLASTIC?vec3(.56,.52,.45):vec3(.55,.59,.62);
      face=mix(c*.78,snap*(.49+.47*craze),lip+.24*craze);
      face=mix(face,k==MAT_METAL?c*.29:vec3(.008,.011,.016),deep);
      h=.71*lip+.15*craze;
      #ifdef APARTMENT
        if(k==MAT_METAL){
          face=mix(c*(1.-.23*deep),vec3(.56,.59,.61)*(.63+.44*craze),bareMetal);
          h=.38*lip-.32*deep-.21*bareMetal+.09*craze;
          deep=0.;
        }
      #endif
    }
    sideCoverage+=a*(1.-sideCoverage);
    c=mix(c,face,a);
    relief=mix(relief,h-.38-deep*1.16,a);wear=max(a,wear);surface=k;
    #endif
  }
  return c;
}`;

// Height is evaluated for the whole fragment quad, including undamaged pixels, before derivatives.
export const surfaceNormal = `
  vec3 cutDx=dFdx(restPoint),cutDy=dFdy(restPoint);
  float pixelSize=max(length(cutDx),length(cutDy));
  float fine=1.-smoothstep(.00048,.0021,pixelSize);
  float detail=1.-smoothstep(.0018,.0056,pixelSize);
  float axis=grainAxis(code);
  vec3 v=axis==1.?restPoint.yxz:axis==2.?restPoint.zyx:restPoint;
  // Heights in metres, fixed in the part's bind space. Fade the weave before it
  // becomes subpixel; walking past a stationary textile must not make it sparkle.
  float micro=0.;
  if(exterior>.5){
    vec2 weave=vec2(v.x+.22*v.z,v.y+.56*v.z);
    if(surface==MAT_WOOD){
      float wave=.65*sin(v.x*23.)+.9*sin(v.z*36.+v.x*7.);
      float streak=mix(.5,pulp(weave*vec2(17.,294.)+wave),detail);
      float pore=fine*(pulp(weave*vec2(68.,820.))-.5);
      micro=.00035*(streak-.5)+.00016*pore+.0011*photoRelief;
      diffuseColor.rgb*=.92+.16*streak+.095*pore;
      roughnessFactor=.39+.24*streak+.13*pore-.19*photoRelief;
    }else if(surface==MAT_FABRIC){
      // Use one grain frame across upholstery panels and their detached pieces.
      vec2 clothUV=vec2(restPoint.x+.61*restPoint.z,restPoint.y-.68*restPoint.z);
      float nap=detail*(pulp(clothUV*145.)-.5);
      float slub=detail*(pulp(clothUV*vec2(312.,203.))-.5);
      vec2 yarn=sin(clothUV*vec2(1612.,1476.)+slub*2.4);
      float fibre=fine*(yarn.x*yarn.y+.48*(grit(floor(clothUV*817.))-.5));
      micro=.00019*fibre+.00032*nap+.00023*slub+.0021*photoRelief;
      diffuseColor.rgb*=clamp(1.+.15*fibre+.23*nap+.26*slub,.64,1.38);
      roughnessFactor=clamp(.86+.06*fibre+.12*nap+.07*slub,.69,.99);
    }else if(surface==MAT_METAL){
      float brush=detail*(pulp(weave*vec2(9.,440.))-.5);
      micro=.00010*brush;
      roughnessFactor=.345+.24*brush;metalnessFactor=.48;
    }else if(surface==MAT_GLASS||code>=128.)roughnessFactor=.205;
    else if(surface==MAT_SCREEN)roughnessFactor=.32;
    else if(surface==MAT_CERAMIC)roughnessFactor=.25;
    else if(surface==MAT_PLASTIC)roughnessFactor=.435;
  }
  vec3 du=dFdx(-vViewPosition),dv=dFdy(-vViewPosition);
  vec3 sDir=cross(dv,normal),tDir=cross(normal,du);
  float det=dot(du,sDir);
  vec3 gradient=dFdx(micro)*sDir+dFdy(micro)*tDir;
  if(exterior>.5&&abs(det)>1.e-12)
    normal=normalize(normal-gradient*((1.-wear)/det));
  float brokenFinish=.87;
  if(wear>.001){
    if(surface==MAT_WOOD)brokenFinish=.72+.19*smoothstep(-.4,.35,cutHeight);
    if(surface==MAT_FABRIC)brokenFinish=.97;
    if(surface==MAT_METAL){brokenFinish=.29;metalnessFactor=mix(metalnessFactor,.47,wear);}
    if(surface==MAT_PLASTIC)brokenFinish=mix(.41,.79,smoothstep(-.64,.12,cutHeight));
    if(surface==MAT_GLASS||surface==MAT_SCREEN||code>=128.)brokenFinish=.19;
    if(surface==MAT_CERAMIC)brokenFinish=exterior>.5?.27:.86;
    if(exterior<.5){
      vec3 face=cross(cutDx,cutDy);
      face/=max(length(face),1.e-12);
      bool baffle=bafflePlane.w>.5&&surface!=MAT_FABRIC&&sideCoverage<.999&&
        speakerSection(face,pixelSize,fine,diffuseColor.rgb,cutHeight,brokenFinish,metalnessFactor);
      if(!baffle&&surface==MAT_WOOD&&detail>.001){
        float end=smoothstep(.54,.91,abs(axis==1.?face.y:axis==2.?face.z:face.x));
        splinterFace(v,end,detail,fine,diffuseColor.rgb,cutHeight);
      }
      if(!baffle&&sideCoverage<.999&&code<128.&&surface==mod(code,16.)&&(surface==MAT_PLASTIC||surface==MAT_SCREEN||surface==MAT_METAL))
        shellSection(int(partNumber+.5),surface,face,pixelSize,fine,diffuseColor.rgb,cutHeight,brokenFinish,metalnessFactor);
    }
  }
  vec2 slope=clamp(vec2(dFdx(cutHeight),dFdy(cutHeight)),vec2(-.52),vec2(.52));
  if(wear>.001){
    vec3 offset=vec3(slope,0.)*(.23+.77*detail);
    normal=normalize(normal-wear*(offset-normal*dot(normal,offset)));
    roughnessFactor=mix(roughnessFactor,brokenFinish,wear);
  }
`;
