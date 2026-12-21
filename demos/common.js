// 手法ごとのデモで共有する部品。
// WebGL2 の下回り、ノイズの生成、雲の GLSL、パネルの部品をまとめている。
// ノイズの生成と、雲の密度・光の計算は ../index.html と同じ式を使っている。
// ただしデモでは地球の丸みを考えず、z = 0 の平らな地面の上で計算する。

// ===== 乱数とノイズ =====

export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeWorley(cells, rand) {
  const pts = new Float32Array(cells * cells * cells * 3);
  for (let i = 0; i < pts.length; i++) pts[i] = rand();
  return function (x, y, z) {
    const fx = x * cells, fy = y * cells, fz = z * cells;
    const ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz);
    let minD = 1e9;
    for (let dz = -1; dz <= 1; dz++) {
      const cz = iz + dz, wz = (cz + cells) % cells;
      for (let dy = -1; dy <= 1; dy++) {
        const cy = iy + dy, wy = (cy + cells) % cells;
        for (let dx = -1; dx <= 1; dx++) {
          const cx = ix + dx, wx = (cx + cells) % cells;
          const i = ((wz * cells + wy) * cells + wx) * 3;
          const px = cx + pts[i] - fx, py = cy + pts[i + 1] - fy, pz = cz + pts[i + 2] - fz;
          const d = px * px + py * py + pz * pz;
          if (d < minD) minD = d;
        }
      }
    }
    return 1 - Math.min(Math.sqrt(minD), 1);
  };
}

export function makePerlin(rand) {
  const perm = new Uint8Array(512);
  const p = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  const G = [[1,1,0],[-1,1,0],[1,-1,0],[-1,-1,0],[1,0,1],[-1,0,1],[1,0,-1],[-1,0,-1],[0,1,1],[0,-1,1],[0,1,-1],[0,-1,-1]];
  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  const lerp = (a, b, t) => a + (b - a) * t;
  return function (x, y, z, period) {
    x *= period; y *= period; z *= period;
    const X = Math.floor(x), Y = Math.floor(y), Z = Math.floor(z);
    const xf = x - X, yf = y - Y, zf = z - Z;
    const g = (i, j, k, dx, dy, dz) => {
      const h = perm[perm[perm[i % period] + (j % period)] + (k % period)] % 12;
      const v = G[h];
      return v[0] * dx + v[1] * dy + v[2] * dz;
    };
    const u = fade(xf), v = fade(yf), w = fade(zf);
    const X1 = X + 1, Y1 = Y + 1, Z1 = Z + 1;
    return lerp(
      lerp(lerp(g(X, Y, Z, xf, yf, zf), g(X1, Y, Z, xf - 1, yf, zf), u),
           lerp(g(X, Y1, Z, xf, yf - 1, zf), g(X1, Y1, Z, xf - 1, yf - 1, zf), u), v),
      lerp(lerp(g(X, Y, Z1, xf, yf, zf - 1), g(X1, Y, Z1, xf - 1, yf, zf - 1), u),
           lerp(g(X, Y1, Z1, xf, yf - 1, zf - 1), g(X1, Y1, Z1, xf - 1, yf - 1, zf - 1), u), v),
      w);
  };
}

const clamp01 = (v) => Math.min(Math.max(v, 0), 1);

// 雲のノイズの成分。座標は [0,1) で、どれも周期的。
// 乱数を作る順番も ../index.html と同じにしてあるので、同じノイズになる。
export function createCloudNoiseComponents(seed = 20261202) {
  const rand = mulberry32(seed);
  const perlin = makePerlin(rand);
  const w4 = makeWorley(4, rand), w8 = makeWorley(8, rand), w16 = makeWorley(16, rand);
  const w6 = makeWorley(6, rand), w12 = makeWorley(12, rand), w24 = makeWorley(24, rand), w48 = makeWorley(48, rand);
  // 格子の点では値が 0 になるので、細かい段ごとに位置をずらして格子が重ならないようにする
  const perlinFbm = (u, v, w) =>
    clamp01((perlin(u, v, w, 4) + 0.5 * perlin(u + 0.311, v + 0.547, w + 0.173, 8)
      + 0.25 * perlin(u + 0.677, v + 0.229, w + 0.851, 16)) / 1.75 * 1.4 + 0.5);
  const worleyFbm = (u, v, w) => w4(u, v, w) * 0.625 + w8(u, v, w) * 0.25 + w16(u, v, w) * 0.125;
  const perlinWorley = (u, v, w) => {
    const pf = perlinFbm(u, v, w), wf = worleyFbm(u, v, w);
    return clamp01(wf + pf * (1 - wf) - 0.35) / 0.65;
  };
  const detailLow = (u, v, w) => w6(u, v, w) * 0.625 + w12(u, v, w) * 0.25 + w24(u, v, w) * 0.125;
  const detailHigh = (u, v, w) => w12(u, v, w) * 0.625 + w24(u, v, w) * 0.25 + w48(u, v, w) * 0.125;
  return { perlinFbm, worleyFbm, perlinWorley, detailLow, detailHigh };
}

// 64^3 のノイズを、64 枚のスライスを横一列に並べた 4096x64 の RGBA で返す
export function buildCloudNoise(N = 64) {
  const c = createCloudNoiseComponents();
  const data = new Uint8ClampedArray(N * N * N * 4);
  for (let z = 0; z < N; z++) {
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const u = (x + 0.5) / N, v = (y + 0.5) / N, w = (z + 0.5) / N;
        const i = (y * N * N + z * N + x) * 4;
        data[i] = c.perlinWorley(u, v, w) * 255;
        data[i + 1] = c.detailLow(u, v, w) * 255;
        data[i + 2] = c.detailHigh(u, v, w) * 255;
        data[i + 3] = 255;
      }
    }
  }
  return { width: N * N, height: N, data };
}

// void-and-cluster 法（Ulichney 1993）で作るブルーノイズ。../index.html と同じ手順
export function buildBlueNoise(size = 64, sigma = 1.5) {
  const n = size * size;
  const rand = mulberry32(7);
  const kernel = new Float32Array(n);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = Math.min(x, size - x), dy = Math.min(y, size - y);
      kernel[y * size + x] = Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma));
    }
  }
  const bits = new Uint8Array(n);
  const energy = new Float32Array(n);
  const splat = (idx, sign) => {
    const px = idx % size, py = (idx / size) | 0;
    for (let y = 0; y < size; y++) {
      const krow = ((y - py + size) % size) * size;
      const row = y * size;
      for (let x = 0; x < size; x++) energy[row + x] += sign * kernel[krow + ((x - px + size) % size)];
    }
  };
  const tightestCluster = () => {
    let best = -1, value = -Infinity;
    for (let i = 0; i < n; i++) if (bits[i] && energy[i] > value) { value = energy[i]; best = i; }
    return best;
  };
  const largestVoid = () => {
    let best = -1, value = Infinity;
    for (let i = 0; i < n; i++) if (!bits[i] && energy[i] < value) { value = energy[i]; best = i; }
    return best;
  };
  const initial = Math.floor(n * 0.1);
  for (let placed = 0; placed < initial; ) {
    const i = Math.floor(rand() * n);
    if (!bits[i]) { bits[i] = 1; splat(i, 1); placed++; }
  }
  for (let iter = 0; iter < n; iter++) {
    const c = tightestCluster();
    bits[c] = 0; splat(c, -1);
    const v = largestVoid();
    bits[v] = 1; splat(v, 1);
    if (v === c) break;
  }
  const protoBits = bits.slice();
  const protoEnergy = energy.slice();
  const rank = new Uint16Array(n);
  for (let r = initial - 1; r >= 0; r--) {
    const c = tightestCluster();
    bits[c] = 0; splat(c, -1);
    rank[c] = r;
  }
  bits.set(protoBits);
  energy.set(protoEnergy);
  for (let r = initial; r < n; r++) {
    const v = largestVoid();
    bits[v] = 1; splat(v, 1);
    rank[v] = r;
  }
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.floor((rank[i] * 256) / n);
  return out;
}

// 比較用のホワイトノイズ（値どうしに相関がない）
export function buildWhiteNoise(size = 64, seed = 11) {
  const rand = mulberry32(seed);
  const out = new Uint8Array(size * size);
  for (let i = 0; i < out.length; i++) out[i] = Math.floor(rand() * 256);
  return out;
}

// ===== WebGL2 =====

const VERTEX_SHADER = `#version 300 es
out vec2 v_uv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  v_uv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

export function initGL(canvas) {
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, preserveDrawingBuffer: true });
  if (!gl) throw new Error("このブラウザでは WebGL2 が使えません");
  const floatOk = !!gl.getExtension("EXT_color_buffer_float");
  gl.bindVertexArray(gl.createVertexArray());
  return { gl, floatOk };
}

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    console.error(source.split("\n").map((l, i) => `${i + 1}: ${l}`).join("\n"));
    throw new Error(log);
  }
  return shader;
}

// 画面全体に1枚の三角形を描くプログラム。uniform は名前で設定する
export function createProgram(gl, fragmentSource) {
  const fs = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
${fragmentSource}`;
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  const locations = new Map();
  const loc = (name) => {
    if (!locations.has(name)) locations.set(name, gl.getUniformLocation(program, name));
    return locations.get(name);
  };
  let unit = 0;
  return {
    use() { gl.useProgram(program); unit = 0; return this; },
    f(name, v) { gl.uniform1f(loc(name), v); return this; },
    i(name, v) { gl.uniform1i(loc(name), v); return this; },
    v2(name, a) { gl.uniform2fv(loc(name), a); return this; },
    v3(name, a) { gl.uniform3fv(loc(name), a); return this; },
    tex(name, texture) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(loc(name), unit);
      unit++;
      return this;
    },
    draw() { gl.drawArrays(gl.TRIANGLES, 0, 3); },
  };
}

export function createTexture(gl, { width, height, data, channels = 4, filter = "linear", wrap = "clamp" }) {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  const internal = channels === 1 ? gl.R8 : gl.RGBA8;
  const format = channels === 1 ? gl.RED : gl.RGBA;
  gl.texImage2D(gl.TEXTURE_2D, 0, internal, width, height, 0, format, gl.UNSIGNED_BYTE, data);
  const f = filter === "nearest" ? gl.NEAREST : gl.LINEAR;
  const w = wrap === "repeat" ? gl.REPEAT : gl.CLAMP_TO_EDGE;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, w);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, w);
  return texture;
}

// 描画先のテクスチャ。使えれば半精度浮動小数点にする
export function createTarget(gl, floatOk, width, height) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, floatOk ? gl.RGBA16F : gl.RGBA8, width, height, 0, gl.RGBA,
    floatOk ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return {
    tex, fbo, width, height,
    destroy() { gl.deleteTexture(tex); gl.deleteFramebuffer(fbo); },
  };
}

export function bindTarget(gl, target) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null);
  const w = target ? target.width : gl.drawingBufferWidth;
  const h = target ? target.height : gl.drawingBufferHeight;
  gl.viewport(0, 0, w, h);
}

// キャンバスの解像度を表示サイズ × scale に合わせる。変わったら true
export function fitCanvas(canvas, scale = 1) {
  const w = Math.max(1, Math.round(canvas.clientWidth * scale));
  const h = Math.max(1, Math.round(canvas.clientHeight * scale));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
    return true;
  }
  return false;
}

// 雲の計算で使うテクスチャ（3D ノイズ、ブルーノイズ、ホワイトノイズ）をまとめて作る
export function createCloudTextures(gl) {
  const noise = buildCloudNoise();
  return {
    noise: createTexture(gl, { ...noise, filter: "linear" }),
    blue: createTexture(gl, { width: 64, height: 64, data: buildBlueNoise(), channels: 1, filter: "nearest" }),
    white: createTexture(gl, { width: 64, height: 64, data: buildWhiteNoise(), channels: 1, filter: "nearest" }),
  };
}

export function bindCloudTextures(prog, textures) {
  prog.tex("noiseTex", textures.noise).tex("blueNoiseTex", textures.blue).tex("whiteNoiseTex", textures.white);
}

// 静止した場面を何フレームも平均して、ノイズのない絵に近づける
export function createAccumulator(gl, floatOk, maxFrames = 256) {
  const blend = createProgram(gl, `
in vec2 v_uv;
out vec4 outColor;
uniform sampler2D current;
uniform sampler2D previous;
uniform float weight;
void main() { outColor = mix(texture(previous, v_uv), texture(current, v_uv), weight); }`);
  const show = createProgram(gl, `
in vec2 v_uv;
out vec4 outColor;
uniform sampler2D source;
void main() { outColor = vec4(texture(source, v_uv).rgb, 1.0); }`);
  let frame = null;
  let acc = [null, null];
  let index = 0;
  let count = 0;
  return {
    resize(width, height) {
      if (frame && frame.width === width && frame.height === height) return;
      [frame, ...acc].forEach((t) => t && t.destroy());
      frame = createTarget(gl, floatOk, width, height);
      acc = [createTarget(gl, floatOk, width, height), createTarget(gl, floatOk, width, height)];
      count = 0;
    },
    reset() { count = 0; },
    get count() { return count; },
    get done() { return count >= maxFrames; },
    get frameTarget() { return frame; },
    // frameTarget に今のフレームを描いたあとで呼ぶ。enabled が false なら平均せずにそのまま出す
    present(enabled) {
      if (!enabled) {
        count = 0;
        bindTarget(gl, null);
        show.use().tex("source", frame.tex).draw();
        return;
      }
      const prev = acc[index], next = acc[1 - index];
      bindTarget(gl, next);
      blend.use().tex("current", frame.tex).tex("previous", prev.tex).f("weight", 1 / (count + 1)).draw();
      count++;
      index = 1 - index;
      bindTarget(gl, null);
      show.use().tex("source", acc[index].tex).draw();
    },
  };
}

export function startLoop(fn) {
  let last = performance.now();
  const tick = (now) => {
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    fn(dt, now / 1000);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// ===== カメラと太陽 =====

const rad = (d) => (d * Math.PI) / 180;
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

// x が東、y が北、z が上。heading は北から時計回り、pitch は上向きが正（どちらも度）
export function createLookCamera({ position, heading, pitch, fovY = 60 }) {
  return {
    position: [...position],
    heading,
    pitch,
    fovY,
    basis() {
      const h = rad(this.heading), p = rad(this.pitch);
      const forward = [Math.sin(h) * Math.cos(p), Math.cos(h) * Math.cos(p), Math.sin(p)];
      const right = [Math.cos(h), -Math.sin(h), 0];
      return { forward, right, up: cross(right, forward) };
    },
  };
}

// ドラッグで見回す
export function attachDragLook(canvas, camera, onChange) {
  let last = null;
  canvas.addEventListener("pointerdown", (e) => {
    last = [e.clientX, e.clientY];
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!last) return;
    camera.heading += (e.clientX - last[0]) * 0.15;
    camera.pitch = Math.min(Math.max(camera.pitch - (e.clientY - last[1]) * 0.15, -89), 89);
    last = [e.clientX, e.clientY];
    onChange();
  });
  const end = () => { last = null; };
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);
}

export function setCameraUniforms(prog, camera, aspect, prefix = "cam") {
  const { forward, right, up } = camera.basis();
  const t = Math.tan(rad(camera.fovY) / 2);
  prog.v3(`${prefix}Pos`, camera.position)
    .v3(`${prefix}Forward`, forward)
    .v3(`${prefix}Right`, right)
    .v3(`${prefix}Up`, up)
    .v2("tanHalfFov", [t * aspect, t]);
}

// 高度と方位（北から時計回り、度）から太陽の向き
export function sunVector(elevation, azimuth) {
  const e = rad(elevation), a = rad(azimuth);
  return [Math.sin(a) * Math.cos(e), Math.cos(a) * Math.cos(e), Math.sin(e)];
}

// 雲の uniform の初期値。use〜 は手法ごとのオンとオフ
export function defaultCloudParams() {
  return {
    cloudBottom: 1500, cloudTop: 3300, coverage: 0.5, densityScale: 1, windOffset: [0, 0, 0],
    lowType: 0.8,  // 低層の形。0: 層雲, 0.5: 層積雲, 1: 積雲
    // 中層（高積雲）と上層（巻雲）。雲量 0 のときは計算しない
    midBottom: 4500, midTop: 5700, midCoverage: 0, highAlt: 9000, highCoverage: 0,
    useWeather: 1, useProfile: 1, useCoverageRemap: 1, useDetail: 1,
    steps: 96, lightSteps: 5, phaseMode: 2, useMultiScatter: 1, usePowder: 1, useAmbient: 1, spacing: 1,
    sunDir: sunVector(30, 200),
  };
}

export function setCloudUniforms(prog, p) {
  prog.f("cloudBottom", p.cloudBottom).f("cloudTop", p.cloudTop)
    .f("coverage", p.coverage).f("densityScale", p.densityScale).v3("windOffset", p.windOffset)
    .f("lowType", p.lowType).f("midBottom", p.midBottom).f("midTop", p.midTop).f("midCoverage", p.midCoverage)
    .f("highAlt", p.highAlt).f("highCoverage", p.highCoverage)
    .f("useWeather", p.useWeather).f("useProfile", p.useProfile)
    .f("useCoverageRemap", p.useCoverageRemap).f("useDetail", p.useDetail)
    .i("steps", p.steps).i("lightSteps", p.lightSteps).i("phaseMode", p.phaseMode)
    .f("useMultiScatter", p.useMultiScatter).f("usePowder", p.usePowder).f("useAmbient", p.useAmbient)
    .i("spacing", p.spacing).v3("sunDir", p.sunDir);
}

// ===== GLSL =====

export const NOISE_GLSL = /* glsl */ `
uniform sampler2D noiseTex;
const float NOISE_N = 64.0;
const float PI = 3.14159265;

float remap(float v, float l0, float h0, float l1, float h1) {
  return l1 + (clamp(v, l0, h0) - l0) / (h0 - l0) * (h1 - l1);
}

// 1 枚のスライスを、上下左右がつながるように読む。xy は画素単位で [0, NOISE_N)
vec3 sliceSample(float s, vec2 xy) {
  if (all(greaterThanEqual(xy, vec2(0.5))) && all(lessThanEqual(xy, vec2(NOISE_N - 0.5)))) {
    return texture(noiseTex, vec2((s * NOISE_N + xy.x) / (NOISE_N * NOISE_N), xy.y / NOISE_N)).rgb;
  }
  // スライスの端をまたぐところは、反対側の端の画素と手で補間する
  vec2 g = xy - 0.5;
  vec2 i0 = floor(g);
  vec2 f = g - i0;
  ivec2 a = ivec2(mod(i0, NOISE_N));
  ivec2 b = ivec2(mod(i0 + 1.0, NOISE_N));
  int off = int(s) * int(NOISE_N);
  vec3 c00 = texelFetch(noiseTex, ivec2(off + a.x, a.y), 0).rgb;
  vec3 c10 = texelFetch(noiseTex, ivec2(off + b.x, a.y), 0).rgb;
  vec3 c01 = texelFetch(noiseTex, ivec2(off + a.x, b.y), 0).rgb;
  vec3 c11 = texelFetch(noiseTex, ivec2(off + b.x, b.y), 0).rgb;
  return mix(mix(c00, c10, f.x), mix(c01, c11, f.x), f.y);
}

vec3 noise3(vec3 p) {
  p = fract(p);
  float z = p.z * NOISE_N - 0.5;
  float z0 = floor(z);
  float f = z - z0;
  float s0 = mod(z0 + NOISE_N, NOISE_N);
  float s1 = mod(z0 + 1.0, NOISE_N);
  vec2 xy = p.xy * NOISE_N;
  return mix(sliceSample(s0, xy), sliceSample(s1, xy), f);
}
`;

export const CAMERA_GLSL = /* glsl */ `
uniform vec3 camPos;
uniform vec3 camForward;
uniform vec3 camRight;
uniform vec3 camUp;
uniform vec2 tanHalfFov;

vec3 rayDir(vec2 uv) {
  vec2 ndc = uv * 2.0 - 1.0;
  return normalize(camForward + ndc.x * tanHalfFov.x * camRight + ndc.y * tanHalfFov.y * camUp);
}
`;

export const DENSITY_GLSL = /* glsl */ `
uniform float cloudBottom;
uniform float cloudTop;
uniform float coverage;
uniform float densityScale;
uniform vec3 windOffset;
uniform float lowType;
uniform float midBottom;
uniform float midTop;
uniform float midCoverage;
uniform float highAlt;
uniform float highCoverage;
uniform float useWeather;
uniform float useProfile;
uniform float useCoverageRemap;
uniform float useDetail;

const float CIRRUS_DEPTH = 0.3;  // 巻雲の濃さ（真上を見たときの光学的厚さの最大値）

// 雲の形のノイズ。1 枚だけだと周期ごとに同じ形が並ぶので、向きと大きさを変えた 2 枚目を重ねる。
// 2 枚の周期がそろわないので、同じ形が繰り返さなくなる
vec3 shapeNoise(vec3 q) {
  vec3 a = noise3(q);
  vec3 b = noise3(vec3(mat2(0.8, 0.6, -0.6, 0.8) * q.xy * 0.73, q.z * 0.81) + vec3(0.31, 0.17, 0.57));
  vec3 s = (a + b) * 0.5;
  // 平均すると濃淡の幅が狭まるので、元の幅に戻す（0.6 は r の平均）
  s.r = clamp((s.r - 0.6) * 1.41 + 0.6, 0.0, 1.0);
  return s;
}

float heightFraction(float alt) {
  return clamp((alt - cloudBottom) / (cloudTop - cloudBottom), 0.0, 1.0);
}

// 低層の雲（層雲〜積雲）
float lowDensity(vec3 p, bool detail) {
  float alt = p.z;
  if (alt < cloudBottom || alt > cloudTop) return 0.0;
  float h = heightFraction(alt);
  vec3 pw = p + windOffset;

  float cov = coverage;
  float type = lowType;
  if (useWeather > 0.5) {
    vec3 weather = noise3(vec3(pw.xy / 70000.0, 0.37));
    cov = clamp(coverage * mix(0.55, 1.45, weather.r), 0.0, 1.0);
    type = clamp(lowType + (weather.g - 0.5) * 0.6, 0.0, 1.0);
  }
  // 高さ方向の形。積雲は下が平らで上が丸く高く、層雲は低く平たい
  float profile = useProfile > 0.5
    ? smoothstep(0.0, 0.08, h) * (1.0 - smoothstep(mix(0.12, 0.45, type), mix(0.3, 1.0, type), h))
    : 1.0;

  vec3 s = shapeNoise(pw / 11000.0);
  float lowF = s.g * 0.7 + s.b * 0.3;
  float base = remap(s.r, -(1.0 - lowF), 1.0, 0.0, 1.0) * profile;
  if (useCoverageRemap > 0.5) base = remap(base, 1.0 - cov, 1.0, 0.0, 1.0) * cov;
  if (base <= 0.0) return 0.0;

  if (detail && useDetail > 0.5) {
    // 細部のノイズは 1.4 km ごとに繰り返すので、雲の形で位置をずらして規則的な並びを崩す
    vec3 d = noise3(pw / 1400.0 + vec3(s.g, s.b, windOffset.x / 40000.0) * vec3(0.8, 0.8, 1.0));
    float hf = d.g * 0.6 + d.b * 0.4;
    float mod_ = mix(1.0 - hf, hf, clamp(h * 6.0, 0.0, 1.0));
    base = remap(base, mod_ * 0.35, 1.0, 0.0, 1.0);
  }
  return max(base, 0.0) * densityScale;
}

// 中層の雲（高積雲）。低層より小さな塊が並び、薄い
float midDensity(vec3 p, bool detail) {
  float alt = p.z;
  if (midCoverage <= 0.0 || alt < midBottom || alt > midTop) return 0.0;
  float h = clamp((alt - midBottom) / (midTop - midBottom), 0.0, 1.0);
  vec3 pw = p + windOffset * 1.5;  // 上空ほど風が強い

  float weather = noise3(vec3(pw.xy / 50000.0, 0.83)).r;
  float cov = clamp(midCoverage * mix(0.5, 1.5, weather), 0.0, 1.0);
  float profile = smoothstep(0.0, 0.2, h) * (1.0 - smoothstep(0.35, 1.0, h));

  vec3 s = shapeNoise(pw / vec3(4500.0, 4500.0, 3000.0) + vec3(0.5, 0.5, 0.0));
  float base = remap(s.r, -(1.0 - s.g), 1.0, 0.0, 1.0) * profile;
  base = remap(base, 1.0 - cov, 1.0, 0.0, 1.0) * cov;
  if (base <= 0.0) return 0.0;

  if (detail) {
    vec3 d = noise3(pw / 700.0 + vec3(s.g, s.b, 0.0) * 0.8);
    base = remap(base, (d.g * 0.6 + d.b * 0.4) * 0.4, 1.0, 0.0, 1.0);
  }
  return max(base, 0.0) * densityScale * 0.7;
}

// 雲の密度。低層と中層は高さが重ならないので足すだけでよい
float cloudDensity(vec3 p, bool detail) {
  return lowDensity(p, detail) + midDensity(p, detail);
}

// 上層の巻雲。高度 highAlt の面上の濃さ [0,1]。
// 風の向き（東西）に引き伸ばしたノイズで、ほぼまっすぐな筋にする
float cirrusDensity(vec3 p) {
  if (highCoverage <= 0.0) return 0.0;
  vec3 pw = p + windOffset * 2.5;
  float warp = noise3(vec3(pw.xy / 40000.0, 0.15)).r;  // 筋をわずかに曲げる
  float shape = noise3(vec3(pw.x / 80000.0, pw.y / 12000.0 + warp * 0.08, 0.52)).r;
  // 筋の並びも周期の違う 2 枚を重ねて、同じ間隔で繰り返さないようにする
  vec3 f1 = noise3(vec3(pw.x / 45000.0, pw.y / 2500.0 + warp * 0.12, 0.27));
  vec3 f2 = noise3(vec3(pw.x / 60000.0, pw.y / 3700.0 + warp * 0.1, 0.71));
  float f = (f1.g * 0.7 + f1.b * 0.3 + f2.g * 0.7 + f2.b * 0.3) * 0.5;
  f = (f - 0.476) * 1.41 + 0.476;  // 平均で狭まった濃淡の幅を戻す
  float fibers = remap(f, 0.3, 1.0, 0.0, 1.0);
  float base = remap(shape, 1.0 - highCoverage, 1.0, 0.0, 1.0);
  return clamp(base * fibers * 1.6, 0.0, 1.0);
}
`;

export const SCENE_GLSL = /* glsl */ `
uniform vec3 sunDir;

vec3 sunColorOf(vec3 s) {
  return mix(vec3(1.0, 0.42, 0.16), vec3(1.0, 0.96, 0.9), smoothstep(0.0, 0.35, s.z))
       * smoothstep(-0.06, 0.03, s.z) * 1.6;
}
vec3 skyTopOf(vec3 s) {
  return mix(vec3(0.10, 0.11, 0.16), vec3(0.50, 0.60, 0.76), smoothstep(-0.08, 0.35, s.z));
}
vec3 skyColor(vec3 rd) {
  vec3 top = skyTopOf(sunDir) * 0.9;
  vec3 horizon = mix(top, vec3(0.86, 0.84, 0.8) * smoothstep(-0.08, 0.2, sunDir.z) + 0.04, 0.6);
  vec3 c = mix(horizon, top, sqrt(clamp(rd.z, 0.0, 1.0)));
  return c + sunColorOf(sunDir) * pow(max(dot(rd, sunDir), 0.0), 2000.0) * 3.0;
}
vec3 groundColor(vec3 p) {
  vec3 n = noise3(vec3(p.xy / 25000.0, 0.11));
  vec3 base = mix(vec3(0.16, 0.24, 0.11), vec3(0.34, 0.31, 0.22), smoothstep(0.3, 0.7, n.r));
  return base * (0.3 + 0.9 * max(sunDir.z, 0.0));
}
// 雲の後ろにある地面か空の色
vec3 backgroundColor(vec3 ro, vec3 rd) {
  if (rd.z < 0.0) {
    float t = -ro.z / rd.z;
    return mix(skyColor(vec3(rd.xy, 0.0)), groundColor(ro + rd * t), exp(-t / 80000.0));
  }
  return skyColor(rd);
}
`;

export const MARCH_GLSL = /* glsl */ `
uniform int steps;
uniform int lightSteps;
uniform int phaseMode;        // 0: 等方, 1: HG 1つ, 2: 2つのローブ
uniform float useMultiScatter;
uniform float usePowder;
uniform float useAmbient;
uniform int spacing;          // 0: 等間隔, 1: 2乗
uniform sampler2D blueNoiseTex;
uniform sampler2D whiteNoiseTex;

const float SIGMA = 0.035;
const float MAX_DIST = 60000.0;

// 画素ごとのずれ。0: なし, 1: ホワイトノイズ, 2: ブルーノイズ
float pixelNoise(vec2 fragCoord, int mode) {
  ivec2 ip = ivec2(mod(fragCoord, 64.0));
  if (mode == 1) return texelFetch(whiteNoiseTex, ip, 0).r;
  if (mode == 2) return texelFetch(blueNoiseTex, ip, 0).r;
  return 0.5;
}

// 高さ bottom〜top の平らな板を通る区間。地面で打ち切る
bool slabSegmentOf(vec3 ro, vec3 rd, float bottom, float top, out float t0, out float t1) {
  if (abs(rd.z) < 1e-6) {
    if (ro.z < bottom || ro.z > top) return false;
    t0 = 0.0;
    t1 = MAX_DIST;
  } else {
    float a = (bottom - ro.z) / rd.z;
    float b = (top - ro.z) / rd.z;
    t0 = max(min(a, b), 0.0);
    t1 = max(a, b);
  }
  if (rd.z < 0.0) t1 = min(t1, -ro.z / rd.z);
  t1 = min(t1, t0 + MAX_DIST);
  return t1 > t0;
}

// 低層（cloudBottom〜cloudTop）を通る区間
bool slabSegment(vec3 ro, vec3 rd, out float t0, out float t1) {
  return slabSegmentOf(ro, rd, cloudBottom, cloudTop, t0, t1);
}

float hg(float c, float g) {
  float g2 = g * g;
  return (1.0 - g2) / pow(1.0 + g2 - 2.0 * g * c, 1.5) / (4.0 * PI);
}

float phaseFunction(float c) {
  if (phaseMode == 0) return 1.0;
  if (phaseMode == 1) return hg(c, 0.75) * 4.0 * PI;
  return mix(hg(c, 0.75), hg(c, -0.25), 0.3) * 4.0 * PI;
}

// 区間 [t0, t1] を steps 歩でレイマーチする。bottom〜top はその層の高さ（光の計算に使う）
// integ  0: 区間の中で光が減ることを考えずにそのまま足す, 1: 区間ごとに積分して足す
// 戻り値は (雲の色, 透過率)。tAvg は雲までのおおよその距離
vec4 marchSegment(vec3 ro, vec3 rd, float t0, float t1, int stepCount, float bottom, float top,
                  float jitter, int integ, out float tAvg) {
  tAvg = 0.0;

  vec3 sunColor = sunColorOf(sunDir);
  vec3 skyTop = skyTopOf(sunDir);
  vec3 skyBottom = skyTop * vec3(0.55, 0.55, 0.6) + sunColor * 0.06;
  float phase = phaseFunction(dot(rd, sunDir));
  float lightStep = (top - bottom) / float(lightSteps) * 0.6;

  float len = t1 - t0;
  float T = 1.0;
  vec3 L = vec3(0.0);
  float prevT = t0;
  for (int i = 0; i < 256; i++) {
    if (i >= stepCount) break;
    float a = (float(i) + jitter) / float(stepCount);
    float t = t0 + len * (spacing == 1 ? a * a : a);
    float dt = t - prevT;
    prevT = t;
    if (dt <= 0.0) continue;
    vec3 p = ro + rd * t;
    float dens = cloudDensity(p, true);
    if (dens <= 0.0) continue;

    float od = 0.0;
    for (int j = 0; j < 16; j++) {
      if (j >= lightSteps) break;
      float sc = 1.0 + float(j) * 0.4;
      vec3 lp = p + sunDir * lightStep * (float(j) + jitter) * sc;
      od += cloudDensity(lp, j < 2) * lightStep * sc;
    }
    float sunTerm;
    if (useMultiScatter > 0.5) {
      sunTerm = 0.0;
      float aa = 1.0, bb = 1.0;
      for (int k = 0; k < 3; k++) {
        sunTerm += aa * exp(-od * SIGMA * bb);
        aa *= 0.5; bb *= 0.5;
      }
    } else {
      sunTerm = exp(-od * SIGMA);
    }
    float powder = usePowder > 0.5 ? mix(1.0, 1.0 - exp(-dens * 4.0), 0.5) : 1.0;
    float h = clamp((p.z - bottom) / (top - bottom), 0.0, 1.0);
    vec3 ambient = useAmbient > 0.5 ? mix(skyBottom, skyTop, h) * (0.6 + 0.4 * h) : vec3(0.0);
    vec3 lum = sunColor * sunTerm * phase * powder + ambient;

    float ext = dens * SIGMA;
    float tr = exp(-ext * dt);
    if (integ == 1) {
      L += T * lum * (1.0 - tr);
    } else {
      L += T * lum * ext * dt;
    }
    tAvg += t * T * (1.0 - tr);
    T *= tr;
    if (T < 0.01) break;
  }
  if (T < 1.0) tAvg /= (1.0 - T);
  return vec4(L, T);
}

// 低層だけをレイマーチする
vec4 marchClouds(vec3 ro, vec3 rd, float jitter, int integ, out float tAvg) {
  tAvg = 0.0;
  float t0, t1;
  if (!slabSegment(ro, rd, t0, t1)) return vec4(0.0, 0.0, 0.0, 1.0);
  return marchSegment(ro, rd, t0, t1, steps, cloudBottom, cloudTop, jitter, integ, tAvg);
}

// 上層の巻雲。厚みのない面として光を返す。t は面までの距離
vec4 cirrusSheet(vec3 ro, vec3 rd, out float t) {
  t = 0.0;
  if (highCoverage <= 0.0 || abs(rd.z) < 1e-6) return vec4(0.0, 0.0, 0.0, 1.0);
  t = (highAlt - ro.z) / rd.z;
  if (t <= 0.0 || (rd.z < 0.0 && ro.z + rd.z * t < 0.0)) return vec4(0.0, 0.0, 0.0, 1.0);
  float c = cirrusDensity(ro + rd * t);
  if (c <= 0.0) return vec4(0.0, 0.0, 0.0, 1.0);
  // 斜めに見るほど、雲の中を通る距離が長くなる
  float a = 1.0 - exp(-c * CIRRUS_DEPTH / max(abs(rd.z), 0.08));
  // 氷の粒は前方へ強く散乱するので、太陽の近くの巻雲は明るく光る
  float cosT = dot(rd, sunDir);
  float ph = min(mix(hg(cosT, 0.8), hg(cosT, -0.2), 0.3) * 4.0 * PI, 8.0);
  vec3 lum = sunColorOf(sunDir) * ph * 0.7 + skyTopOf(sunDir) * 1.1 + 0.04;
  return vec4(lum * a, 1.0 - a);
}

// 遠くの雲は空気の層に霞ませる。scale は霞む距離の目安
vec4 hazed(vec4 c, vec3 rd, float dist, float scale) {
  float alpha = 1.0 - c.a;
  if (alpha <= 0.0) return c;
  vec3 haze = skyColor(normalize(vec3(rd.xy, max(rd.z, 0.0)) + vec3(0.0, 0.0, 1e-4)));
  float fade = exp(-dist / scale);
  return vec4(mix(haze * alpha, c.rgb, fade), mix(1.0 - alpha * 0.85, c.a, fade));
}

// 低層・中層・上層を、視線が通る順に重ねる。layerMask の各ビットで層を選ぶ（1: 低層, 2: 中層, 4: 上層）
// haze が 0 のときは霞ませない
vec4 marchSky(vec3 ro, vec3 rd, float jitter, int layerMask, float haze) {
  float start[3] = float[3](0.0, 0.0, 0.0);
  float end[3] = float[3](0.0, 0.0, 0.0);
  int kind[3] = int[3](0, 0, 0);
  int n = 0;
  float s, e;
  if ((layerMask & 1) != 0 && coverage > 0.0 && slabSegmentOf(ro, rd, cloudBottom, cloudTop, s, e)) {
    start[n] = s; end[n] = e; kind[n] = 0; n++;
  }
  if ((layerMask & 2) != 0 && midCoverage > 0.0 && slabSegmentOf(ro, rd, midBottom, midTop, s, e)) {
    start[n] = s; end[n] = e; kind[n] = 1; n++;
  }
  vec4 cirrus = vec4(0.0, 0.0, 0.0, 1.0);
  float tc;
  if ((layerMask & 4) != 0) {
    cirrus = cirrusSheet(ro, rd, tc);
    if (cirrus.a < 1.0) { start[n] = tc; end[n] = tc; kind[n] = 2; n++; }
  }
  for (int i = 0; i < 2; i++) {
    for (int j = 0; j < 2; j++) {
      if (j + 1 < n && start[j + 1] < start[j]) {
        float ts = start[j]; start[j] = start[j + 1]; start[j + 1] = ts;
        float te = end[j]; end[j] = end[j + 1]; end[j + 1] = te;
        int tk = kind[j]; kind[j] = kind[j + 1]; kind[j + 1] = tk;
      }
    }
  }
  vec3 L = vec3(0.0);
  float T = 1.0;
  for (int k = 0; k < 3; k++) {
    if (k >= n) break;
    vec4 c;
    float dist;
    float scale;
    if (kind[k] == 0) {
      c = marchSegment(ro, rd, start[k], end[k], steps, cloudBottom, cloudTop, jitter, 1, dist);
      scale = 45000.0;
    } else if (kind[k] == 1) {
      c = marchSegment(ro, rd, start[k], end[k], steps / 2, midBottom, midTop, jitter, 1, dist);
      scale = 70000.0;
    } else {
      c = cirrus;
      dist = start[k];
      scale = 150000.0;
    }
    if (haze > 0.0) c = hazed(c, rd, dist, scale);
    L += T * c.rgb;
    T *= c.a;
    if (T < 0.01) break;
  }
  return vec4(L, T);
}
`;

// 雲の計算一式（ページの main() の前に置く）
export const CLOUD_GLSL = NOISE_GLSL + CAMERA_GLSL + DENSITY_GLSL + SCENE_GLSL + MARCH_GLSL;

// ===== パネル =====

export function bindRange(id, format, onInput) {
  const input = document.getElementById(id);
  const out = document.getElementById(`${id}Out`);
  const update = () => {
    const v = Number(input.value);
    if (out) out.textContent = format(v);
    onInput(v);
  };
  input.addEventListener("input", update);
  update();
  return input;
}

export function bindCheck(id, onChange) {
  const input = document.getElementById(id);
  const update = () => onChange(input.checked);
  input.addEventListener("change", update);
  update();
  return input;
}

export function bindSelect(id, onChange) {
  const input = document.getElementById(id);
  const update = () => onChange(input.value);
  input.addEventListener("change", update);
  update();
  return input;
}

export function setStatus(text) {
  const el = document.getElementById("status");
  if (el) el.textContent = text;
}

// ノイズの生成など、時間のかかる準備を最初の描画のあとで行う
export function afterFirstPaint(fn) {
  requestAnimationFrame(() => setTimeout(() => {
    try {
      fn();
    } catch (e) {
      console.error(e);
      setStatus(`表示できませんでした: ${e.message}`);
    }
  }, 30));
}
