// WebGL2 layer of the filter engine. All image coordinates have their origin at the top left, in textures too.
import { UV, TRIANGLES, LOOPS } from './face-topology.js';

const HEAD = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D u_frame;   // the picture so far
uniform sampler2D u_camera;  // the untouched camera picture
uniform sampler2D u_mask;    // refined person mask, use person()
uniform float u_hasMask;
uniform vec2 u_res;          // size in pixels
uniform vec2 u_texel;        // 1.0 / u_res
uniform float u_time;        // seconds since the filter started
uniform float u_detail;      // 0, 1 or 2
in vec2 v_uv;
out vec4 o_color;
#define PI 3.14159265359
float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
float person(vec2 uv) { return u_hasMask > 0.5 ? texture(u_mask, uv).r : 1.0; }
vec2 aspect(vec2 uv) { return (uv - 0.5) * u_res / min(u_res.x, u_res.y); }
float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
vec2 hash2(vec2 p) { vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); q += dot(q, q.yzx + 33.33); return fract((q.xx + q.yz) * q.zy); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * noise(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
vec3 hsv2rgb(vec3 c) { vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0); return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y); }
vec3 rgb2hsv(vec3 c) { vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0); vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r)); float d = q.x - min(q.w, q.y);
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + 1e-6)), d / (q.x + 1e-6), q.x); }
vec4 over(vec4 top, vec4 below) { return top + below * (1.0 - top.a); } // premultiplied
#line 1
`;
const QUAD_VS = `#version 300 es
out vec2 v_uv;
void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); v_uv = p; gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;
const COPY = 'vec4 effect(vec2 uv) { return texture(u_frame, uv); }';
const PRESENT = 'vec4 effect(vec2 uv) { return vec4(texture(u_frame, vec2(uv.x, 1.0 - uv.y)).rgb, 1.0); }';

// Joint bilateral upsampling: the coarse mask follows the edges of the camera picture.
const REFINE = `uniform sampler2D u_raw; uniform vec2 u_step;
vec4 effect(vec2 uv) {
  vec3 c = texture(u_camera, uv).rgb; float s = 0.0, w = 0.0;
  int r = u_detail > 1.5 ? 2 : 1;
  for (int y = -r; y <= r; y++) for (int x = -r; x <= r; x++) {
    vec2 o = vec2(x, y) * u_step; vec3 d = texture(u_camera, uv + o).rgb - c;
    float k = exp(-dot(d, d) * 60.0 - float(x * x + y * y) * 0.22);
    s += k * texture(u_raw, uv + o).r; w += k; }
  return vec4(smoothstep(0.38, 0.78, s / w)); }`;
const DOWN = `uniform sampler2D u_src; uniform float u_exclude;
vec4 effect(vec2 uv) { vec4 s = vec4(0.0);
  for (int y = 0; y < 2; y++) for (int x = 0; x < 2; x++) { vec2 p = uv + (vec2(x, y) - 0.5) * u_texel * 0.5;
    float a = u_exclude > 1.5 ? person(p) : u_exclude > 0.5 ? 1.0 - person(p) : 1.0; s += vec4(texture(u_src, p).rgb * a, a); }
  return max(s * 0.25, vec4(0.0)); }`;
const BLUR = `uniform sampler2D u_src; uniform vec2 u_dir; uniform float u_last;
vec4 effect(vec2 uv) { vec4 s = vec4(0.0); float w = 0.0;
  for (int i = -6; i <= 6; i++) { float k = exp(-float(i * i) / 12.0); s += k * texture(u_src, uv + u_dir * float(i)); w += k; }
  s /= w; return u_last > 0.5 ? vec4(s.rgb / max(s.a, 0.004), 1.0) : s; }`;
const WARP = `uniform vec4 u_a[16]; uniform vec4 u_b[16]; uniform int u_n;
vec4 effect(vec2 uv) { vec2 p = uv * u_res;
  for (int i = 0; i < u_n; i++) { vec2 r = p - u_a[i].xy; vec2 q = r / u_a[i].zw; float d = dot(q, q);
    if (d < 1.0) { float k = (1.0 - d) * (1.0 - d); float a = -u_b[i].w * k, c = cos(a), s = sin(a);
      r = mat2(c, s, -s, c) * r * mix(1.0, 1.0 / u_b[i].z, k); p = u_a[i].xy + r - u_b[i].xy * k; } }
  return texture(u_frame, p * u_texel); }`;
const LAYER = 'uniform sampler2D u_layer; vec4 effect(vec2 uv) { return vec4(over(texture(u_layer, uv), texture(u_frame, uv)).rgb, 1.0); }';

const DEPTH_GLSL = 'float depthOf(float z) { return clamp(-z / (2.0 * max(u_res.x, u_res.y)), -0.99, 0.99); }';
const FACE_VS = `#version 300 es
precision highp float; precision highp sampler2D;
layout(location=0) in vec3 a_pos; layout(location=1) in vec2 a_uv; layout(location=2) in vec3 a_nrm; layout(location=3) in vec2 a_src;
uniform vec2 u_res; uniform float u_push; uniform sampler2D u_camera; uniform vec2 u_probe[8];
out vec2 v_uv; out vec3 v_nrm; out vec2 v_src; flat out float v_level; ${DEPTH_GLSL}
void main() { v_uv = a_uv; v_nrm = a_nrm; v_src = a_src / u_res; float l = 0.0;
  for (int i = 0; i < 8; i++) l += dot(textureLod(u_camera, u_probe[i] / u_res, 0.0).rgb, vec3(0.299, 0.587, 0.114));
  v_level = max(l / 8.0, 0.04);
  gl_Position = vec4(a_pos.xy / u_res * 2.0 - 1.0, depthOf(a_pos.z - u_push), 1.0); }`;
const FACE_FS = `#version 300 es
precision highp float; precision highp sampler2D;
in vec2 v_uv; in vec3 v_nrm; in vec2 v_src; flat in float v_level; out vec4 o_color;
uniform sampler2D u_tex; uniform sampler2D u_camera; uniform vec2 u_res;
uniform float u_alpha; uniform float u_shade; uniform float u_feather; uniform float u_fromFrame; uniform vec3 u_tint;
void main() {
  vec4 c = u_fromFrame > 0.5 ? vec4(texture(u_tex, v_src).rgb, 1.0) : texture(u_tex, v_uv);
  c.rgb *= u_tint;
  if (u_shade > 0.0) { vec2 p = gl_FragCoord.xy / u_res;
    float l = dot(texture(u_camera, p).rgb, vec3(0.299, 0.587, 0.114)) / v_level;
    c.rgb = min(c.rgb * mix(1.0, clamp(l, 0.3, 1.7), u_shade), vec3(c.a)); }
  float a = u_alpha; if (u_feather > 0.0) a *= smoothstep(0.02, 0.02 + u_feather, v_nrm.z);
  o_color = c * a;
}`;
const SOLID_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 a_pos; layout(location=1) in vec2 a_uv; layout(location=2) in vec3 a_nrm;
uniform mat4 u_model; uniform mat3 u_normal; uniform vec2 u_res; uniform float u_push;
out vec2 v_uv; out vec3 v_nrm; ${DEPTH_GLSL}
void main() { vec4 p = u_model * vec4(a_pos, 1.0); v_uv = a_uv; v_nrm = u_normal * a_nrm;
  gl_Position = vec4(p.xy / u_res * 2.0 - 1.0, depthOf(p.z - u_push), 1.0); }`;
const SOLID_FS = `#version 300 es
precision highp float;
in vec2 v_uv; in vec3 v_nrm; out vec4 o_color;
uniform sampler2D u_tex; uniform vec4 u_color; uniform float u_gloss; uniform float u_glow; uniform float u_rim; uniform float u_toon;
void main() { vec3 n = normalize(v_nrm); if (n.z < -0.15) n = -n; // orthographic view: what is visible faces the camera
  vec4 c = texture(u_tex, v_uv) * vec4(u_color.rgb * u_color.a, u_color.a);
  if (c.a < 0.004) discard;
  vec3 L = normalize(vec3(-0.45, -0.75, 0.75));
  float d = dot(n, L) * 0.5 + 0.5; d *= d; if (u_toon > 0.5) d = floor(d * 3.0 + 0.5) / 3.0;
  vec3 sky = mix(vec3(0.62, 0.58, 0.60), vec3(1.0), n.y * -0.5 + 0.5);
  vec3 lit = c.rgb * (sky * 0.45 + d * 0.75);
  vec3 h = normalize(L + vec3(0, 0, 1)); float s = pow(max(dot(n, h), 0.0), mix(12.0, 90.0, u_gloss)) * u_gloss;
  float r = pow(1.0 - clamp(n.z, 0.0, 1.0), 3.0) * u_rim;
  o_color = vec4(mix(lit, c.rgb, u_glow) + (s + r) * c.a, c.a); o_color.rgb = min(o_color.rgb, vec3(o_color.a));
}`;

const PROBES = [50, 280, 151, 101, 330, 108, 337, 195];
const SETTERS = {
  0x1406: (gl, l, v) => gl.uniform1fv(l, v), 0x8B50: (gl, l, v) => gl.uniform2fv(l, v),
  0x8B51: (gl, l, v) => gl.uniform3fv(l, v), 0x8B52: (gl, l, v) => gl.uniform4fv(l, v),
  0x1404: (gl, l, v) => gl.uniform1iv(l, v), 0x8B56: (gl, l, v) => gl.uniform1iv(l, v),
  0x8B5B: (gl, l, v) => gl.uniformMatrix3fv(l, false, v), 0x8B5C: (gl, l, v) => gl.uniformMatrix4fv(l, false, v),
};
const SAMPLER = 0x8B5E;

function dropHoles(eyes, mouth) {
  const loops = [...(eyes ? [LOOPS.eyeL, LOOPS.eyeR] : []), ...(mouth ? [LOOPS.lipsInner] : [])].map((l) => new Set(l));
  const out = [];
  for (let i = 0; i < TRIANGLES.length; i += 3) {
    const t = TRIANGLES.slice(i, i + 3);
    if (!loops.some((l) => t.every((v) => l.has(v)))) out.push(...t);
  }
  return new Uint16Array(out);
}

export class Gfx {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = this.gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'low-power' });
    if (!gl) throw new Error('WebGL2 is not available');
    this.live = { texture: 0, buffer: 0, program: 0, framebuffer: 0, renderbuffer: 0, vao: 0 };
    this.programs = new Map();
    this.w = this.h = 0;
    this.time = 0;
    this.detail = 2;
    this.dead = false;
    this.scope = null;      // resources created while a filter's create/draw runs belong to that filter
    this.emptyVao = this.#make('vao');
    this.camera = this.#texture();
    this.rawMask = this.#texture();
    this.white = this.#texture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    this.targets = {};
    this.faceIndex = {};
    this.facePos = new Float32Array(468 * 3);
    this.faceNrm = new Float32Array(468 * 3);
    this.faceSrc = new Float32Array(468 * 2);
    this.#initFaceVao();
  }

  #make(kind) {
    const gl = this.gl;
    const obj = { texture: () => gl.createTexture(), buffer: () => gl.createBuffer(), framebuffer: () => gl.createFramebuffer(),
      renderbuffer: () => gl.createRenderbuffer(), vao: () => gl.createVertexArray() }[kind]();
    this.live[kind]++;
    return obj;
  }

  #free(kind, obj) {
    if (!obj) return;
    this.live[kind]--;
    if (this.dead) return;
    const gl = this.gl;
    ({ texture: () => gl.deleteTexture(obj), buffer: () => gl.deleteBuffer(obj), framebuffer: () => gl.deleteFramebuffer(obj),
      renderbuffer: () => gl.deleteRenderbuffer(obj), vao: () => gl.deleteVertexArray(obj), program: () => gl.deleteProgram(obj) })[kind]();
  }

  #texture({ nearest = false, repeat = false, mipmap = false } = {}) {
    const gl = this.gl, t = this.#make('texture');
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t);
    const mag = nearest ? gl.NEAREST : gl.LINEAR, wrap = repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipmap ? gl.LINEAR_MIPMAP_LINEAR : mag);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, mag);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    return t;
  }

  // ---- resources for filters -------------------------------------------------------------------------------------

  own(dispose) { this.scope?.add(dispose); return dispose; }

  // Texture from a canvas (premultiplied on upload) or from {width, height, data: Uint8Array RGBA}.
  texture(source, opts = {}) {
    const gl = this.gl, tex = this.#texture(opts), self = this;
    const handle = {
      tex, w: 0, h: 0,
      update(src = source) {
        if (self.dead || !handle.tex) return;
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        if (src.data) {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, src.width, src.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, src.data);
        } else {
          gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
          gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        }
        handle.w = src.width; handle.h = src.height;
        if (opts.mipmap) gl.generateMipmap(gl.TEXTURE_2D);
      },
      dispose() { if (handle.tex) { self.#free('texture', tex); handle.tex = null; self.scope?.delete(handle.dispose); } },
    };
    handle.update();
    this.own(handle.dispose);
    return handle;
  }

  // Uploads a geometry from geometry.js: {positions, normals, uvs, indices}.
  geometry(g) {
    const gl = this.gl, vao = this.#make('vao'), buffers = [];
    gl.bindVertexArray(vao);
    const attr = (loc, data, size) => {
      const b = this.#make('buffer'); buffers.push(b);
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
    };
    attr(0, g.positions, 3); attr(1, g.uvs, 2); attr(2, g.normals, 3);
    const ib = this.#make('buffer'); buffers.push(ib);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(g.indices), gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    const handle = { vao, count: g.indices.length, dispose: () => {
      if (!handle.vao) return;
      handle.vao = null;
      this.#free('vao', vao);
      for (const b of buffers) this.#free('buffer', b);
      this.scope?.delete(handle.dispose);
    } };
    this.own(handle.dispose);
    return handle;
  }

  #program(vs, fs) {
    const key = vs + fs;
    const hit = this.programs.get(key);
    if (hit) return hit;
    const gl = this.gl;
    const shaders = [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]].map(([type, src]) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    });
    const p = gl.createProgram();
    this.live.program++;
    for (const s of shaders) gl.attachShader(p, s);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) {
      const info = shaders.map((s) => gl.getShaderInfoLog(s)).join('\n') + gl.getProgramInfoLog(p);
      for (const s of shaders) gl.deleteShader(s);
      this.#free('program', p);
      throw new Error(`shader error: ${info}`);
    }
    for (const s of shaders) gl.deleteShader(s);
    const uniforms = {};
    let unit = 0;
    const count = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) || 0;
    for (let i = 0; i < count; i++) {
      const u = gl.getActiveUniform(p, i);
      if (!u) break;
      const name = u.name.replace(/\[0\]$/, '');
      uniforms[name] = { loc: gl.getUniformLocation(p, u.name), type: u.type, unit: u.type === SAMPLER ? unit++ : -1 };
    }
    const prog = { p, uniforms };
    this.programs.set(key, prog);
    // Built-in programs stay for the life of the engine, a filter's own shaders go with the filter.
    this.own(() => { if (this.programs.delete(key)) this.#free('program', p); });
    return prog;
  }

  #use(prog, values) {
    const gl = this.gl;
    gl.useProgram(prog.p);
    for (const [name, u] of Object.entries(prog.uniforms)) {
      let v = values[name];
      if (v === undefined) v = this.std[name];
      if (u.type === SAMPLER) {
        gl.activeTexture(gl.TEXTURE0 + u.unit);
        gl.bindTexture(gl.TEXTURE_2D, (v && 'tex' in v ? v.tex : v) || this.white);
        gl.uniform1i(u.loc, u.unit);
        continue;
      }
      if (v === undefined) throw new Error(`uniform "${name}" was not given`);
      SETTERS[u.type]?.(gl, u.loc, typeof v === 'number' ? [v] : typeof v === 'boolean' ? [v ? 1 : 0] : v);
    }
  }

  // ---- render targets --------------------------------------------------------------------------------------------

  #target(name, w, h, { depth = false } = {}) {
    let t = this.targets[name];
    if (t && t.w === w && t.h === h) return t;
    const scope = this.scope; this.scope = null;
    if (t) this.#dropTarget(name);
    const gl = this.gl;
    t = { w, h, tex: this.#texture(), fb: this.#make('framebuffer') };
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.tex, 0);
    if (depth) {
      t.rb = this.#make('renderbuffer');
      gl.bindRenderbuffer(gl.RENDERBUFFER, t.rb);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, t.rb);
    }
    this.targets[name] = t;
    this.scope = scope;
    return t;
  }

  #dropTarget(name) {
    const t = this.targets[name];
    if (!t) return;
    delete this.targets[name];
    this.#free('texture', t.tex); this.#free('framebuffer', t.fb); this.#free('renderbuffer', t.rb);
    this.#free('framebuffer', t.msFb); this.#free('renderbuffer', t.msColor); this.#free('renderbuffer', t.msDepth);
  }

  #quad(frag, values, target, blend = false) {
    const gl = this.gl;
    const prog = this.#program(QUAD_VS, `${HEAD}${frag}\nvoid main() { o_color = effect(v_uv); }`);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fb : null);
    const w = target ? target.w : this.canvas.width, h = target ? target.h : this.canvas.height;
    gl.viewport(0, 0, w, h);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
    if (blend) { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); } else gl.disable(gl.BLEND);
    gl.bindVertexArray(this.emptyVao);
    this.#use(prog, { u_texel: [1 / w, 1 / h], ...values });
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // ---- frame -----------------------------------------------------------------------------------------------------

  begin(source, w, h, { mask = null, maskChanged = true, time = 0, detail = 2 } = {}) {
    const gl = this.gl;
    if (this.w !== w || this.h !== h) {
      for (const name of Object.keys(this.targets)) this.#dropTarget(name);
      this.canvas.width = this.w = w; this.canvas.height = this.h = h;
    }
    this.detail = detail;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.camera);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    this.current = this.camera;
    this.layerOpen = false;
    this.std = { u_frame: this.camera, u_camera: this.camera, u_mask: this.white, u_hasMask: 0, u_res: [w, h], u_texel: [1 / w, 1 / h], u_time: time, u_detail: detail };
    if (mask) {
      if (maskChanged) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.rawMask);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, mask.w, mask.h, 0, gl.RED, gl.UNSIGNED_BYTE, mask.data);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      }
      const scope = this.scope; this.scope = null;
      const t = this.#target('mask', Math.ceil(w / 2), Math.ceil(h / 2));
      this.#quad(REFINE, { u_raw: this.rawMask, u_step: [0.7 / mask.w, 0.7 / mask.h] }, t);
      this.scope = scope;
      this.std.u_mask = t.tex;
      this.std.u_hasMask = 1;
    }
  }

  #builtin(frag, values, target, blend) {
    const scope = this.scope; this.scope = null;
    try { this.#quad(frag, values, target, blend); } finally { this.scope = scope; }
  }

  #next() { return this.current === this.targets.a?.tex ? this.#target('b', this.w, this.h, { depth: true }) : this.#target('a', this.w, this.h, { depth: true }); }

  #run(frag, uniforms, builtin) {
    this.closeLayer();
    const t = this.#next();
    const values = { ...uniforms, u_frame: this.current };
    if (builtin) this.#builtin(frag, values, t); else this.#quad(frag, values, t);
    this.current = t.tex;
  }

  pass(frag, uniforms = {}) { this.#run(frag, uniforms, false); }

  // Makes the current picture drawable: the camera texture itself is never a render target.
  #writable() {
    if (this.current === this.camera) this.#run(COPY, {}, true);
    return this.current === this.targets.a?.tex ? this.targets.a : this.targets.b;
  }

  warp(points) {
    if (!points.length) return;
    for (let k = 0; k < points.length; k += 16) {
      const part = points.slice(k, k + 16), a = new Float32Array(64), b = new Float32Array(64);
      part.forEach((p, i) => {
        const r = Math.max(1, p.r ?? p.rx);
        a.set([p.x, p.y, Math.max(1, p.rx ?? r), Math.max(1, p.ry ?? r)], i * 4);
        b.set([p.dx ?? 0, p.dy ?? 0, Math.max(0.05, p.scale ?? 1), p.twist ?? 0], i * 4);
      });
      this.#run(WARP, { u_a: a, u_b: b, u_n: part.length }, true);
    }
  }

  blurred({ radius = 0.02, exclude = null, from = 'camera', key = '' } = {}) {
    this.closeLayer();
    const div = this.detail > 0 ? 4 : 6, w = Math.max(8, Math.round(this.w / div)), h = Math.max(8, Math.round(this.h / div));
    const id = `blur${key}${exclude ?? ''}${from}`;
    const a = this.#target(`${id}1`, w, h), b = this.#target(`${id}2`, w, h);
    const src = from === 'frame' ? this.current : this.camera;
    this.#builtin(DOWN, { u_src: src, u_exclude: exclude === 'person' ? 1 : exclude === 'background' ? 2 : 0 }, a);
    // Two rounds of 13 taps: the taps stay close enough together that no grid shows, up to a radius of about 0.06.
    const px = Math.max(0.1, radius * Math.min(w, h) / 3.4);
    const rounds = this.detail > 0 ? 2 : 1;
    for (let i = 0; i < rounds; i++) {
      const s = rounds === 1 ? px : px * (i ? 0.8 : 0.45);
      this.#builtin(BLUR, { u_src: a.tex, u_dir: [s / w, 0], u_last: 0 }, b);
      this.#builtin(BLUR, { u_src: b.tex, u_dir: [0, s / h], u_last: i === rounds - 1 ? 1 : 0 }, a);
    }
    return { tex: a.tex };
  }

  // ---- face mesh -------------------------------------------------------------------------------------------------

  #initFaceVao() {
    const gl = this.gl;
    this.faceVao = this.#make('vao');
    gl.bindVertexArray(this.faceVao);
    this.faceBuffers = [];
    [[3, null], [2, new Float32Array(UV)], [3, null], [2, null]].forEach(([size, data], loc) => {
      const b = this.#make('buffer');
      this.faceBuffers.push(b);
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, data ?? 468 * size * 4, data ? gl.STATIC_DRAW : gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
    });
    for (const [key, eyes, mouth] of [['00', 0, 0], ['10', 1, 0], ['01', 0, 1], ['11', 1, 1]]) {
      const idx = dropHoles(eyes, mouth), b = this.#make('buffer');
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
      this.faceIndex[key] = { b, count: idx.length };
    }
    gl.bindVertexArray(null);
  }

  #uploadFace(face, displace) {
    const gl = this.gl, P = this.facePos, S = this.faceSrc, M = this.faceNrm, q = face.points;
    for (let i = 0; i < 468; i++) {
      const k = i * 3;
      P[k] = q[k]; P[k + 1] = q[k + 1]; P[k + 2] = q[k + 2];
      S[i * 2] = q[k]; S[i * 2 + 1] = q[k + 1];
    }
    if (displace) {
      const pt = { x: 0, y: 0, z: 0 };
      for (let i = 0; i < 468; i++) {
        const k = i * 3;
        pt.x = P[k]; pt.y = P[k + 1]; pt.z = P[k + 2];
        displace(i, pt);
        P[k] = pt.x; P[k + 1] = pt.y; P[k + 2] = pt.z;
      }
    }
    M.fill(0);
    for (let i = 0; i < TRIANGLES.length; i += 3) {
      const a = TRIANGLES[i] * 3, b = TRIANGLES[i + 1] * 3, c = TRIANGLES[i + 2] * 3;
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
      const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
      // The triangles run counter-clockwise with y up. With y down the outward normal is v x u.
      const nx = vy * uz - vz * uy, ny = vz * ux - vx * uz, nz = vx * uy - vy * ux;
      for (const j of [a, b, c]) { M[j] += nx; M[j + 1] += ny; M[j + 2] += nz; }
    }
    for (let i = 0; i < 468 * 3; i += 3) {
      const l = Math.hypot(M[i], M[i + 1], M[i + 2]) || 1;
      M[i] /= l; M[i + 1] /= l; M[i + 2] /= l;
    }
    [P, null, M, S].forEach((data, n) => {
      if (!data) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.faceBuffers[n]);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
    });
  }

  #drawFace(face, values, { eyes = false, mouth = false } = {}, displace = null) {
    const gl = this.gl, idx = this.faceIndex[`${eyes ? 1 : 0}${mouth ? 1 : 0}`];
    const scope = this.scope; this.scope = null;
    const prog = this.#program(FACE_VS, FACE_FS);
    this.scope = scope;
    this.#uploadFace(face, displace);
    const probe = new Float32Array(16);
    PROBES.forEach((i, k) => { probe[k * 2] = face.points[i * 3]; probe[k * 2 + 1] = face.points[i * 3 + 1]; });
    this.#use(prog, { u_push: 0, u_alpha: 1, u_shade: 0, u_feather: 0, u_fromFrame: 0, u_tint: [1, 1, 1], u_tex: this.white, u_probe: probe, ...values });
    gl.bindVertexArray(this.faceVao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idx.b);
    gl.drawElements(gl.TRIANGLES, idx.count, gl.UNSIGNED_SHORT, 0);
    gl.bindVertexArray(null);
  }

  faceMesh(face, { texture = null, blend = 'normal', alpha = 1, shade = 0, feather = 0.35, holes = {}, displace = null, color = [1, 1, 1] } = {}) {
    this.closeLayer();
    const gl = this.gl;
    let values = { u_tex: texture, u_alpha: alpha * face.presence, u_shade: shade, u_feather: feather, u_fromFrame: texture ? 0 : 1, u_tint: color };
    if (!texture) {
      // The mesh samples the current picture, so draw into the other target.
      const before = this.current;
      this.#run(COPY, {}, true);
      values.u_tex = before === this.camera ? this.camera : before;
    }
    const t = this.#writable();
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
    gl.viewport(0, 0, t.w, t.h);
    gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.depthFunc(gl.LEQUAL);
    gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK); gl.frontFace(gl.CW);
    // First the depth of the front surface, so that a turned nose does not blend twice.
    gl.colorMask(false, false, false, false);
    if (face.hiddenBy) { // the paint of the rear head must not run over the front one
      gl.disable(gl.CULL_FACE);
      this.#drawHead(face.hiddenBy, 0, 1.18); // with its hair
      gl.enable(gl.CULL_FACE);
    }
    values.u_push = face.push ?? 0;
    this.#drawFace(face, values, holes, displace);
    gl.colorMask(true, true, true, true);
    gl.enable(gl.BLEND);
    if (blend === 'multiply') gl.blendFunc(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA);
    else if (blend === 'screen') gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
    else if (blend === 'add') gl.blendFunc(gl.ONE, gl.ONE);
    else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.#drawFace(face, values, holes, displace);
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
  }

  // ---- 3D layer --------------------------------------------------------------------------------------------------

  #openLayer(occluders) {
    const gl = this.gl;
    if (!this.layerOpen) {
      const t = this.#target('layer', this.w, this.h);
      if (!t.msFb) {
        const samples = Math.min(this.detail > 0 ? 4 : 2, gl.getParameter(gl.MAX_SAMPLES));
        t.msFb = this.#make('framebuffer'); t.msColor = this.#make('renderbuffer'); t.msDepth = this.#make('renderbuffer');
        gl.bindFramebuffer(gl.FRAMEBUFFER, t.msFb);
        gl.bindRenderbuffer(gl.RENDERBUFFER, t.msColor);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.RGBA8, this.w, this.h);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, t.msColor);
        gl.bindRenderbuffer(gl.RENDERBUFFER, t.msDepth);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, this.w, this.h);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, t.msDepth);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.msFb);
      gl.viewport(0, 0, this.w, this.h);
      gl.clearColor(0, 0, 0, 0); gl.clearDepth(1); gl.depthMask(true);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      this.layerOpen = true;
      gl.colorMask(false, false, false, false);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
      for (const f of occluders) this.#drawHead(f, f.size * 0.03);
      gl.colorMask(true, true, true, true);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.targets.layer.msFb);
    gl.viewport(0, 0, this.w, this.h);
  }

  // Face and skull, for the depth buffer only.
  #drawHead(f, back, k = 1) {
    this.#drawFace(f, { u_push: (f.push ?? 0) + back, u_probe: new Float32Array(16) });
    this.#drawSolid(this.skull, f.head, { at: [0, -0.1, -0.2], scale: [0.5 * k, 0.7 * k, 0.56 * k], push: f.push ?? 0 });
  }

  #drawSolid(geom, head, { at = [0, 0, 0], rot = [0, 0, 0], scale = 1, color = [1, 1, 1], alpha = 1, texture = null, gloss = 0.3, glow = 0, rim = 0.15, toon = false, push = 0 } = {}) {
    const gl = this.gl;
    const [sx, sy, sz] = typeof scale === 'number' ? [scale, scale, scale] : scale;
    const [cx, cy, cz] = rot.map(Math.cos), [nx, ny, nz] = rot.map(Math.sin);
    // R = Rz * Ry * Rx, columns
    const r = [cy * cz, cy * nz, -ny, nx * ny * cz - cx * nz, nx * ny * nz + cx * cz, nx * cy, cx * ny * cz + nx * nz, cx * ny * nz - nx * cz, cx * cy];
    const m = head, out = new Float32Array(16), nrm = new Float32Array(9), s = [sx, sy, sz];
    const len = [0, 1, 2].map((c) => Math.hypot(m[c * 4], m[c * 4 + 1], m[c * 4 + 2]) || 1);
    for (let c = 0; c < 3; c++) for (let d = 0; d < 3; d++) {
      const v = m[d] * r[c * 3] + m[4 + d] * r[c * 3 + 1] + m[8 + d] * r[c * 3 + 2];
      out[c * 4 + d] = v * s[c];
      nrm[c * 3 + d] = (m[d] / len[0] * r[c * 3] + m[4 + d] / len[1] * r[c * 3 + 1] + m[8 + d] / len[2] * r[c * 3 + 2]) / (s[c] || 1);
    }
    for (let d = 0; d < 3; d++) out[12 + d] = m[d] * at[0] + m[4 + d] * at[1] + m[8 + d] * at[2] + m[12 + d];
    out[15] = 1;
    const scope = this.scope; this.scope = null;
    const prog = this.#program(SOLID_VS, SOLID_FS);
    this.scope = scope;
    this.#use(prog, { u_model: out, u_normal: nrm, u_push: push, u_color: [...color.slice(0, 3), alpha], u_tex: texture, u_gloss: gloss, u_glow: glow, u_rim: rim, u_toon: toon });
    gl.bindVertexArray(geom.vao);
    gl.drawElements(gl.TRIANGLES, geom.count, gl.UNSIGNED_SHORT, 0);
    gl.bindVertexArray(null);
  }

  // `space` is a face or anything with a 4x4 `head` matrix (see worldSpace in the frame API).
  solid(space, geom, opts = {}, occluders = []) {
    const gl = this.gl;
    this.#openLayer(occluders);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.disable(gl.CULL_FACE);
    if (opts.hidden) gl.colorMask(false, false, false, false);
    const see = opts.hidden ? 1 : (opts.alpha ?? 1) * (space.presence ?? 1);
    gl.depthMask(see > 0.98);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.#drawSolid(geom, space.head, { ...opts, alpha: see, push: space.push ?? 0 });
    if (opts.hidden) gl.colorMask(true, true, true, true);
    gl.depthMask(true); gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
  }

  closeLayer() {
    if (!this.layerOpen) return;
    this.layerOpen = false;
    const gl = this.gl, t = this.targets.layer;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, t.msFb);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, t.fb);
    gl.blitFramebuffer(0, 0, t.w, t.h, 0, 0, t.w, t.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    this.#run(LAYER, { u_layer: t.tex }, true);
  }

  present() {
    this.closeLayer();
    this.#builtin(PRESENT, { u_frame: this.current }, null);
    if (!this.fence) { this.fence = this.gl.fenceSync(this.gl.SYNC_GPU_COMMANDS_COMPLETE, 0); this.gl.flush(); }
  }

  // True while the GPU has not finished an earlier frame. Drawing more would only build up a queue and delay.
  get busy() {
    const gl = this.gl;
    if (!this.fence || this.dead) return false;
    if (gl.getSyncParameter(this.fence, gl.SYNC_STATUS) === gl.UNSIGNALED && !gl.isContextLost()) return true;
    gl.deleteSync(this.fence);
    this.fence = null;
    return false;
  }

  get lost() { return this.dead || this.gl.isContextLost(); }

  dispose() {
    if (this.dead) return;
    for (const name of Object.keys(this.targets)) this.#dropTarget(name);
    this.dead = true;
    this.gl.getExtension('WEBGL_lose_context')?.loseContext(); // releases the memory now instead of at some later GC
  }
}
