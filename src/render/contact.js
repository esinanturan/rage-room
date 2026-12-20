import * as T from 'three';

// Reconstruct view-space distances from the existing depth buffer. The hand, HUD and
// original photo are drawn directly to the canvas and never cast screen-space shadows.
const depth = `
  uniform sampler2D zBuffer;
  uniform vec2 clipRange, resolution;
  uniform float focal;
  float distanceAt(vec2 pixel){
    float z=texture2D(zBuffer,pixel/resolution).x;
    return clipRange.x*clipRange.y/mix(clipRange.y,clipRange.x,z);
  }
`;
const horizon = `
  #ifdef APARTMENT
    uniform vec4 worldX;
    const float radiusMetres=.28,falloff=.28*.28;
    uniform sampler2D picture,glow;
    vec3 scatterAt(vec2 uv){
      vec3 sum=vec3(0.);
      for(int j=0;j<8;j++){
        float a=float(j)*2.39996323;
        vec2 offset=vec2(cos(a),sin(a))*(.006+.0029*float(j));
        sum+=texture2D(glow,uv+offset*vec2(resolution.y/resolution.x,1.)).rgb;
      }
      return sum*.014;
    }
    // Short view-space trace. The environmental reflection stays in place
    // on a miss. Reject foreground silhouettes that never crossed the ray.
    vec4 localReflection(vec3 p,vec3 n,float strength){
      vec3 ray=reflect(normalize(p),n);
      float t=max(.009,-p.z*3./focal);
      float last=0.;
      for(int i=0;i<9;i++){
        vec3 q=p+ray*t;
        if(q.z>=-clipRange.x||t>.78)break;
        vec2 pixel=.5*resolution+focal*q.xy/-q.z;
        vec2 uv=pixel/resolution;
        vec2 margin=min(uv,1.-uv);
        float border=min(margin.x,margin.y);
        if(border<=0.)break;
        float gap=-q.z-distanceAt(pixel);
        if(gap>0.){
          if(last==0.||gap>.012+.46*t)break;
          // Refine the first crossing, not a later wall behind the object.
          float hi=t,lo=last;
          for(int j=0;j<3;j++){
            float mid=.5*(lo+hi);
            vec3 m=p+mid*ray;
            vec2 probe=.5*resolution+focal*m.xy/-m.z;
            if(-m.z>distanceAt(probe))hi=mid;else lo=mid;
          }
          q=p+hi*ray;
          pixel=.5*resolution+focal*q.xy/-q.z;
          float error=abs(-q.z-distanceAt(pixel));
          float valid=(1.-smoothstep(.004,.017+.043*hi,error))*smoothstep(0.,.085,border);
          valid*=1.-smoothstep(.21,.62,hi);
          // The footprint widens with travel. Keep both taps on the hit
          // surface near contact, and soften distant reflected edges.
          vec2 spread=vec2(.67,.42)*min(5.,hi*focal*.021/-q.z);
          vec3 reflected=.5*(textureLod(picture,(pixel-spread)/resolution,0.).rgb+
                             textureLod(picture,(pixel+spread)/resolution,0.).rgb);
          return vec4(reflected,strength*valid);
        }
        last=t;t=t*1.58+.004;
      }
      return vec4(0.);
    }
  #else
    const float radiusMetres=.36,falloff=.16;
  #endif
  vec3 pointAt(vec2 pixel){return vec3((pixel-.5*resolution)/focal,-1.)*distanceAt(pixel);}
  vec3 tangent(vec2 pixel,vec3 p,vec2 stepSize){
    vec3 a=p-pointAt(pixel-stepSize),b=pointAt(pixel+stepSize)-p;
    return abs(a.z)<abs(b.z)?a:b;
  }
  void main(){
    vec2 pixel=gl_FragCoord.xy*2.-.5;
    vec3 p=pointAt(pixel);
    #ifdef APARTMENT
      // Gather the soft glow here rather than repeating eight lookups at
      // every full-size pixel. Nothing outside the window casts contact AO.
      vec2 uv=pixel/resolution;
      vec4 base=texture2D(picture,uv);
      vec3 incoming=(1.-base.rgb)*scatterAt(uv);
      if(dot(worldX,vec4(p,1.)) < -2.42 || -p.z>=32.){
        gl_FragColor=vec4(sqrt(incoming),0.);
        return;
      }
    #endif
    // At a silhouette use the neighbour on this surface, not the far wall behind it.
    vec3 dx=tangent(pixel,p,vec2(1.,0.)),dy=tangent(pixel,p,vec2(0.,1.));
    vec3 n=normalize(cross(dx,dy));
    float radius=clamp(radiusMetres*focal/-p.z,9.,94.);
    float angle=1.047198*fract(52.982*fract(dot(pixel,vec2(.06711,.005837))));
    vec2 dir=vec2(cos(angle),sin(angle));
    float obscured=0.;
    #ifdef APARTMENT
      vec3 bounce=vec3(0.);
      const int taps=4;
    #else
      const int taps=3;
    #endif
    for(int i=0;i<6;i++){
      float peak=0.;
      vec2 source=pixel;
      for(int j=0;j<taps;j++){
        // Keep a sample between the contact and the broad penumbra. A
        // chair foot can disappear in the old 2-to-26 pixel gap.
        float run=j==0?2.:j==taps-1?radius*.82:j==1&&taps==4?max(3.,radius*.086):max(4.,radius*.28);
        vec2 q=pixel+round(dir*run);
        if(any(lessThan(q,vec2(.5)))||any(greaterThanEqual(q,resolution)))continue;
        vec3 delta=pointAt(q)-p;
        float r2=dot(delta,delta);
        float h=max(0.,dot(n,delta)*inversesqrt(r2+.000003)-.072);
        float horizon=h*max(0.,1.-r2/falloff);
        if(horizon>peak){peak=horizon;source=q;}
      }
      #ifdef APARTMENT
        // Only the visible blocker in a sector can return light. Integrate
        // it once, even when several steps touched the same coloured face.
        if(peak>.01)bounce+=peak*textureLod(picture,source/resolution,0.).rgb;
      #endif
      obscured+=peak;
      dir=mat2(.5,.8660254,-.8660254,.5)*dir;
    }
    #ifdef APARTMENT
      // Modulate the diffuse return by the receiving surface. A square
      // root here bleaches saturated glazes and lifts near-black contacts.
      float shade=min(.76,obscured*.294);
      incoming+=.19*base.rgb*bounce;
      if(base.a<.98){
        vec4 hit=localReflection(p,n,1.-base.a);
        incoming+=hit.rgb*hit.a;
        shade+=hit.a*(1.-shade);
      }
      // Square root preserves small coloured returns in an RGBA8 target.
      gl_FragColor=vec4(sqrt(incoming),shade);
    #else
      float z=floor(-p.z*2048.+.5);
      gl_FragColor=vec4(obscured/6.,floor(z/256.)/255.,mod(z,256.)/255.,1.);
    #endif
  }`;
// Resolve a soft highlight image at 1/8 size. Threshold before averaging so
// small glints don't disappear and diffuse walls don't illuminate their edges.
const highlights = `
  uniform sampler2D picture;
  void main(){
    vec3 flare=vec3(0.);
    for(int y=0;y<4;y++)for(int x=0;x<4;x++){
      vec2 stepUV=vec2(float(x),float(y))*2.-3.;
      vec3 c=texture2D(picture,(gl_FragCoord.xy*8.+stepUV)/resolution).rgb;
      flare+=c*smoothstep(.49,.88,dot(c,vec3(.2126,.7152,.0722)));
    }
    gl_FragColor=vec4(flare/16.,1.);
  }`;
const composite = `
  uniform sampler2D picture, contacts;
  #ifdef APARTMENT
    uniform vec3 shutter;
    uniform bool travelling;
  #endif
  void main(){
    vec2 pixel=gl_FragCoord.xy;
    float z=distanceAt(pixel);
    float sum=0.,weight=0.;
    vec3 incoming=vec3(0.);
    float tolerance=1./(.012+.018*z);
    #ifdef APARTMENT
      // Four depth-weighted taps around the output pixel. Mask cell i was
      // traced from the full-size depth texel 2*i, not the block centre.
      vec2 grid=(pixel-.5)*.5;
      vec2 cell=floor(grid);
      for(int y=0;y<2;y++)for(int x=0;x<2;x++){
        vec2 q=cell+vec2(float(x),float(y));
        vec4 sampleData=texture2D(contacts,(q*2.+1.)/resolution);
        float neighbour=distanceAt(q*2.+.5);
        vec2 kernel=1.-.82*abs(q-grid);
        float spatial=kernel.x*kernel.y;
    #else
      vec2 cell=floor(pixel*.5);
      for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){
        vec2 q=cell+vec2(float(x),float(y));
        vec4 sampleData=texture2D(contacts,(q*2.+1.)/resolution);
        float neighbour=dot(sampleData.gb,vec2(256.,1.))*(255./2048.);
        vec2 offset=q*2.+.5-pixel;
        float spatial=max(0.,1.-.079*dot(offset,offset));
    #endif
      float separation=(neighbour-z)*tolerance;
      float w=spatial/(1.+separation*separation);
      weight+=w;
      #ifdef APARTMENT
        sum+=sampleData.a*w;
        incoming+=sampleData.rgb*sampleData.rgb*w;
      #else
        sum+=sampleData.r*w;
      #endif
    }
    float scale=1./max(.15,weight);
    vec2 uv=pixel/resolution;
    vec3 lit=texture2D(picture,uv).rgb;
    #ifdef APARTMENT
      // Reproject a short shutter interval using the existing eye-space depth.
      // Keep the point of aim crisp. At a silhouette only sample its own layer.
      if(travelling){
        vec2 flow=(focal*shutter.xy+(pixel-.5*resolution)*shutter.z)/max(z,.15);
        float strength=dot(flow,flow);
        float blend=smoothstep(.04,2.1,strength)*smoothstep(.001,.036,dot(uv-.5,uv-.5));
        if(blend>0.){
          vec2 offset=flow*min(.54,3.7*inversesqrt(max(.001,strength)));
          vec2 jump=abs(vec2(distanceAt(pixel+offset),distanceAt(pixel-offset))-z);
          vec2 w=(1.-smoothstep(vec2(.025+.035*z),vec2(.08+.08*z),jump))*(.27*blend);
          vec3 a=texture2D(picture,(pixel+offset)/resolution).rgb;
          vec3 b=texture2D(picture,(pixel-offset)/resolution).rgb;
          lit+=(a-lit)*w.x+(b-lit)*w.y;
        }
      }
      lit+=scale*(incoming-lit*sum*vec3(.95,.99,1.));
      vec2 radius=(uv-.5)*vec2(1.42,1.14);
      lit*=1.-.34*dot(radius,radius);
    #else
      lit*=1.-min(.59,1.32*sum*scale)*vec3(.95,.99,1.);
    #endif
    gl_FragColor=vec4(lit,1.);
    #include <colorspace_fragment>
  }`;

// The smallest preset skips the screen-space passes, retaining the room's
// direct light, shadow map, material shading, mirror and colour conversion.
const direct = `
  uniform sampler2D picture;
  void main(){
    vec2 uv=gl_FragCoord.xy/resolution;
    vec2 radius=(uv-.5)*vec2(1.42,1.14);
    gl_FragColor=vec4(texture2D(picture,uv).rgb*(1.-.34*dot(radius,radius)),1.);
    #include <colorspace_fragment>
  }`;

export function contactLighting(renderer, camera, quality, apartment = false) {
  const { width, height, samples } = quality;
  const zBuffer = new T.DepthTexture(width, height, T.UnsignedIntType);
  const frame = new T.WebGLRenderTarget(width, height, {
    samples: Math.min(samples, renderer.capabilities.maxSamples),
    depthTexture: zBuffer,
    colorSpace: T.SRGBColorSpace,
  });
  const mask = new T.WebGLRenderTarget(width / 2, height / 2, {
    depthBuffer: false,
    minFilter: T.NearestFilter,
    magFilter: T.NearestFilter,
  });
  const uniforms = {
    picture: { value: frame.texture },
    contacts: { value: mask.texture },
    zBuffer: { value: zBuffer },
    resolution: { value: new T.Vector2(width, height) },
    clipRange: { value: new T.Vector2(camera.near, camera.far) },
    focal: { value: height * 0.5 * camera.projectionMatrix.elements[5] },
  };
  const glow = apartment ? new T.WebGLRenderTarget(width / 8, height / 8, { depthBuffer: false }) : null;
  if (apartment) {
    uniforms.shutter = { value: new T.Vector3() };
    uniforms.travelling = { value: false };
    uniforms.worldX = { value: new T.Vector4() };
    uniforms.glow = { value: glow.texture };
  }
  function pass(source) {
    return new T.ShaderMaterial({
      uniforms,
      defines: apartment ? { APARTMENT: 1 } : {},
      depthTest: false,
      depthWrite: false,
      vertexShader: 'void main(){gl_Position=vec4(position.xy,0.,1.);}',
      fragmentShader: depth + source,
    });
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const gather = pass(horizon),
    combine = pass(composite),
    triangle = new T.Mesh(geometry, gather);
  const bright = apartment ? pass(highlights) : null;
  const simple = apartment ? pass(direct) : null;
  let useContacts = !apartment || quality.contacts;
  function resize({ width, height, samples, contacts }) {
    frame.setSize(width, height);
    frame.samples = Math.min(samples, renderer.capabilities.maxSamples);
    mask.setSize(width / 2, height / 2);
    glow?.setSize(width / 8, height / 8);
    uniforms.resolution.value.set(width, height);
    uniforms.focal.value = height * 0.5 * camera.projectionMatrix.elements[5];
    useContacts = !apartment || contacts;
  }
  triangle.frustumCulled = false;
  // Redraw the cached scene below a moving foreground without gathering
  // contacts again when neither the eye nor the room has changed.
  function resolve() {
    renderer.setRenderTarget(null);
    triangle.material = useContacts ? combine : simple;
    renderer.render(triangle, camera);
  }
  function finish(travel) {
    if (!useContacts) return resolve();
    if (apartment) {
      const m = camera.matrixWorld.elements;
      uniforms.travelling.value = travel.lengthSq() > 0;
      if (uniforms.travelling.value) {
        // Project the horizontal path onto the camera's three basis vectors.
        const { x, z } = travel;
        uniforms.shutter.value.set(x * m[0] + z * m[2], x * m[4] + z * m[6], x * m[8] + z * m[10]);
      }
      uniforms.worldX.value.set(m[0], m[4], m[8], m[12]);
    }
    if (glow) {
      renderer.setRenderTarget(glow);
      triangle.material = bright;
      renderer.render(triangle, camera);
    }
    renderer.setRenderTarget(mask);
    triangle.material = gather;
    renderer.render(triangle, camera);
    resolve();
  }
  return { frame, finish, resolve, resize };
}
