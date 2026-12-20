// Three keys programs by material.defines. Keep different sampler and vertex
// layouts separate, but share each expensive lighting + damage program across
// finishes that only differ in arithmetic. Uniform branches are constant for
// an entire draw, including the derivatives used for fine surface details.
const finishGroups = {
  TILED_FINISH: ['PLANTER', 'CELADON', 'TERRAZZO'],
  SCULPTED_FINISH: ['CAST_IRON', 'TURNED_RING', 'POTTING_SOIL', 'BARK'],
  METAL_DETAIL: ['WATER_SCALE', 'RUBBED_PULL'],
};
const options = [
  ...Object.values(finishGroups).flat(),
  'PLY_EDGE', 'FIRED_GLAZE', 'PAINTED_BAND', 'SOLDER_MASK', 'OFFSET_INK',
  'QUILT_GRID', 'RUG_PILE', 'THIN_WEAVE', 'DOWN_FILL', 'LOOP_PILE',
];
const selectors = options.map((name) => 'uniform bool use_' + name + ';').join('\n');

// Surface marks are evaluated in rest space, including the backs of broken pieces.
export function studioMaterial(source, shared, helpers) {
  const mat = source.clone();
  // MeshStandardMaterial.copy resets custom shader defines.
  Object.assign(mat.defines, source.defines);
  for (const [group, flags] of Object.entries(finishGroups))
    if (flags.some((flag) => source.defines[flag])) mat.defines[group] = 1;
  for (const name of options) delete mat.defines[name];
  if (mat.map) mat.map.anisotropy = 8;
  const glass = !!mat.transmission;
  mat.defaultAttributeValues = { compression: [0, 0, 0], boardUV: [0.5, 0.5] };
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, shared);
    for (const name of options) s.uniforms['use_' + name] = { value: !!source.defines[name] };
    s.vertexShader = `attribute float partId, outside; attribute vec3 compression;
      #ifdef PARQUET
        attribute vec2 boardUV;
        varying vec2 board;
      #endif
      #ifdef SOFT_WEAVE
        attribute vec3 fibreRest;
        attribute float foldShade;
        varying float crease;
        varying vec3 drapeOffset;
      #endif
      varying vec3 restPoint; varying float partNumber, exterior;
      ${s.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        #ifdef SOFT_WEAVE
          restPoint=fibreRest;
          crease=foldShade;
          drapeOffset=mat3(modelViewMatrix)*(position-fibreRest);
        #else
          restPoint=position;transformed+=compression;
        #endif
        #ifdef PARQUET
          board=boardUV;
        #endif
        partNumber=partId;exterior=outside;`,
      )}`;
    s.fragmentShader = `
      ${selectors}
      #ifdef APARTMENT
        // R: latewood, G: open fibres, B: fine tooth, A: cell walls.
        uniform sampler2D finishGrain;
      #endif
      #if defined(SOFT_WEAVE) || defined(TOUCH_GLASS) || defined(OPEN_CRUMB)
        uniform sampler2D contactRelief;
      #endif
      ${helpers}
      varying float partNumber, exterior;
      #ifdef PARQUET
        varying vec2 board;
      #endif
      ${s.fragmentShader
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
        float code=floor(stateOf(partNumber).a*255.+.5);
        float surface=mod(code,16.),cutHeight=0.,wear=0.;
        vec3 dx=dFdx(restPoint),dy=dFdy(restPoint);
        #ifdef PARQUET
          vec2 edge=min(board,1.-board);
          vec2 rim=smoothstep(vec2(0.),fwidth(board)*.83+vec2(.0011,.006),edge);
          float bevel=1.-smoothstep(.0,.019+fwidth(board.y),edge.y);
          float seam=min(rim.x,rim.y);
          diffuseColor.rgb*=mix(.38,1.,seam)*(1.-.095*bevel);
        #endif
        #ifdef PACKED_HEIGHT
          // Alpha is linear even on an sRGB texture. Never turn the veneer into
          // transparency, or project it through a freshly cut face.
          diffuseColor.a=opacity;
          float grain=(sampledDiffuseColor.a-192./255.)*exterior;
          vec2 slope=vec2(dFdx(grain),dFdy(grain));
        #endif
        if(exterior<.5){
          float axis=grainAxis(code);
          #if defined(OPEN_CRUMB)
            // Neighbouring pieces share a tear plane, unlike their crust UVs.
            vec2 face=restPoint.xz+restPoint.y*vec2(.24,-.37);
            float cell=textureGrad(contactRelief,face*14.,
              (dx.xz+dx.y*vec2(.24,-.37))*14.,(dy.xz+dy.y*vec2(.24,-.37))*14.).b;
            float pocket=1.-smoothstep(.19,.83,cell);
            diffuseColor.rgb=mix(vec3(.76,.56,.305),vec3(.115,.046,.012),pocket);
            cutHeight=.83*cell;
          #elif !defined(CITRUS)
            diffuseColor.rgb=coreFace(restPoint,surface,axis,false,cutHeight);
          #endif
          if(use_FIRED_GLAZE){
            // The dry white stoneware under the glaze is not terracotta.
            diffuseColor.rgb=vec3(.71,.65,.55)*(.87+.25*pulp(restPoint.xy*418.+restPoint.z*261.));
          }
          wear=1.;
          if(surface==MAT_WOOD){
            vec3 v=axis==1.?restPoint.yxz:axis==2.?restPoint.zyx:restPoint;
            vec3 face=cross(dx,dy);
            face/=max(length(face),1.e-12);
            float end=smoothstep(.54,.91,abs(axis==1.?face.y:axis==2.?face.z:face.x));
            float pixel=max(length(dx),length(dy));
            splinterFace(v,end,1.-smoothstep(.003,.012,pixel),1.-smoothstep(.001,.004,pixel),diffuseColor.rgb,cutHeight);
            if(use_PLY_EDGE){
              // Narrow, alternating veneers meet the impact plane. Their
              // layering follows the shelf, not the screen or the blow.
              float layer=restPoint.y*630.+.26*sin(dot(restPoint.xz,vec2(22.,16.)));
              float line=abs(fract(layer)-.5);
              float glue=(1.-smoothstep(.39,.5,line))-.88;
              float stack=(.15*cos(layer*3.14159265)+.32*glue)*(1.-smoothstep(.0006,.0024,pixel));
              diffuseColor.rgb*=1.+stack;
              cutHeight+=.24*stack;
            }
          }
        }
        #ifdef CITRUS
          vec3 fruit=(restPoint-finishCentre)*citrusShape.xyz;
          float fruitPixel=max(length(dx),length(dy));
          bool topDisc=citrusShape.w>0.&&fruit.y>-.0005;
          float juice=0.,orangeHeight=0.;
          if(exterior<.5||topDisc){
            diffuseColor.rgb=orangeSection(fruit,fruitPixel,orangeHeight,juice);
          }else{
            // Project the oil glands along all three axes. A single planar
            // projection turns the pores into long grooves on the flanks.
            float fine=1.-smoothstep(.00065,.0021,fruitPixel);
            vec3 side=fruit*fruit;side*=side;side/=max(dot(side,vec3(1.)),.0001);
            vec3 peel=.44*fruit+finishCentre*23.;
            float lod=max(0.,log2(fruitPixel*8650.));
            vec2 pores=textureLod(finishGrain,peel.yz,lod).ba*side.x
                      +textureLod(finishGrain,peel.zx,lod).ba*side.y
                      +textureLod(finishGrain,peel.xy,lod).ba*side.z;
            float oil=pores.x-.51;
            float gland=smoothstep(.62,.87,pores.y);
            float wax=1.-smoothstep(.0,.115,abs(pores.y-.6));
            float blush=smoothstep(-.72,.84,fruit.y+.24*oil+.22*fruit.x);
            float stem=smoothstep(.88,1.,fruit.y)*(1.-smoothstep(.04,.4,length(fruit.xz)));
            diffuseColor.rgb*=mix(vec3(1.02,.63,.38),vec3(1.,1.075,.56),blush);
            diffuseColor.rgb*=1.+fine*(.31*oil-.26*gland+.079*wax);
            diffuseColor.rgb*=mix(vec3(1.),vec3(.48,.71,.59),stem);
            orangeHeight=fine*(.00021*oil-.00019*gland+.000057*wax);
            juice=.18+fine*(.21*wax-.15*gland);
          }
        #endif
        #ifdef APARTMENT
          paintShell=exterior;
          #ifdef CITRUS
            // The thin face goes away on the first cut; its paint stays on the new pieces.
            if(sideDamage&&topDisc&&exterior>.5&&partNumber!=citrusShape.w)
              diffuseColor.rgb=sideScars(diffuseColor.rgb,int(citrusShape.w),code,cutHeight,wear,surface);
          #endif
        #endif
        if(sideDamage)diffuseColor.rgb=sideScars(diffuseColor.rgb,int(partNumber+.5),code,cutHeight,wear,surface);
      `,
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
        #ifdef PACKED_HEIGHT
          // Convert screen gradients to the tangent plane in view space. Fade
          // subpixel grain instead of sharpening the mip levels into shimmer.
          vec3 sx=-dFdx(vViewPosition),sy=-dFdy(vViewPosition);
          vec3 rx=cross(sy,normal),ry=cross(normal,sx);
          float det=dot(sx,rx);
          float strength=surface==MAT_FABRIC?.0019:surface==MAT_WOOD?.00135:
                         surface==MAT_METAL?.00042:.00076;
          vec3 delta=(slope.x*rx+slope.y*ry)*(strength*sign(det)/max(abs(det),1.e-10));
          normal=normalize(normal-delta*inversesqrt(1.+10.*dot(delta,delta)));
          roughnessFactor=clamp(roughnessFactor-.62*grain,.09,1.);
          diffuseColor.rgb*=1.+min(grain,0.)*.68;
        #endif
        #ifdef APARTMENT
          apartmentFinish(surface,code,partNumber,exterior,wear,dx,dy,vViewPosition,
            #ifdef WAX_LEAF
              vMapUv,
            #endif
            diffuseColor.rgb,roughnessFactor,metalnessFactor,normal,roughness);
          #if defined(USE_MAP) && !defined(CLEAR_GLASS)
            // Native solid finishes vary with the texture, before its tint.
            float pigment=dot(sampledDiffuseColor.rgb,vec3(.23,.68,.09));
            roughnessFactor=clamp(roughnessFactor+.46*(1.-pigment)*(pigment-.31)*exterior*(1.-wear),.075,1.);
          #endif
        #endif
        #ifdef USE_MAP
        if(use_SOLDER_MASK){
          // The art carries the registration of every trace and pad. Raise
          // the plated contacts, keeping the green dielectric between them.
          vec3 ink=sampledDiffuseColor.rgb;
          float pad=smoothstep(.22,.72,ink.r);
          float track=smoothstep(.15,.51,ink.g)*(1.-pad);
          float resist=exterior*(1.-wear)*(1.-paintCover);
          vec2 bevel=vec2(dFdx(pad+.36*track),dFdy(pad+.36*track));
          normal=normalize(normal-vec3(bevel,0.)*(.47*resist));
          metalnessFactor=mix(metalnessFactor,.91*pad+.24*track,resist);
          roughnessFactor=mix(roughnessFactor,.39-.22*pad-.085*track,resist);
          diffuseColor.rgb*=1.+resist*(.18*pad+.27*track);
        }
        if(use_OFFSET_INK){
          // Resolve offset dots in the stock, not in screen space. Fade
          // to the original artwork before the four plates can alias.
          float resolved=1.-smoothstep(.00027,.00096,max(length(dx),length(dy)));
          if(resolved>0.){
            vec2 stock=vec2(restPoint.x+.74*restPoint.y,restPoint.z-.68*restPoint.y)*492.;
            vec4 a=vec4(.966,.259,.7071,1.),b=vec4(.259,.966,-.7071,0.);
            vec4 u=fract(stock.x*a+stock.y*b+vec4(.1,.7,.23,.56))-.5;
            vec4 v=fract(stock.y*a-stock.x*b)-.5;
            vec3 paper=sqrt(max(vec3(0.),diffuseColor.rgb));
            float black=1.-max(paper.r,max(paper.g,paper.b));
            vec4 coverage=vec4(1.-paper/max(.001,1.-black),black);
            vec4 dots=1.-smoothstep(coverage*.33-.065,coverage*.33+.065,u*u+v*v);
            vec4 press=(dots-coverage)*coverage*(1.-coverage);
            float activeInk=resolved*exterior*(1.-wear)*(1.-paintCover);
            diffuseColor.rgb*=1.-1.54*activeInk*(press.rgb+press.a);
            roughnessFactor-=.39*activeInk*dot(press,vec4(.34,.34,.34,1.));
          }
        }
        #endif
        if(use_FIRED_GLAZE){
          float glaze=exterior*(1.-wear);
          vec2 pot=vec2(restPoint.x+.63*restPoint.z,restPoint.y);
          float cloud=pulp(pot*vec2(61.,28.))-.5;
          float wheel=sin(2320.*pot.y+.8*cloud)*.5;
          float resolved=1.-smoothstep(.0004,.0016,max(length(dx),length(dy)));
          // The pigmented slip pools in shallow throwing lines. Specular
          // light comes from the continuous coat above it, not the pigment.
          float slip=cloud*.091+wheel*resolved*.044;
          diffuseColor.rgb*=1.+slip*glaze;
          roughnessFactor=mix(roughnessFactor,clamp(.70*roughness+.024*cloud+.022*wheel*resolved,.095,.31),glaze);
          if(use_PAINTED_BAND){
            vec3 dye=diffuseColor.rgb;
            float gilt=smoothstep(.23,.43,(dye.r-dye.g)/max(.02,dye.r))*smoothstep(.03,.12,dye.g-dye.b)*glaze;
            metalnessFactor=mix(metalnessFactor,.74,gilt);
            roughnessFactor+=.058*gilt;
          }
        }
        #ifdef SOFT_WEAVE
          if(!use_QUILT_GRID){
            vec3 original=-vViewPosition-drapeOffset;
            vec3 beforeFold=normalize(cross(dFdx(original),dFdy(original)));
            vec3 afterFold=normalize(cross(dFdx(vViewPosition),dFdy(vViewPosition)));
            normal=normalize(normal+afterFold-beforeFold);
          }
          float fibreNap=clothFinish(restPoint,dx,dy,wear,diffuseColor.rgb,roughnessFactor);
        #endif
        vec2 relief=clamp(vec2(dFdx(cutHeight),dFdy(cutHeight)),vec2(-.45),vec2(.45));
        normal=normalize(normal+vec3(relief,0.)*wear);
        #ifdef APARTMENT
          metalnessFactor=mix(metalnessFactor,.83,bareMetal)*(1.-paintCover);
          roughnessFactor=mix(roughnessFactor,.27,bareMetal*(1.-paintCover));
          totalEmissiveRadiance*=1.-paintCover;
          diffuseColor.a=mix(diffuseColor.a,1.,paintCover);
        #endif
        #ifdef CLEAR_GLASS
          roughnessFactor=mix(roughnessFactor,exterior<.5?.135:.29,wear);
        #else
          roughnessFactor=mix(roughnessFactor,.69,wear);
        #endif
        #ifdef CITRUS
          vec3 tangentX=-dFdx(vViewPosition),tangentY=-dFdy(vViewPosition);
          vec3 perpX=cross(tangentY,normal),perpY=cross(normal,tangentX);
          float area=dot(perpX,tangentX);
          vec3 skinSlope=(perpX*dFdx(orangeHeight)+perpY*dFdy(orangeHeight))*sign(area)/max(abs(area),1.e-10);
          normal=normalize(normal-skinSlope*(1.-paintCover)*inversesqrt(1.+8.*dot(skinSlope,skinSlope)));
          roughnessFactor=mix(topDisc||exterior<.5?.56:.39,.115,juice);
        #endif
        #ifdef APARTMENT
          sprayFinish(surface,vViewPosition,roughnessFactor,normal);
        #endif
      `,
        )
        .replace(
          '#include <opaque_fragment>',
          `${
            glass
              ? `
        // Fresh fissures scatter daylight, even across a strongly tinted wall.
        float rim=1.-abs(dot(normal,normalize(vViewPosition)));
        // At grazing angles the return path crosses more tinted glass.
        outgoingLight-=totalDiffuse*(.76*smoothstep(.08,.84,rim));
        outgoingLight+=vec3(.7,.88,1.)*wear*(.36+length(relief));
        `
              : ''
          }
        #ifdef APARTMENT
          float grazing=1.-clamp(dot(normal,normalize(vViewPosition)),0.,1.);
          #ifdef WAX_LEAF
            // Transmitted light on the underside, not a textile fuzz rim.
            float backGlow=max(0.,-facing.x)*flux.x+max(0.,-facing.y)*flux.y+max(0.,-facing.z)*flux.z;
            outgoingLight+=diffuseColor.rgb*vec3(1.6,2.1,.83)*backGlow*(1.-paintCover);
          #else
          if(surface==MAT_FABRIC){
            // Frayed spots and the bottoms of folds catch less grazing light.
            float nap=.18;
            #ifdef SOFT_WEAVE
              nap=.35*fibreNap;
            #endif
            outgoingLight+=sqrt(max(diffuseColor.rgb*totalDiffuse,vec3(0.)))*(nap*grazing*grazing);
          }
          #endif
          #ifdef CLEAR_GLASS
            if(surface==MAT_GLASS){
              // Air / soda-lime glass. Blending should attenuate the transmitted
              // background, not attenuate the BRDF's specular reflection twice.
              float reflectance=.042+.958*pow(grazing,5.);
              float alpha=mix(diffuseColor.a,1.,reflectance);
              vec3 scatter=totalDiffuse;
              if(exterior<.5){
                // Longer light paths through the thickness tint fresh bevels.
                alpha=mix(mix(.49,.93,reflectance),1.,paintCover);
                scatter=mix(scatter*vec3(.35,.77,.72)+vec3(.035,.14,.13),scatter,paintCover);
              }else{
                // A crushed line scatters daylight even in shade. One lip
                // catches light while the opposite slope stays in shadow.
                float lip=clamp(dot(relief,vec2(.82,-.57)),-.4,.4);
                alpha=mix(alpha,max(alpha,.73),wear);
                scatter+=vec3(.65,.85,.94)*wear*(.36+lip)*(1.-paintCover);
              }
              diffuseColor.a=alpha;
              outgoingLight=scatter+totalEmissiveRadiance+totalSpecular/alpha;
            }
          #endif
        #endif
        #include <opaque_fragment>`,
        )}`;
  };
  mat.customProgramCacheKey = () => (glass ? 'studio-crystal' : 'studio-solid');
  if (glass) {
    // Approximate the mean ray path (4V/A for a box) instead of refracting
    // every sliver through the full sculpture. Share a few optical depths.
    const depths = new Map();
    mat.forFragment = ({ x, y, z }) => {
      const chord = (2 * x * y * z) / Math.max(1e-9, x * y + x * z + y * z);
      const thickness = Math.min(
        mat.thickness,
        0.008 * 2 ** Math.max(0, Math.round(Math.log2(chord / 0.008))),
      );
      if (!depths.has(thickness)) {
        const shard = mat.clone();
        shard.thickness = thickness;
        shard.onBeforeCompile = mat.onBeforeCompile;
        shard.customProgramCacheKey = mat.customProgramCacheKey;
        depths.set(thickness, shard);
      }
      return depths.get(thickness);
    };
  }
  return mat;
}
