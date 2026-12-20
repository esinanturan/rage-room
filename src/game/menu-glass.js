// Each lens has its own local coordinates (CSS pixels, +y down). They share
// a plate, a clock and a canvas, including when the pieces cross in flight.
const vertex = `#version 300 es
layout(location=0) in vec2 position;
layout(location=1) in vec2 pivot;
layout(location=2) in vec3 edges;
layout(location=3) in vec2 seed;
uniform vec2 viewport,origin,hit;
uniform float time;
out vec2 local,screen;
out vec3 bary;
flat out vec3 normal;
flat out float turn;
void main(){
  local=position;
  bary=edges;
  vec2 ray=pivot-hit;
  float t=max(time-.078-length(ray)*.00014,0.);
  float spin=t*(7.+seed.y*21.);
  float a=6.283*seed.x;
  vec2 axis=vec2(cos(a),sin(a));
  vec2 side=vec2(-axis.y,axis.x);
  vec2 v=position-pivot;
  vec2 folded=v+side*dot(v,side)*(cos(spin)-1.);
  turn=t*(seed.x-.5)*19.;
  mat2 rot=mat2(cos(turn),sin(turn),-sin(turn),cos(turn));
  normal=vec3(rot*side*sin(spin),cos(spin));
  vec2 speed=ray/max(length(ray),1.)*(125.+seed.y*230.)+axis*155.;
  screen=pivot+rot*folded*(1.+t*(seed.y-.3))+speed*t+vec2(0.,t*(1540.*t-238.));
  gl_Position=vec4((screen+origin)*vec2(2.,-2.)/viewport,0.,1.);
}`;

const fragment = `#version 300 es
precision highp float;
uniform sampler2D room,letters,label;
uniform vec2 halfSize,origin,hit;
uniform float time,density,field;
uniform bool title;
in vec2 local,screen;
in vec3 bary;
flat in vec3 normal;
flat in float turn;
out vec4 pixel;
const vec3 cold=vec3(.60,.93,1.);
const vec3 lime=vec3(.68,1.,.08);
float peak(float x){return exp(-x*x);}
// A gradient across the mask at two different scales picks out the narrow
// polished rim and the rounded shoulder, including inside the counters.
float maskAt(vec2 uv,float level){
  if(any(greaterThan(abs(uv-.5),vec2(.5))))return 0.;
  return textureLod(letters,uv,level).a;
}
vec2 slope(vec2 uv,float radius){
  vec2 s=.5*radius/halfSize;
  float level=log2(max(s.x*float(textureSize(letters,0).x)*1.3,1.));
  return vec2(maskAt(uv-vec2(s.x,0.),level)-maskAt(uv+vec2(s.x,0.),level),
              maskAt(uv-vec2(0.,s.y),level)-maskAt(uv+vec2(0.,s.y),level));
}
void main(){
  vec2 p=local/halfSize;
  vec2 st=.5+.5*p;
  vec3 widths=bary/max(fwidth(bary),vec3(.00001))/density;
  float seam=min(widths.x,min(widths.y,widths.z));
  float d,alpha;
  vec2 n;
  if(title){
    alpha=smoothstep(.16,.88,texture(letters,st).a);
    if(alpha<=0.)discard;
    vec2 lip=slope(st,1.65),wall=slope(st,6.8);
    vec2 gradient=lip+.85*wall;
    n=gradient/max(.55,length(gradient));
    d=1.98*(1.-smoothstep(.04,.92,length(lip)))+9.*(1.-smoothstep(.03,.91,length(wall)));
  }else{
    float r=halfSize.y;
    vec2 q=local-vec2(clamp(local.x,r-halfSize.x,halfSize.x-r),0.);
    d=r-length(q);
    if(d<0.)discard;
    alpha=smoothstep(0.,1.1/density,d);
    n=q/max(length(q),.1);
  }
  // Offset into the same cover-cropped frame that sits behind the block.
  float bevel=exp(-.24*d);
  float shoulder=exp(-.085*d);
  float free=smoothstep(.06,.20,time);
  vec2 bend=n*(24.*shoulder-50.*bevel);
  vec2 sampleAt=origin+local*.81+bend+normal.xy*53.+(screen-local)*.38;
  vec2 uv=.5+sampleAt/field;
  vec2 split=(n*shoulder+normal.xy)*(title?4.5:2.4)/field;
  vec3 scene=vec3(texture(room,uv+split).r,texture(room,uv).g,texture(room,uv-split).b);
  float flank=pow(abs(p.x),3.);
  vec3 colour=scene*(.37+.47*shoulder+.27*flank+.31*free)+vec3(.015,.029,.022);
  colour+=vec3(.75,.89,.85)*(.05+.10*flank)*peak((p.y+.67+.15*p.x)*2.8);
  colour+=lime*(.025+.105*shoulder)*(.55+.45*n.y);
  if(title){
    float facet=p.y+.38*p.x;
    colour+=mix(vec3(.18,.14,.26),vec3(.18,.30,.33),smoothstep(-.6,.3,facet));
    colour+=vec3(.76,.94,1.)*(.31*peak((facet+.59)*4.)+.19*peak((facet-.51)*7.));
    colour+=mix(vec3(1.,.42,.72),cold,.5-.5*n.x)*.28*bevel;
  }

  // Broad softbox, narrow reflected strip, then the bright polished edge.
  float key=dot(n,vec2(-.72,-.69));
  float top=peak((p.x+.49)*1.8);
  float foot=peak((p.x-.56)*2.1);
  float light=.13+.54*key*key+.49*mix(top,foot,.5+.5*n.y);
  colour+=vec3(.91,.99,1.)*light*(.88*peak((d-.78)*1.28)+.14*shoulder);
  colour*=1.-.42*peak((d-2.4)*.94);
  colour+=mix(cold,lime,.5+.45*n.y)*peak((d-4.1)*.59)*(.08+.28*light);
  colour+=vec3(1.,.98,.91)*.34*peak((d-6.)*.29)*top*max(-n.y,0.);

  if(time>=0.){
    float distanceToHit=length(local-hit);
    float crack=smoothstep(0.,.023,time-distanceToHit*.00014);
    float flash=peak((time-.043)*27.)*exp(-distanceToHit*.028);
    float glint=pow(abs(dot(normal,vec3(-.52,-.48,.704))),14.);
    vec3 silver=mix(cold,vec3(1.),.57+.38*cos(turn*3.));
    float catchLight=.54+.44*cos(local.x*.085+local.y*.14+turn*5.);
    colour*=1.-crack*.68*peak((seam-.92)*1.6);
    colour+=silver*(crack*peak(seam*1.85)*catchLight+flash+glint*.89*free);
    colour+=free*(.08*cold+.21*lime*peak(normal.z*4.));
    if(!title){
      vec4 ink=texture(label,st);
      colour=mix(colour,ink.rgb,ink.a*(1.-crack*.65*peak((seam-.9)*1.5)));
    }
  }
  alpha*=1.-smoothstep(.45,.67,time);
  pixel=vec4(min(colour,vec3(1.))*alpha,alpha);
}`;

// A fan of radial fractures crossed by irregular stress rings. Neighbours
// share the same cut points. A constant barycentric coordinate hides the
// diagonal used to draw a four-sided shard as two triangles.
function mesh(data, w, h, hit, title) {
  function piece(a, b, c, d) {
    const x = (a[0] + b[0] + c[0] + (d ? d[0] : 0)) / (d ? 4 : 3);
    const y = (a[1] + b[1] + c[1] + (d ? d[1] : 0)) / (d ? 4 : 3);
    const sx = Math.random(),
      sy = Math.random();
    const point = (v, i, j, k) => data.push(v[0], v[1], x, y, i, j, k, sx, sy);
    point(a, 1, d ? 1 : 0, 0);
    point(b, 0, 1, 0);
    point(c, 0, d ? 1 : 0, 1);
    if (d) {
      point(c, 1, 1, 0);
      point(d, 0, 1, 0);
      point(a, 0, 1, 1);
    }
  }
  if (!hit) {
    piece([-w, -h], [w, -h], [w, h], [-w, h]);
  } else {
    const rays = [];
    function edge(x, y, dx, dy, count) {
      for (let i = 0; i < count; i++) {
        const f = (i + (i ? Math.random() * 0.6 : 0)) / count;
        const vx = x + dx * f - hit[0],
          vy = y + dy * f - hit[1];
        rays.push(
          [0.065, 0.19, 0.42, 0.71, 1].map((k) => {
            const u = k === 1 ? 1 : k * (0.82 + Math.random() * 0.36);
            return [hit[0] + vx * u, hit[1] + vy * u];
          }),
        );
      }
    }
    const across = title ? 14 : 7,
      down = title ? 11 : 3;
    edge(-w, -h, 2 * w, 0, across);
    edge(w, -h, 0, 2 * h, down);
    edge(w, h, -2 * w, 0, across);
    edge(-w, h, 0, -2 * h, down);
    rays.forEach((ray, i) => {
      const next = rays[(i + 1) % rays.length];
      piece(hit, ray[0], next[0]);
      for (let j = 1; j < ray.length; j++) {
        const a = ray[j - 1],
          b = ray[j],
          c = next[j],
          d = next[j - 1];
        if (Math.random() < 0.31) {
          piece(a, b, c);
          piece(c, d, a);
        } else piece(a, b, c, d);
      }
    });
  }
}

// Bake the actual icon and label only for the break. At rest they remain
// native HTML; in flight each triangle retains its own part of the ink.
function paintLabel(button) {
  const canvas = document.createElement('canvas'),
    ctx = canvas.getContext('2d');
  const icon = button.querySelector('svg'),
    text = button.querySelector('span');
  const box = button.getBoundingClientRect(),
    a = icon.getBoundingClientRect(),
    b = text.getBoundingClientRect();
  const style = getComputedStyle(text);
  canvas.width = box.width * 2;
  canvas.height = box.height * 2;
  ctx.scale(2, 2);
  ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  ctx.letterSpacing = style.letterSpacing;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = style.color;
  ctx.fillText(text.textContent, b.left - box.left, box.height / 2);
  ctx.translate(a.left - box.left, a.top - box.top);
  ctx.scale(a.width / icon.viewBox.baseVal.width, a.height / icon.viewBox.baseVal.height);
  ctx.fillStyle = getComputedStyle(icon).color;
  ctx.fill(new Path2D(icon.querySelector('path').getAttribute('d')));
  return canvas;
}

// No context, or Play pressed before either image arrived: clip copies of
// the CSS lenses. Never hold the original control for a decode or a shader.
function splitCSS(block, button) {
  const parent = block.getBoundingClientRect(),
    splinters = [];
  for (const node of [block.querySelector('h1'), button]) {
    const box = node.getBoundingClientRect(),
      title = node !== button;
    const cols = title ? 4 : 3,
      rows = title ? 3 : 1;
    const lens = document.createElement(title ? 'h1' : 'div');
    if (title) lens.style.cssText = node.style.cssText;
    else lens.className = 'play-lens';
    for (const child of node.children) lens.append(child.cloneNode(true));
    for (let i = 0; i < cols * rows; i++) {
      const x = ((i % cols) * 100) / cols,
        y = (Math.floor(i / cols) * 100) / rows;
      const right = x + 100 / cols,
        bottom = y + 100 / rows;
      for (const half of [0, 1]) {
        const shard = document.createElement('div');
        shard.className = 'splinter';
        shard.setAttribute('aria-hidden', 'true');
        const point = half ? `${x}% ${bottom}%` : `${right}% ${y}%`;
        Object.assign(shard.style, {
          left: `${box.left - parent.left}px`,
          top: `${box.top - parent.top}px`,
          clipPath: `polygon(${x}% ${y}%,${point},${right}% ${bottom}%)`,
          transformOrigin: `${(x + right) / 2}% ${(y + bottom) / 2}%`,
        });
        shard.append(lens.cloneNode(true));
        block.append(shard);
        const dx = (x + right - 100) * 1.7 + Math.random() * 100 - 50,
          spin = Math.random() * 320 - 160;
        shard.animate(
          [
            { transform: 'none' },
            { offset: 0.38, transform: `translate(${dx * 0.4}px,-30px) rotate(${spin * 0.35}deg)` },
            { transform: `translate(${dx}px,310px) rotate(${spin}deg)`, opacity: 0 },
          ],
          { duration: 650, fill: 'forwards' },
        );
        splinters.push(shard);
      }
    }
  }
  return new Promise((resolve) =>
    setTimeout(() => {
      for (const shard of splinters) shard.remove();
      resolve();
    }, 680),
  );
}

export function createMenuGlass(button, video, poster) {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { antialias: true, depth: false });
  const block = button.parentElement,
    letters = block.querySelector('h1 img');
  const fallback = { shatter: () => splitCSS(block, button), dispose() {} };
  if (!gl) return fallback;
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return fallback;
  }
  gl.useProgram(program);
  const uniform = (name) => gl.getUniformLocation(program, name);
  const time = uniform('time'),
    buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  for (const [index, size, offset] of [
    [0, 2, 0],
    [1, 2, 2],
    [2, 3, 4],
    [3, 2, 7],
  ]) {
    gl.enableVertexAttribArray(index);
    gl.vertexAttribPointer(index, size, gl.FLOAT, false, 36, offset * 4);
  }

  // The two lenses use a single square crop of the movie, not the whole
  // frame. The lettering's mip chain and the ink are uploaded only once.
  const crop = document.createElement('canvas');
  crop.width = crop.height = 640;
  const ctx = crop.getContext('2d', { alpha: false });
  function texture(unit, name, wrap) {
    const image = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, image);
    gl.uniform1i(uniform(name), unit);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    for (const axis of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, axis, wrap);
    return image;
  }
  const mask = texture(1, 'letters', gl.CLAMP_TO_EDGE);
  const ink = texture(2, 'label', gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  const room = texture(0, 'room', gl.MIRRORED_REPEAT);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, crop.width, crop.height);
  canvas.setAttribute('aria-hidden', 'true');
  block.append(canvas);
  const title = uniform('title'),
    origin = uniform('origin'),
    halfSize = uniform('halfSize'),
    impact = uniform('hit');
  const panels = [
    { node: letters, title: true },
    { node: button, title: false },
  ];
  let movie = 0,
    frame = 0,
    timeout = 0,
    last = -Infinity,
    ready = false,
    disposed = false;
  let width, height, field, hit, start, done, resolve;
  const events = new AbortController();
  const observer = new ResizeObserver(resize);

  function resize() {
    if (disposed || hit) return;
    const box = block.getBoundingClientRect();
    width = box.width;
    height = box.height;
    if (!width || !height) return;
    field = Math.max(width, height) + 144;
    for (const panel of panels) {
      const rect = panel.node.getBoundingClientRect();
      panel.w = rect.width / 2;
      panel.h = rect.height / 2;
      panel.y = rect.top - box.top + panel.h - height / 2;
    }
    layout();
    last = -Infinity;
    update();
  }

  function layout() {
    const x = hit ? Math.min(220, Math.max(0, (innerWidth - width) / 2)) : 0;
    const y = hit ? Math.min(310, Math.max(0, (innerHeight - height) / 2)) : 0;
    const cw = width + 2 * x,
      ch = height + 2 * y;
    const density = Math.min(devicePixelRatio, hit ? 1.25 : 2, 1280 / Math.max(cw, ch));
    Object.assign(canvas.style, { left: `${-x}px`, top: `${-y}px`, width: `${cw}px`, height: `${ch}px` });
    canvas.width = Math.round(cw * density);
    canvas.height = Math.round(ch * density);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(uniform('viewport'), cw, ch);
    gl.uniform1f(uniform('density'), density);
    gl.uniform1f(uniform('field'), field);
    const vertices = [];
    for (const panel of panels) {
      const { w, h, title } = panel;
      panel.hit = hit && (title ? [w * hit[0] * 0.5, h * 0.36] : [w * hit[0], h * hit[1]]);
      panel.first = vertices.length / 9;
      mesh(vertices, w, h, panel.hit, title);
      panel.count = vertices.length / 9 - panel.first;
    }
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.STATIC_DRAW);
  }

  function update() {
    const now = performance.now();
    if (disposed || hit || !field || now - last < 1000 / 30) return;
    // WebP headers expose dimensions before the one-shot texture upload is safe.
    if (!ready && (!letters.complete || !letters.naturalWidth)) return;
    const live = video.readyState >= 2 && video.videoWidth > 0;
    if (!live && !poster.complete) return;
    const sw = live ? video.videoWidth : poster.naturalWidth,
      sh = live ? video.videoHeight : poster.naturalHeight;
    if (sw && sh) {
      const scale = (Math.max(innerWidth / sw, innerHeight / sh) * crop.width) / field;
      ctx.drawImage(
        live ? video : poster,
        (crop.width - sw * scale) / 2,
        (crop.height - sh * scale) / 2,
        sw * scale,
        sh * scale,
      );
      try {
        if (!ready) {
          gl.activeTexture(gl.TEXTURE1);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, letters);
          gl.generateMipmap(gl.TEXTURE_2D);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
          gl.activeTexture(gl.TEXTURE0);
        }
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, crop);
      } catch (error) {
        if (error.name !== 'SecurityError') throw error;
        dispose();
        return;
      }
      last = now;
      if (!ready) {
        ready = true;
        block.classList.add('optical');
      }
    }
    if (ready && !hit) render();
  }

  function render() {
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(time, hit ? (performance.now() - start) * 0.001 : -1);
    for (const panel of panels) {
      gl.uniform1i(title, panel.title);
      gl.uniform2f(origin, 0, panel.y);
      gl.uniform2f(halfSize, panel.w, panel.h);
      if (hit) gl.uniform2fv(impact, panel.hit);
      gl.drawArrays(gl.TRIANGLES, panel.first, panel.count);
    }
    if (hit) frame = requestAnimationFrame(render);
  }

  function movieFrame() {
    if (disposed) return;
    movie = video.requestVideoFrameCallback(movieFrame);
    update();
  }
  function stop() {
    cancelAnimationFrame(frame);
    video.cancelVideoFrameCallback?.(movie);
    clearTimeout(timeout);
    events.abort();
    observer.disconnect();
    canvas.hidden = true;
    resolve?.();
  }
  function shatter(event) {
    if (done) return done;
    if (!ready || disposed) {
      dispose();
      return fallback.shatter();
    }
    const rect = button.getBoundingClientRect();
    const clamp = (v) => Math.max(-0.99, Math.min(0.99, v));
    const keyboard = event?.detail === 0 && !event.pointerType;
    hit =
      !keyboard && Number.isFinite(event?.clientX)
        ? [
            clamp(((event.clientX - rect.left) * 2) / rect.width - 1),
            clamp(((event.clientY - rect.top) * 2) / rect.height - 1),
          ]
        : [0, 0];
    const label = paintLabel(button);
    gl.activeTexture(gl.TEXTURE2);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, label);
    done = new Promise((r) => {
      resolve = r;
    });
    start = performance.now();
    timeout = setTimeout(stop, 680);
    layout();
    render();
    return done;
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    stop();
    block.classList.remove('optical');
    canvas.remove();
    crop.width = crop.height = 0;
    gl.deleteTexture(mask);
    gl.deleteTexture(ink);
    gl.deleteTexture(room);
    gl.deleteBuffer(buffer);
    gl.deleteProgram(program);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
  const options = { signal: events.signal };
  window.addEventListener('resize', resize, options);
  poster.addEventListener('load', update, options);
  letters.addEventListener('load', update, options);
  video.addEventListener('loadeddata', update, options);
  canvas.addEventListener('webglcontextlost', dispose, options);
  if (video.requestVideoFrameCallback) movie = video.requestVideoFrameCallback(movieFrame);
  else video.addEventListener('timeupdate', update, options);
  observer.observe(block);
  return { shatter, dispose };
}
