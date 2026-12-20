import * as T from 'three';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { trianglePages } from './triangle-pages.js';

// One channel per window bay. Start on the inside of the sash, not behind the wall.
const bays = [-2.58, 2.9, 6.9],
  height = 1.8,
  skylight = [930, 416, 580];
const cell = 0.1,
  exposure = 2 ** -4.68;

// A low-frequency visibility field for the area lights. Fine contact comes from
// the depth buffer; direct sunlight uses the real triangles in the shadow map.
export function windowField([left, right, back, front, ceiling]) {
  const nx = Math.ceil((right - left) / cell),
    ny = Math.ceil(ceiling / cell),
    nz = Math.ceil((front - back) / cell);
  const plane = ny * nz,
    count = nx * plane;
  const pixels = new Uint8Array(4 * count),
    field = new T.Data3DTexture(pixels, nz, ny, nx);
  field.minFilter = field.magFilter = T.LinearFilter;
  const solid = new Uint8Array(count),
    previous = new Uint8Array(count),
    fixed = new Uint8Array(count);
  const words = new Uint32Array(solid.buffer, 0, count >>> 2),
    oldWords = new Uint32Array(previous.buffer, 0, count >>> 2);
  const beams = bays.map(() => new Float32Array(count + plane).fill(1, 0, plane));
  const deck = nx * nz,
    sky = new Float32Array(count + deck).fill(1, 0, deck);
  const bounds = new T.Box3(),
    inverse = new T.Matrix4(),
    point = new T.Vector3();
  const offset = new T.Vector3(left, 0, back),
    scale = new T.Vector3(nx * cell, ny * cell, nz * cell);
  const uniform = { dayField: { value: field }, dayOrigin: { value: offset }, daySize: { value: scale } };
  let built = false,
    fixedDirty = true;
  const blockers = [];
  // A shard can dirty the fine sun map without casting into a single
  // coarse cell. Cache only the inputs that affect the window field.
  function changed(meshes) {
    let n = 0,
      dirty = false;
    for (const mesh of meshes) {
      const p = mesh.userData.part;
      if (!mesh.castShadow || !p || (p.profile === 'architecture' && !p.partition && p.role !== 'wall'))
        continue;
      const box = mesh.geometry.boundingBox;
      box.getSize(point);
      if ((point.x > 0.18) + (point.y > 0.18) + (point.z > 0.18) < 2) continue;
      if (
        p.role === 'wall' &&
        (box.max.x <= left + 0.001 ||
          box.min.x >= right - 0.001 ||
          box.min.z >= front - 0.001 ||
          box.max.z <= back + 0.001)
      )
        continue;
      const moved = !!(p.loose || p.free || p.moved),
        opacity = p.role === 'curtain' ? 58 : p.kind === 'fabric' ? 170 : 246;
      const entry = (blockers[n++] ??= { box: new T.Box3() });
      if (
        entry.opacity === opacity &&
        entry.moved === moved &&
        entry.box.equals(box) &&
        (!moved || entry.matrix.equals(mesh.matrix))
      )
        continue;
      if (!moved || entry.moved === false) fixedDirty = true;
      entry.box.copy(box);
      entry.opacity = opacity;
      entry.moved = moved;
      if (moved) (entry.matrix ??= new T.Matrix4()).copy(mesh.matrix);
      dirty = true;
    }
    if (n !== blockers.length) {
      for (let i = n; i < blockers.length; i++) if (!blockers[i].moved) fixedDirty = true;
      blockers.length = n;
      dirty = true;
    }
    return dirty;
  }
  function mark({ box, moved, matrix, opacity }) {
    bounds.copy(box);
    if (moved) {
      bounds.applyMatrix4(matrix);
      inverse.copy(matrix).invert();
    }
    const { min, max } = bounds;
    const x0 = Math.max(0, Math.floor((min.x - left) / cell)),
      x1 = Math.min(nx, Math.ceil((max.x - left) / cell));
    const y0 = Math.max(0, Math.floor(min.y / cell)),
      y1 = Math.min(ny, Math.ceil(max.y / cell));
    const z0 = Math.max(0, Math.floor((min.z - back) / cell)),
      z1 = Math.min(nz, Math.ceil((max.z - back) / cell));
    for (let x = x0; x < x1; x++)
      for (let y = y0; y < y1; y++)
        for (let z = z0; z < z1; z++) {
          const i = x * plane + y * nz + z;
          if (solid[i] >= opacity) continue;
          // A tilted slab must not shadow the entire box swept out by its corners.
          if (moved) {
            point
              .set(left + (x + 0.5) * cell, (y + 0.5) * cell, back + (z + 0.5) * cell)
              .applyMatrix4(inverse);
            if (box.distanceToPoint(point) > 0.64 * cell) continue;
          }
          solid[i] = opacity;
        }
  }

  // Each voxel retains the unrounded light leaving it. A moving piece only
  // changes the interpolated rays downstream of its old and new footprints.
  // Use the same float precision and interpolation as a cold projection.
  function project(channel, x0, y0, y1, z0, z1) {
    const cy = height / cell - 0.5,
      cz = (bays[channel] - back) / cell - 0.5;
    const light = beams[channel];
    for (let x = x0; x < nx; x++) {
      const k = 1 / (x + 1.5),
        src = x * plane;
      if (x > x0) {
        // Include both taps of the upstream bilinear filter. Until the last
        // blocker, the invalid rectangle must also cover the source cells.
        y0 = Math.max(0, Math.min(y0, Math.ceil((y0 - 1 - cy * k) / (1 - k))));
        y1 = Math.min(ny - 1, Math.max(y1, Math.floor((y1 + 1 - cy * k) / (1 - k))));
        z0 = Math.max(0, Math.min(z0, Math.ceil((z0 - 1 - cz * k) / (1 - k))));
        z1 = Math.min(nz - 1, Math.max(z1, Math.floor((z1 + 1 - cz * k) / (1 - k))));
      }
      for (let y = y0; y <= y1; y++) {
        const v = y + (cy - y) * k,
          iy = Math.floor(v),
          fy = v - iy;
        let j = src + y * nz + z0;
        for (let z = z0; z <= z1; z++, j++) {
          const u = z + (cz - z) * k,
            iz = Math.floor(u),
            fx = u - iz,
            i = src + iy * nz + iz;
          const a = light[i] + fx * (light[i + 1] - light[i]);
          const b = light[i + nz] + fx * (light[i + nz + 1] - light[i + nz]);
          const ray = a + fy * (b - a);
          pixels[4 * j + channel] = Math.round(255 * ray);
          light[plane + j] = ray * (1 - solid[j] / 255);
        }
      }
    }
  }
  function update(meshes) {
    if (!changed(meshes) && built) return;
    // Each cell takes the maximum opacity. Reuse the fixed contribution
    // while loose pieces tumble, including cells they uncover again.
    if (fixedDirty) {
      solid.fill(0);
      for (const blocker of blockers) if (!blocker.moved) mark(blocker);
      fixed.set(solid);
      fixedDirty = false;
    } else solid.set(fixed);
    for (const blocker of blockers) if (blocker.moved) mark(blocker);
    let x0 = 0,
      x1 = nx - 1,
      y0 = 0,
      y1 = ny - 1,
      z0 = 0,
      z1 = nz - 1;
    if (built) {
      x0 = nx;
      y0 = ny;
      z0 = nz;
      x1 = y1 = z1 = -1;
      // Skip four unchanged voxels at a time, retaining exact byte bounds
      // for partial words at the edge of the room.
      for (let base = 0; base < count; base += 4) {
        const word = base >>> 2;
        if (word < words.length && words[word] === oldWords[word]) continue;
        for (let i = base; i < Math.min(base + 4, count); i++) {
          if (solid[i] === previous[i]) continue;
          const x = Math.floor(i / plane),
            y = Math.floor(i / nz) % ny,
            z = i % nz;
          x0 = Math.min(x0, x);
          x1 = Math.max(x1, x);
          y0 = Math.min(y0, y);
          y1 = Math.max(y1, y);
          z0 = Math.min(z0, z);
          z1 = Math.max(z1, z);
        }
      }
      if (x1 < 0) return;
    }
    built = true;
    previous.set(solid);
    for (let c = 0; c < bays.length; c++) project(c, x0, y0, y1, z0, z1);
    // Ceiling light spreads by one neighbouring cell per downward step.
    for (let y = y1; y >= 0; y--) {
      const src = (ny - 1 - y) * deck;
      for (let x = x0; x <= x1; x++)
        for (let z = z0; z <= z1; z++) {
          const i = x * plane + y * nz + z,
            j = src + x * nz + z;
          const side =
            sky[x ? j - nz : j] +
            sky[x < nx - 1 ? j + nz : j] +
            sky[z ? j - 1 : j] +
            sky[z < nz - 1 ? j + 1 : j];
          const open = 0.52 * sky[j] + 0.12 * side;
          pixels[4 * i + 3] = Math.round(255 * open);
          sky[deck + j] = 0.065 + 0.935 * open * (1 - solid[i] / 255);
        }
      x0 = Math.max(0, x0 - 1);
      x1 = Math.min(nx - 1, x1 + 1);
      z0 = Math.max(0, z0 - 1);
      z1 = Math.min(nz - 1, z1 + 1);
    }
    field.needsUpdate = true;
  }
  return { uniform, update };
}

const sunShader = `
#if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
// This room has one sun. On ANGLE/D3D11 a sampler passed through a
// helper can turn into a nonliteral resource index in the pixel shader.
// The depth map has only level zero, even inside divergent loops.
float sunDepth(vec2 uv){
  return unpackRGBAToDepth(textureLod(directionalShadowMap[0],uv,0.));
}
// Orthographic light depth is linear. Estimate blocker separation in metres,
// then widen a fixed disk of taps. A book still has a tight contact shadow.
float dayShadow(vec2 size,float intensity,float bias,float radius,vec4 coord){
  vec3 q=coord.xyz/coord.w;
  if(any(lessThan(q,vec3(0.)))||any(greaterThan(q,vec3(1.))))return 1.;
  q.z+=bias;
  vec2 metre=1./vec2(15.6,7.2);
  // A nearby shard takes precedence over a distant window bar. Only
  // search the four surrounding texels when the centre missed a blocker.
  float gap=q.z-sunDepth(q.xy);
  if(gap<=0.){
    vec2 stepUV=metre*.045;
    vec4 gaps=q.z-vec4(sunDepth(q.xy+stepUV),sunDepth(q.xy-stepUV),
      sunDepth(q.xy+vec2(stepUV.x,-stepUV.y)),sunDepth(q.xy+vec2(-stepUV.x,stepUV.y)));
    vec4 occluders=step(vec4(.00001),gaps);
    gap=dot(max(gaps,vec4(0.)),occluders)/max(1.,dot(occluders,vec4(1.)));
  }
  gap=clamp(gap*15.,0.,5.);
  vec2 disk=.73/size+metre*gap*radius;
  float total=0.;
  // Antipodal pairs keep the centre of the penumbra on the casting edge.
  // Rotate by only one sector, not an entire revolution of screen noise.
  float theta=.524*fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
  vec2 dir=vec2(cos(theta),sin(theta));
  float receiver=q.z-min(.002,gap*.00065);
  for(int i=0;i<8;i++){
    vec2 d=dir*sqrt((float(i)+.5)/8.)*disk;
    total+=step(receiver,sunDepth(q.xy+d))+step(receiver,sunDepth(q.xy-d));
    dir=mat2(.382683,.923880,-.923880,.382683)*dir;
  }
  return mix(1.,total/16.,intensity);
}
#endif`;

const panels = `
  // Project the receiver onto the bathroom doorway from the ceiling emitter.
  // Its finite width softens the spill on the boards beyond the threshold.
  float bathAccess(vec3 p){
    if(p.z>=6.65)return smoothstep(.05,.16,p.x);
    float t=1.11/(7.76-p.z);
    vec2 q=mix(vec2(1.19,2.62),p.xy,t);
    vec2 penumbra=vec2(.415,.37)*(1.-t)+.016;
    return (1.-smoothstep(.49-penumbra.x,.49+penumbra.x,abs(q.x-.83)))*
      (1.-smoothstep(2.135-penumbra.y,2.135+penumbra.y,q.y));
  }
  #if NUM_RECT_AREA_LIGHTS > 0
  // Both lobes integrate the same four corners. They differ only by the
  // anisotropic transform of the specular lobe. Keep Three's LTC edge fit.
  float panelIntegral(vec3 a,vec3 b,vec3 c,vec3 d){
    a=normalize(a);b=normalize(b);c=normalize(c);d=normalize(d);
    return LTC_ClippedSphereFormFactor(LTC_EdgeVectorFormFactor(a,b)+LTC_EdgeVectorFormFactor(b,c)+
      LTC_EdgeVectorFormFactor(c,d)+LTC_EdgeVectorFormFactor(d,a));
  }
  // The low-flux panels represent reflected light, not visible sources. Use
  // projected solid angle for diffuse return without a second set of LTC glints.
  vec3 panelReturn(RectAreaLight lamp,vec3 p,vec3 n){
    vec3 d=lamp.position-p;
    vec3 area=4.*cross(lamp.halfWidth,lamp.halfHeight);
    float r2=dot(d,d);
    float projected=max(0.,dot(area,d))*max(0.,dot(n,d));
    return lamp.color*(projected/((PI*r2+length(area))*(r2+.04)));
  }
  #endif`;

// The three bays and the bathroom downlight use Three's physical BRDF and
// LTC area integration. The remaining emitters only contribute to diffuse GI.
const direct = T.ShaderChunk.lights_fragment_begin
  // Finite lamps, including the impact flash, stay bound even at zero
  // power. Skip their BRDF outside the light cone or its range.
  .replaceAll(
    'RE_Direct( directLight,',
    'if(directLight.visible && dot(geometryNormal,directLight.direction)>0.) RE_Direct( directLight,',
  )
  // A back-facing receiver has zero direct irradiance. Do not search the
  // blocker map or integrate a penumbra for that zero contribution.
  .replace(
    'receiveShadow ) ? getShadow( directionalShadowMap[ i ],',
    'receiveShadow && dot(geometryNormal,directLight.direction)>0. ) ? dayShadow(',
  )
  .replace(
    'RectAreaLight rectAreaLight;',
    `RectAreaLight rectAreaLight;
    // The receiver's tangent frame and the two GGX table entries are
    // independent of which window is lighting it. Fetch them only once.
    if(any(greaterThan(passage,vec4(.003)))){
      vec3 N=geometryNormal,V=geometryViewDir;
      vec3 T=normalize(V-N*dot(V,N));
      mat3 basis=transpose(mat3(T,-cross(N,T),N));
      vec2 lut=LTC_Uv(N,V,material.roughness);
      vec4 fit=textureLod(ltc_1,lut,0.);
      vec2 scaleBias=textureLod(ltc_2,lut,0.).xy;
      mat3 shape=mat3(fit.x,0.,fit.y, 0.,1.,0., fit.z,0.,fit.w);
      vec3 f=mix(vec3(scaleBias.y),vec3(scaleBias.x),material.specularColor);
      for(int k=0;k<4;k++){
        if(passage[k]<=.003)continue;
        RectAreaLight source=rectAreaLights[k];
        vec3 L=source.position-geometryPosition,W=source.halfWidth,H=source.halfHeight;
        // An emitter can straddle the tangent plane; test its far corner.
        if(dot(L,N)+abs(dot(W,N))+abs(dot(H,N))<=0.||dot(cross(W,H),L)<0.)continue;
        L=basis*L;W=basis*W;H=basis*H;
        vec3 a=L+W-H,b=L-W-H,c=L-W+H,d=L+W+H;
        vec3 energy=source.color*passage[k];
        reflectedLight.directDiffuse+=energy*material.diffuseColor*panelIntegral(a,b,c,d);
        reflectedLight.directSpecular+=energy*f*panelIntegral(shape*a,shape*b,shape*c,shape*d);
      }
    }`,
  )
  .replace(
    /RE_Direct_RectArea\( rectAreaLight,.*;/,
    `
    #if UNROLLED_LOOP_INDEX >= 8
      if(hall>.001)reflectedLight.indirectDiffuse+=material.diffuseColor*hall*panelReturn(rectAreaLight,geometryPosition,geometryNormal);
    #elif UNROLLED_LOOP_INDEX >= 4
      if(hall<1.)reflectedLight.indirectDiffuse+=material.diffuseColor*(1.-hall)*panelReturn(rectAreaLight,geometryPosition,geometryNormal);
    #endif`,
  );
const incoming = `
  vec3 roomPoint=cameraPosition-vViewPosition*mat3(viewMatrix);
  vec3 worldN=normal*mat3(viewMatrix);
  vec3 receiver=roomPoint+.105*worldN;
  vec3 uvw=(receiver-dayOrigin)/daySize;
  vec4 visibility=texture(dayField,uvw.zyx);
  float hall=smoothstep(2.16,2.42,roomPoint.x);
  float bath=bathAccess(receiver)*(1.-hall);
  vec4 passage=vec4(visibility.rgb*(1.-hall),bath*visibility.a);
  // Window reveals shade the high walls and the floor behind a sill. A broken
  // partition still admits the other bays via the live visibility volume.
  vec3 bayOffset=roomPoint.z-vec3(${bays});
  float reveal=1.-smoothstep(1.68,2.9,roomPoint.y);
  passage.rgb*=mix(.59,.98,reveal);
  ${direct}`;
const reflected = `
  #include <lights_fragment_end>
  float skyAccess=max(passage.r,max(passage.g,passage.b));
  float cover=mix(visibility.a,1.,hall);
  // Light through each opening is blue in the shade. The return is strongest
  // on surfaces facing the opening, not a constant wash on all four walls.
  vec2 toBay=vec2(-2.11,${height})-roomPoint.xy;
  vec3 range2=dot(toBay,toBay)+bayOffset*bayOffset;
  vec3 facing=(dot(worldN.xy,toBay)-worldN.z*bayOffset)*inversesqrt(.04+range2);
  vec3 flux=passage.rgb*vec3(${skylight.map((f) => f / skylight[0])})/(1.+.36*range2);
  float spread=dot(flux,.2+.8*max(facing,vec3(0.)));
  float aboveSill=smoothstep(.08,1.38,roomPoint.y);
  vec3 bounce=vec3(.82,1.23,1.52)*spread*(.19+1.21*aboveSill);
  // The emitter starts inside the reveal: the sash and the linen beside it
  // face away from its emitting side. Return the skylight scattered by the
  // jambs, with its own short range and the same occlusion as the opening.
  float jamb=dot(flux,1.-smoothstep(vec3(.55),vec3(1.7),abs(bayOffset)));
  float revealLight=jamb*(1.-smoothstep(.02,.87,abs(toBay.x)))*aboveSill;
  bounce+=vec3(.85,.96,1.)*revealLight;
  // Keep the warm floor return under the furniture, rather than tinting the
  // whole room with the colour of the parquet.
  float floorReturn=(1.-smoothstep(.05,1.83,roomPoint.y))*(.56-.44*worldN.y);
  bounce+=vec3(.088,.047,.021)*floorReturn*(.22+.78*skyAccess);
  float washroom=bath*smoothstep(6.25,7.4,roomPoint.z);
  bounce+=vec3(.32,.39,.37)*washroom;
  float indirect=mix(.43+.17*aboveSill,.89,max(hall,washroom));
  reflectedLight.indirectDiffuse*=indirect*(.18+.64*cover+.18*max(skyAccess,bath));
  reflectedLight.indirectDiffuse+=material.diffuseColor*bounce*(.21+.79*cover);
  #ifdef WAX_LEAF
    // Thin blades transmit some of the light arriving on the opposite side.
    float transmitted=dot(flux,max(-facing,vec3(0.)))*cover;
    reflectedLight.indirectDiffuse+=material.diffuseColor*vec3(.96,1.68,.44)*transmitted*(1.-paintCover);
  #endif
  // The return fades gradually up the wall, then falls off more rapidly
  // in the ceiling joint. Retain the colour of the adjacent timber at the foot.
  float cove=smoothstep(1.55,2.74,roomPoint.y)*(1.-abs(worldN.y));
  reflectedLight.indirectDiffuse*=1.-(.33+.23*smoothstep(2.49,2.74,roomPoint.y))*cove;
  #ifdef LIME_COAT
    float toe=1.-smoothstep(.08,.62,roomPoint.y);
    reflectedLight.indirectDiffuse+=material.diffuseColor*vec3(.065,.033,.014)*toe*cover;
  #endif
  // Keep diffuse exposure constant. Recover the directional return of the
  // room probe on polished surfaces, then resolve the actual nearby sash.
  float polish=1.-smoothstep(.21,.52,material.roughness);
  reflectedLight.indirectSpecular*=(.28+.72*cover)*(.57+.43*max(skyAccess,bath))*(1.+1.85*polish);
  #ifdef APARTMENT
    if(polish>.001&&skyAccess>.003&&roomPoint.x> -2.11){
      vec3 eyeDir=normalize(vViewPosition);
      vec3 ray=reflect(-eyeDir,normal)*mat3(viewMatrix);
      if(ray.x<-.01){
        float travel=(roomPoint.x+2.11)/-ray.x;
        vec2 plane=roomPoint.zy+travel*ray.zy;
        vec3 horizontal=abs(plane.x-(roomPoint.z-bayOffset));
        float vertical=abs(plane.y-1.8);
        float blur=.018+travel*material.roughness*material.roughness*1.32;
        vec3 pane=1.-smoothstep(vec3(.94-blur),vec3(.94+blur),horizontal);
        pane*=1.-smoothstep(.76-blur,.76+blur,vertical);
        pane*=.27+.73*smoothstep(vec3(-blur),vec3(.055+blur),horizontal);
        float sky=dot(pane*passage.rgb,vec3(1.,.45,.62))*smoothstep(.01,.24,-ray.x);
        float fresnel=pow(1.-clamp(dot(normal,eyeDir),0.,1.),5.);
        vec3 spec=mix(material.specularColor,vec3(1.),fresnel);
        reflectedLight.indirectSpecular+=vec3(.79,.92,1.)*spec*(3.8*sky*polish/(1.+blur*blur));
      }
    }
  #endif
  reflectedLight.indirectDiffuse+=hall*material.diffuseColor*vec3(.24,.27,.24)*(.8+.2*worldN.y);`;

const finish = `
  // Capture linear radiance for the probe. Grade the apartment surfaces once,
  // before the sRGB target, never the view through the panes or the HUD.
  if(dayExposure>0.){
    vec3 exposed=max(outgoingLight,vec3(0.))*dayExposure*vec3(.975,1.,1.028);
    float grey=dot(exposed,vec3(.2126,.7152,.0722));
    // Keep the hue of timber and dyed fabrics into the shoulder. Independent
    // channel clipping made sunlit oak turn ivory and pale walls turn yellow.
    exposed=max(vec3(0.),mix(vec3(grey),exposed,1.105));
    exposed*=pow(clamp(grey/.18,.075,3.),.095);
    // A shallow midtone lift keeps detail on the illuminated side of folds
    // without raising the black level under furniture or clipping the window.
    exposed*=1.+.185*smoothstep(.018,.13,grey)*(1.-smoothstep(.36,.87,grey));
    float peak=max(exposed.r,max(exposed.g,exposed.b));
    float excess=max(0.,peak-.48);
    float shoulder=min(.48,peak)+.52*excess/(.52+excess);
    outgoingLight=exposed*(shoulder/max(peak,.00001));
    outgoingLight=mix(outgoingLight,vec3(shoulder),.53*smoothstep(.64,2.65,peak));
    // Trace the view segment through the same window shadows as the surfaces.
    // Air only brightens where a shaft actually crosses the line of sight.
    #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
      float path=min(length(vViewPosition),6.1);
      vec3 eye=(sunProjection*vec4(cameraPosition,1.)).xyz;
      vec3 ray=(vDirectionalShadowCoord[0].xyz-eye)*(path/max(.01,length(vViewPosition)));
      float shaft=0.;
      float offset=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
      for(int s=0;s<6;s++){
        vec3 q=eye+ray*((float(s)+offset)/6.);
        if(all(greaterThan(q,vec3(0.)))&&all(lessThan(q,vec3(1.))))
          shaft+=step(q.z,sunDepth(q.xy));
      }
      outgoingLight+=vec3(1.,.82,.59)*(.00048*path*shaft);
    #endif
  }
  #include <opaque_fragment>
  #if defined(APARTMENT) && defined(OPAQUE) && !defined(WALL_MIRROR)
    // Opaque pixels leave alpha free in the intermediate colour buffer.
    // One means no local reflection (also the clear colour). Normal alpha
    // blending of glass above this attenuates the underlying glossy surface.
    if(dayExposure>0.){
      float edge=1.-clamp(dot(normal,normalize(vViewPosition)),0.,1.);
      // The room probe already supplies the broad lobe. Only replace the
      // sharp part of it; dark cast iron does not reflect like polished chrome.
      float f0=dot(material.specularColor,vec3(.2126,.7152,.0722));
      float fresnel=mix(f0,1.,pow(edge,5.));
      float localSpec=.67*fresnel*polish*polish;
      gl_FragColor.a=1.-localSpec;
    }
  #endif`;

const probeSize = 128;
// The probe receives no light from itself. Bind zero radiance with the same
// CubeUV mip layout as the final PMREM so the capture reuses the play shaders.
function prepareProbe(_renderer, scene) {
  const width = 3 * probeSize,
    height = 4 * probeSize;
  const dark = new T.DataTexture(null, width, height, T.RedFormat);
  dark.source.dataReady = false; // WebGL zero-initialises immutable storage.
  dark.mapping = T.CubeUVReflectionMapping;
  dark.needsUpdate = true;
  scene.environment = dark;
  scene.environmentIntensity = 0;
}

// Once the room is assembled, sample the actual light, finishes and windows in
// all six directions. The moving bathroom reflection stays a separate live pass.
function* captureApartment(renderer, scene, incremental = false) {
  const type = renderer.extensions.has('EXT_color_buffer_float') ? T.HalfFloatType : T.UnsignedByteType;
  const cube = new T.WebGLCubeRenderTarget(probeSize, { type });
  const eye = new T.CubeCamera(0.03, 4000, cube);
  eye.position.set(0, 1.36, -2.08);
  try {
    if (incremental) {
      // Use Three's own face cameras. This non-XR probe has no mipmaps.
      // Restore the target before every yield, including an interrupted load.
      eye.updateMatrixWorld();
      eye.coordinateSystem = renderer.coordinateSystem;
      eye.updateCoordinateSystem();
      for (const [face, camera] of eye.children.entries()) {
        const previous = renderer.getRenderTarget();
        try {
          renderer.setRenderTarget(cube, face);
          renderer.render(scene, camera);
        } finally {
          renderer.setRenderTarget(previous);
        }
        yield face + 1;
      }
      cube.texture.needsPMREMUpdate = true;
    } else eye.update(renderer, scene);
    const pmrem = new T.PMREMGenerator(renderer), dark = scene.environment;
    try {
      scene.environment = pmrem.fromCubemap(cube.texture).texture;
      scene.environmentIntensity = 0.17;
      dark.dispose();
    } finally {
      pmrem.dispose();
    }
  } finally {
    cube.dispose();
  }
}

// The bathroom mirror faces -Z. The mirror rectangle itself is the near plane
// of the reflected camera, which excludes the frame backing and the outside wall.
export function vanityMirror(slot, box) {
  const { min, max } = box;
  const eye = new T.PerspectiveCamera(),
    frustum = new T.Frustum(),
    matrix = new T.Matrix4();
  // Match the room's sRGB/MSAA pipeline (Three clamps to the device limit).
  // A newly reflected surface can reuse the same native pipeline as the eye.
  const target = new T.WebGLRenderTarget(384, 576, {
    colorSpace: T.SRGBColorSpace,
    samples: 4,
    resolveDepthBuffer: false,
  });
  const image = { value: target.texture },
    enabled = { value: false };
  const rect = { value: new T.Vector4(min.x, min.y, 1 / (max.x - min.x), 1 / (max.y - min.y)) };
  function shade(shader) {
    Object.assign(shader.uniforms, { vanityImage: image, vanityOn: enabled, vanityRect: rect });
    shader.fragmentShader = `uniform sampler2D vanityImage;
      uniform bool vanityOn;
      uniform vec4 vanityRect;
      ${shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        `
        if(vanityOn){
          vec2 mirrorUv=(restPoint.xy-vanityRect.xy)*vanityRect.zw;
          vec3 silver=texture2D(vanityImage,mirrorUv).rgb*vec3(.83,.90,.88);
          outgoingLight=mix(silver,outgoingLight,.055+.945*max(wear,paintCover));
        }
        #include <opaque_fragment>`,
      )}`;
  }
  function render(renderer, scene, camera, parts, sight) {
    const part = parts[slot],
      { x, y, z } = camera.position,
      d = min.z - z;
    enabled.value = false;
    if (!part.mesh.visible || part.loose || part.free || part.moved || d < 0.02) return;
    frustum.setFromProjectionMatrix(
      matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    );
    if (!frustum.intersectsBox(box) || sight?.occluded(box)) return;
    eye.position.set(x, y, min.z + d);
    eye.near = d;
    eye.far = d + camera.far;
    eye.projectionMatrix.makePerspective(min.x - x, max.x - x, max.y - y, min.y - y, d, eye.far);
    eye.projectionMatrixInverse.copy(eye.projectionMatrix).invert();
    eye.updateMatrixWorld();
    const previous = renderer.getRenderTarget();
    part.mesh.visible = false;
    try {
      renderer.setRenderTarget(target);
      sight?.prepare(eye);
      sight?.cull(renderer.shadowMap.needsUpdate);
      renderer.render(scene, eye);
      enabled.value = true;
      return eye;
    } finally {
      sight?.restore();
      sight?.prepare(camera);
      part.mesh.visible = true;
      renderer.setRenderTarget(previous);
    }
  }
  return { shade, render };
}

// The sun is fixed. A moving shard only invalidates its old and new footprints
// in light space. Redraw every overlapping caster (including the floor behind
// it) into the same scissored depth map, never just the moving foreground.
function cacheSun(scene, sun, sight) {
  const shadow = sun.shadow,
    casters = new Map(),
    skipped = [];
  const project = new T.Matrix4(),
    bounds = new T.Box3(),
    dirty = new T.Box3();
  const crop = new T.Matrix4();
  let epoch = 0,
    partial = false;
  // Keep the shadow and eye selections independent. A sheet behind the
  // camera still casts into the exact texels exposed by a falling shard.
  function pageShadow(mesh) {
    const pages = trianglePages(mesh);
    mesh.onBeforeShadow = (_renderer, _object, _camera, _light, g) => {
      if (partial) pages.select(g, crop, true);
    };
    mesh.onAfterShadow = pages.restore;
  }
  function track(mesh) {
    if (!mesh.castShadow || !mesh.isMesh) return;
    const g = mesh.geometry,
      pos = g.attributes.position;
    const version = pos.isInterleavedBufferAttribute ? pos.data.version : pos.version;
    let entry = casters.get(mesh);
    if (!entry) {
      entry = { box: new T.Box3(), matrix: new T.Matrix4() };
      casters.set(mesh, entry);
      if (mesh.userData.part?.weave && g.index?.count >= 24000) pageShadow(mesh);
    }
    entry.epoch = epoch;
    if (
      entry.geometry === g &&
      entry.version === version &&
      entry.index === g.index?.version &&
      entry.count === g.drawRange.count &&
      entry.instances === mesh.instanceMatrix?.version &&
      entry.matrix.equals(mesh.matrixWorld)
    )
      return;
    dirty.union(entry.box);
    entry.geometry = g;
    entry.version = version;
    entry.index = g.index?.version;
    entry.count = g.drawRange.count;
    entry.instances = mesh.instanceMatrix?.version;
    entry.matrix.copy(mesh.matrixWorld);
    project.multiplyMatrices(shadow.matrix, entry.matrix);
    // Both the piano keys and cloth can move inside a stationary mesh.
    if (mesh.isInstancedMesh) {
      mesh.computeBoundingBox();
      bounds.copy(mesh.boundingBox);
    } else if (!g.boundingBox || (version && !mesh.userData.part?.weave)) bounds.setFromBufferAttribute(pos);
    else bounds.copy(g.boundingBox);
    entry.box.copy(bounds).applyMatrix4(project);
    dirty.union(entry.box);
  }
  function changes() {
    epoch++;
    dirty.makeEmpty();
    scene.traverseVisible(track);
    for (const [mesh, entry] of casters)
      if (entry.epoch !== epoch) {
        dirty.union(entry.box);
        casters.delete(mesh);
      }
  }
  // The probe already drew all casters into this same map. Record their
  // footprints now, before a first hit removes or moves any of them.
  if (shadow.map) changes();
  scene.onBeforeRender = (renderer) => {
    if (!renderer.shadowMap.needsUpdate) return;
    const target = shadow.map;
    if (!target) shadow.updateMatrices(sun);
    changes();
    if (!target || epoch === 1) return;
    const { width, height } = target;
    const x = Math.max(0, Math.floor(dirty.min.x * width) - 2),
      y = Math.max(0, Math.floor(dirty.min.y * height) - 2);
    const right = Math.min(width, Math.ceil(dirty.max.x * width) + 2),
      top = Math.min(height, Math.ceil(dirty.max.y * height) + 2);
    if (right <= x || top <= y) {
      renderer.shadowMap.needsUpdate = false;
      sight?.cullSurfaces(false);
      return;
    }
    if ((right - x) * (top - y) > 0.6 * width * height) return;
    partial = target.scissorTest = true;
    target.scissor.set(x, y, right - x, top - y);
    // shadow.matrix maps to [0,1]. Include a texel of guard band around
    // the scissor and transform the result back to clip space.
    const w = right - x + 2,
      h = top - y + 2;
    crop
      .set(
        (2 * width) / w,
        0,
        0,
        -(right + x) / w,
        0,
        (2 * height) / h,
        0,
        -(top + y) / h,
        0,
        0,
        2,
        -1,
        0,
        0,
        0,
        1,
      )
      .multiply(shadow.matrix);
    for (const [mesh, { box }] of casters) {
      if (
        box.max.x * width < x ||
        box.min.x * width > right ||
        box.max.y * height < y ||
        box.min.y * height > top
      ) {
        mesh.castShadow = false;
        skipped.push(mesh);
      }
    }
    // The light needs only the remaining casters. Everything outside its
    // dirty rectangle can now be culled for the eye, even during a fracture.
    sight?.cullSurfaces(true);
  };
  scene.onAfterRender = () => {
    if (!partial) return;
    for (const mesh of skipped) mesh.castShadow = true;
    skipped.length = 0;
    partial = shadow.map.scissorTest = false;
  };
  // A restored context has no shadow texels, even for unchanged casters.
  return () => {
    casters.clear();
    epoch = 0;
  };
}

export function apartmentLight(model, box) {
  // The stair is lit from the opposite side. Keep the fine visibility grid
  // inside the three original bays instead of growing it into exterior space.
  const field = windowField([box[0], Math.min(box[1], 2.2), box[2], box[3], Math.min(box[4], 2.74)]),
    dayExposure = { value: 0 };
  RectAreaLightUniformsLib.init();
  const sky = new T.HemisphereLight(new T.Color(0.65, 0.81, 1), new T.Color(0.61, 0.48, 0.35), 0.59);
  const sun = new T.DirectionalLight(new T.Color(1, 0.727, 0.482), 158 * exposure * 1.13);
  sun.userData.daylight = field.uniform;
  sun.target.position.set(0, 0.55, 2.1);
  sun.position.set(-11, 3.96, -1.42);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 2048);
  Object.assign(sun.shadow.camera, { left: -7.8, right: 7.8, top: 3.6, bottom: -3.6, near: 4, far: 19 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.000065;
  sun.shadow.normalBias = 0.0016;
  sun.shadow.radius = Math.tan(T.MathUtils.degToRad(1.75 / 2));
  model.add(sky, sun, sun.target);

  // Scene coordinates use centimetres (X,Y,Z) -> metres (Y,Z,-X), linear tints
  // and total lumens. Keep the three independently occluded bays first.
  function panel(x, y, z, dx, dy, dz, w, h, flux, tint) {
    const emitter = new T.RectAreaLight(new T.Color(...tint), 1, w, h);
    emitter.power = flux * exposure;
    emitter.position.set(x, y, z);
    emitter.lookAt(x + dx, y + dy, z + dz);
    model.add(emitter);
  }
  bays.forEach((z, i) => panel(-2.11, height, z, 1, -0.39, 0.16, 1.85, 1.51, skylight[i], [0.535, 0.735, 1]));
  panel(1.19, 2.62, 7.76, 0.23, -1, -0.05, 0.83, 0.74, 644, [0.8, 0.905, 1]);
  bays.forEach((z, i) => panel(1.1, 0.56, z, -0.52, 1, 0.53, 1.89, 1.62, i === 0 ? 56 : 32, [1, 0.78, 0.64]));
  panel(1.25, 2.49, -0.32, -0.68, -0.9, -0.35, 2.6, 1.82, 72, [0.83, 0.91, 1]);
  if (box[1] > 2.4) {
    panel(3.12, 2.35, 5.05, -0.14, -1, 0.23, 0.54, 0.38, 246, [1, 0.71, 0.45]);
    panel(8.46, 3.04, 4.39, -1, -0.58, -0.085, 1.65, 1.78, 1850, [0.73, 0.865, 1]);
    panel(9.66, 4.01, 5.03, -1, -0.75, -0.245, 0.11, 0.14, 4660, [1, 0.79, 0.52]);
  }

  const sunProjection = { value: sun.shadow.matrix };
  function shade(shader) {
    Object.assign(shader.uniforms, field.uniform, { dayExposure, sunProjection });
    shader.fragmentShader = `uniform mat4 sunProjection;
      uniform highp sampler3D dayField;
      uniform vec3 dayOrigin,daySize;
      uniform float dayExposure;
      ${shader.fragmentShader
        .replace(
          '#include <shadowmap_pars_fragment>',
          `#include <shadowmap_pars_fragment>\n${sunShader}\n${panels}`,
        )
        .replace('#include <lights_fragment_begin>', incoming)
        .replace('#include <lights_fragment_end>', reflected)
        .replace('#include <opaque_fragment>', finish)}`;
  }
  let invalidateSun;
  function resizeSun(width) {
    const shadow = sun.shadow;
    if (shadow.mapSize.x === width) return false;
    shadow.mapSize.set(width, width / 2);
    shadow.map?.setSize(width, width / 2);
    invalidateSun?.();
    return true;
  }
  function prepare(renderer, scene) {
    dayExposure.value = 0;
    invalidateSun?.();
    prepareProbe(renderer, scene);
  }
  function reflect(mirror) {
    return (renderer, scene, camera, parts, sight) => {
      if (!dayExposure.value) {
        // A paced first launch already replaced the blank probe. Cached
        // launches and context restoration take the synchronous path.
        if (scene.environment.isDataTexture) captureApartment(renderer, scene).next();
        invalidateSun ??= cacheSun(scene, sun, sight);
      }
      // Never meter a bright pixel or the reflected eye. The viewer's crossing
      // of each partition changes exposure equally in both passes.
      const z = camera.position.z;
      const bedroom = 1 - T.MathUtils.smoothstep(z, 0.33, 1.53);
      const kitchen = T.MathUtils.smoothstep(z, 4.08, 5.6);
      const hall = T.MathUtils.smoothstep(camera.position.x, 2.15, 2.85);
      dayExposure.value = 2 ** T.MathUtils.lerp(-0.18 * bedroom - 0.3 * kitchen, 0.08, hall);
      return mirror?.render(renderer, scene, camera, parts, sight);
    };
  }
  return { prepare, shade, update: field.update, reflect, resizeSun, capture: captureApartment };
}
