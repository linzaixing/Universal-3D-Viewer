import * as THREE from "three";
import { OrbitControls } from "../vendor/controls/OrbitControls.js";
import { STLLoader } from "../vendor/loaders/STLLoader.js";
import { OBJLoader } from "../vendor/loaders/OBJLoader.js";
import { PLYLoader } from "../vendor/loaders/PLYLoader.js";
import { GLTFLoader } from "../vendor/loaders/GLTFLoader.js";

const PALETTE = ["#0b8888", "#e59b39", "#4c809f", "#bd7559", "#7c6bb0",
  "#5d9c59", "#c05661", "#64748b", "#2f8f83", "#a3702d"];
const LOADERS = {
  ".stl": new STLLoader(),
  ".obj": new OBJLoader(),
  ".ply": new PLYLoader(),
  ".glb": new GLTFLoader(),
  ".gltf": new GLTFLoader(),
};
const SH_C0 = 0.28209479177387814;

const viewport = document.getElementById("viewport");
const partsList = document.getElementById("parts-list");
const statusLine = document.getElementById("status-line");
const loadState = document.getElementById("load-state");
const explodeSlider = document.getElementById("explode-slider");
const explodeOutput = document.getElementById("explode-output");
const explodeDistanceInput = document.getElementById("explode-distance");
const explodeMaxInput = document.getElementById("explode-max");
const explodeModeSelect = document.getElementById("explode-mode");
const splitPartsButton = document.getElementById("split-parts");
const moveToggle = document.getElementById("move-toggle");

const scene = new THREE.Scene();
scene.background = new THREE.Color("#eef2f3");
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance", preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
const camera = new THREE.PerspectiveCamera(40, 1, 0.05, 20000);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.09;
controls.screenSpacePanning = true;
let renderDirty = true;
function markDirty() { renderDirty = true; }
controls.addEventListener("change", markDirty);
renderer.domElement.setAttribute("role", "img");
renderer.domElement.setAttribute("aria-label", "三维模型视口：拖动旋转，滚轮缩放");
viewport.appendChild(renderer.domElement);
scene.add(new THREE.HemisphereLight("#ffffff", "#8fa6ad", 2.2));
const key = new THREE.DirectionalLight("#ffffff", 2.6);
key.position.set(120, 160, 90);
scene.add(key);
const fill = new THREE.DirectionalLight("#dceaf5", 1.0);
fill.position.set(-110, 40, -80);
scene.add(fill);
const grid = new THREE.GridHelper(200, 40, "#a9bcc2", "#d7e1e4");
grid.material.transparent = true;
grid.material.opacity = 0.5;
scene.add(grid);
const modelRoot = new THREE.Group();
scene.add(modelRoot);

const parts = [];
let selected = null;
let moveMode = false;
let dragging = null;
let colorIndex = 0;
let exactExplodeMm = 0;
let assemblyCache = {
  center: new THREE.Vector3(),
  span: 50,
  maxRadius: 1,
  axisHalfSpan: { x: 1, y: 1, z: 1 },
};
const raycaster = new THREE.Raycaster();
const pointerNdc = new THREE.Vector2();

function nextColor() {
  const color = PALETTE[colorIndex % PALETTE.length];
  colorIndex += 1;
  return color;
}

function setStatus(text) {
  statusLine.textContent = text;
}

function trianglesOf(geometry) {
  return geometry.index ? geometry.index.count / 3 : geometry.attributes.position.count / 3;
}

// ---------------- 3DGS PLY Parser & WebGL2 SH0..SH4 Renderer ----------------

function parsePlyHeader(buffer) {
  const bytes = new Uint8Array(buffer);
  let endHeaderIdx = -1;
  let lineStart = 0;
  const decoder = new TextDecoder("ascii");
  const limit = Math.min(bytes.length, 65536);
  for (let i = 0; i < limit; i++) {
    if (bytes[i] === 10) {
      const line = decoder.decode(bytes.subarray(lineStart, i)).trim();
      if (line === "end_header") {
        endHeaderIdx = i + 1;
        break;
      }
      lineStart = i + 1;
    }
  }
  if (endHeaderIdx < 0) return null;
  const headerText = decoder.decode(bytes.subarray(0, endHeaderIdx));
  const lines = headerText.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (lines[0] !== "ply") return null;
  let binary = false;
  let vertexCount = 0;
  let fov = 65;
  let initialNear = null;
  let initialW2c = null;
  const props = [];
  let inVertex = false;
  for (const line of lines) {
    const w = line.split(/\s+/);
    if (w[0] === "format") binary = w[1] === "binary_little_endian";
    else if (w[0] === "comment" && w[1] === "openpano_fov") fov = parseFloat(w[2]) || 65;
    else if (w[0] === "comment" && w[1] === "openpano_near") initialNear = parseFloat(w[2]);
    else if (w[0] === "comment" && w[1] === "openpano_w2c" && w.length === 14) {
      initialW2c = new Float32Array(12);
      for (let i = 0; i < 12; i++) initialW2c[i] = parseFloat(w[i + 2]);
    } else if (w[0] === "element") {
      inVertex = w[1] === "vertex";
      if (inVertex) vertexCount = parseInt(w[2], 10);
    } else if (w[0] === "property" && inVertex) {
      props.push({ type: w[1], name: w[w.length - 1] });
    }
  }
  const propNames = props.map(p => p.name);
  const need = ["x", "y", "z", "f_dc_0", "f_dc_1", "f_dc_2", "opacity",
    "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"];
  const isGaussian = vertexCount > 0 && need.every(n => propNames.includes(n));
  return { endHeaderIdx, binary, vertexCount, fov, initialNear, initialW2c, props, propNames, isGaussian };
}

function parseGaussianPly(buffer, header) {
  const { endHeaderIdx, binary, vertexCount, propNames } = header;
  const need = ["x", "y", "z", "f_dc_0", "f_dc_1", "f_dc_2", "opacity",
    "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"];
  const idx = need.map(n => propNames.indexOf(n));
  const restIdx = [];
  for (let i = 0; i < 72; i++) {
    const p = propNames.indexOf(`f_rest_${i}`);
    if (p < 0) break;
    restIdx.push(p);
  }
  let shDegree = 0;
  if (restIdx.length === 9) shDegree = 1;
  else if (restIdx.length === 24) shDegree = 2;
  else if (restIdx.length === 45) shDegree = 3;
  else if (restIdx.length === 72) shDegree = 4;
  const restCount = shDegree > 0 ? restIdx.length : 0;

  const data = new Float32Array(vertexCount * 14);
  const shRest = restCount > 0 ? new Float32Array(vertexCount * restCount) : null;
  if (binary) {
    const dv = new DataView(buffer, endHeaderIdx);
    const rowBytes = propNames.length * 4;
    for (let i = 0; i < vertexCount; i++) {
      const off = i * rowBytes;
      for (let k = 0; k < 14; k++) data[i * 14 + k] = dv.getFloat32(off + idx[k] * 4, true);
      if (shRest) {
        for (let k = 0; k < restCount; k++) shRest[i * restCount + k] = dv.getFloat32(off + restIdx[k] * 4, true);
      }
    }
  } else {
    const body = new TextDecoder("ascii").decode(new Uint8Array(buffer, endHeaderIdx)).trim().split(/\r?\n/);
    for (let i = 0; i < vertexCount; i++) {
      const cols = body[i].trim().split(/\s+/);
      for (let k = 0; k < 14; k++) data[i * 14 + k] = parseFloat(cols[idx[k]]);
      if (shRest) {
        for (let k = 0; k < restCount; k++) shRest[i * restCount + k] = parseFloat(cols[restIdx[k]]);
      }
    }
  }
  return {
    data,
    shRest,
    shDegree,
    count: vertexCount,
    fov: header.fov,
    initialNear: header.initialNear,
    initialW2c: header.initialW2c,
  };
}

class SplatDepthSorter {
  constructor(n) {
    this.order = new Uint32Array(n);
    this.scratch = new Uint32Array(n);
    this.keys = new Uint32Array(n);
    this.orderFloats = new Float32Array(n);
    this.bins = new Int32Array(256);
    this.fbuf = new ArrayBuffer(4);
    this.f32 = new Float32Array(this.fbuf);
    this.u32 = new Uint32Array(this.fbuf);
  }
  sort(data, n, w2c, near) {
    let count = 0;
    const { order, scratch, keys, bins, f32, u32, orderFloats } = this;
    const w8 = w2c[8], w9 = w2c[9], w10 = w2c[10], w11 = w2c[11];
    for (let i = 0; i < n; i++) {
      const b = i * 14;
      const z = w8 * data[b] + w9 * data[b + 1] + w10 * data[b + 2] + w11;
      if (!Number.isFinite(z) || z <= near) continue;
      f32[0] = z;
      keys[i] = (~u32[0]) >>> 0;
      order[count++] = i;
    }
    let src = order, dst = scratch;
    for (let shift = 0; shift < 32; shift += 8) {
      bins.fill(0);
      for (let i = 0; i < count; i++) bins[(keys[src[i]] >>> shift) & 255]++;
      let sum = 0;
      for (let b = 0; b < 256; b++) { const c = bins[b]; bins[b] = sum; sum += c; }
      for (let i = 0; i < count; i++) {
        const id = src[i];
        dst[bins[(keys[id] >>> shift) & 255]++] = id;
      }
      const tmp = src; src = dst; dst = tmp;
    }
    for (let i = 0; i < count; i++) orderFloats[i] = src[i];
    return count;
  }
}

function buildSplatVertexShader(degree) {
  const hasSh = degree > 0;
  const restPerCh = (degree + 1) * (degree + 1) - 1;
  const texelsPerSplat = hasSh ? Math.ceil((restPerCh * 3) / 4) : 0;

  let shBlock = "";
  if (hasSh) {
    const deg2 = degree >= 2 ? `
  b[3] = 1.092548462 * x * z;
  b[4] = 1.092548468 * x * y;
  b[5] = -0.315391572 * zz + 0.630783140 * yy - 0.315391569 * xx;
  b[6] = 1.092548460 * y * z;
  b[7] = 0.546274218 * zz - 0.546274231 * xx;` : "";
    const deg3 = degree >= 3 ? `
  b[8]  = 1.770130771 * x * zz - 0.590043581 * x * xx;
  b[9]  = 2.890611461 * x * y * z;
  b[10] = -0.457045790 * x * zz + 1.828183212 * x * yy - 0.457045810 * x * xx;
  b[11] = -1.119529099 * y * zz + 0.746352659 * y * yy - 1.119528902 * xx * y;
  b[12] = -0.457045772 * zz * z + 1.828183186 * yy * z - 0.457045838 * xx * z;
  b[13] = 1.445305705 * y * zz - 1.445305771 * xx * y;
  b[14] = 0.590043599 * zz * z - 1.770130841 * xx * z;` : "";
    const deg4 = degree >= 4 ? `
  float x4 = xx * xx, y4 = yy * yy, z4 = zz * zz;
  b[15] = 2.503343012 * x * z * zz - 2.503343046 * xx * x * z;
  b[16] = 5.310392383 * x * y * zz - 1.770130830 * xx * x * y;
  b[17] = -0.946174635 * x * z * zz + 5.677048238 * x * yy * z - 0.946174823 * xx * x * z;
  b[18] = -2.007139952 * x * y * zz + 2.676186419 * x * y * yy - 2.007139583 * xx * x * y;
  b[19] = 0.317356625 * z4 - 2.538853167 * yy * zz + 0.846284331 * y4 + 0.634713368 * xx * zz - 2.538853123 * xx * yy + 0.317356670 * x4;
  b[20] = -2.007139742 * y * z * zz + 2.676186248 * y * yy * z - 2.007139530 * xx * y * z;
  b[21] = -0.473087357 * z4 + 2.838523991 * yy * zz - 2.838524135 * xx * yy + 0.473087343 * x4;
  b[22] = 1.770130698 * y * z * zz - 5.310392555 * xx * y * z;
  b[23] = 0.625835725 * z4 - 3.755014260 * xx * zz + 0.625835673 * x4;` : "";
    shBlock = `
uniform highp sampler2D uShData;
uniform int uShWidth;
uniform vec3 uCamPosLocal;
float readSh(int base, int idx) {
  int t = base + (idx >> 2);
  vec4 v = texelFetch(uShData, ivec2(t % uShWidth, t / uShWidth), 0);
  int m = idx & 3;
  return m == 0 ? v.x : (m == 1 ? v.y : (m == 2 ? v.z : v.w));
}
vec3 evalSh(int splatIdx, vec3 dir) {
  int base = splatIdx * ${texelsPerSplat};
  float x = dir.x, y = dir.y, z = dir.z;
  ${degree >= 2 ? "float xx = x * x, yy = y * y, zz = z * z;" : ""}
  float b[${restPerCh}];
  b[0] = 0.488602512 * x;
  b[1] = 0.488602512 * y;
  b[2] = 0.488602512 * z;${deg2}${deg3}${deg4}
  vec3 acc = vec3(0.0);
  for (int k = 0; k < ${restPerCh}; k++) {
    float bk = b[k];
    acc.r += readSh(base, k) * bk;
    acc.g += readSh(base, ${restPerCh} + k) * bk;
    acc.b += readSh(base, ${restPerCh * 2} + k) * bk;
  }
  return acc;
}`;
  }

  return `precision highp float;
in vec2 aCorner;
in float aIndex;
uniform highp sampler2D uData;
uniform int uDataWidth;
uniform vec4 uW[3];
uniform vec2 uRes;
uniform float uFocal, uNear, uOpacityScale, uSelected;
out vec2 vLocal;
flat out vec4 vColor;
bool finite1(float x) { return !isnan(x) && !isinf(x); }
void rejectSplat() { gl_Position = vec4(2., 2., 0., 1.); vLocal = vec2(0.); vColor = vec4(0.); }${shBlock}
void main() {
  int idx = int(aIndex + 0.5);
  int base = idx * 4;
  ivec2 uv = ivec2(base % uDataWidth, base / uDataWidth);
  vec4 d0 = texelFetch(uData, uv, 0);
  vec4 d1 = texelFetch(uData, uv + ivec2(1, 0), 0);
  vec4 d2 = texelFetch(uData, uv + ivec2(2, 0), 0);
  vec4 d3 = texelFetch(uData, uv + ivec2(3, 0), 0);
  vec3 aPos = d0.xyz;
  vec3 aCovA = vec3(d0.w, d1.xy);
  vec3 aCovB = vec3(d1.zw, d2.x);
  vec4 aColor = vec4(d2.yzw, d3.x * uOpacityScale);
  vec4 p = vec4(aPos, 1.0);
  vec3 t = vec3(dot(uW[0], p), dot(uW[1], p), dot(uW[2], p));
  if (!finite1(t.z) || t.z <= uNear || aColor.a < 1.0 / 255.0) { rejectSplat(); return; }
  vec2 center = 0.5 * uRes + uFocal * t.xy / t.z;
  vec2 limit = 1.3 * 0.5 * uRes / uFocal;
  vec2 ratio = clamp(t.xy / t.z, -limit, limit);
  vec3 jx = (uFocal / t.z) * (uW[0].xyz - ratio.x * uW[2].xyz);
  vec3 jy = (uFocal / t.z) * (uW[1].xyz - ratio.y * uW[2].xyz);
  mat3 sigma = mat3(
    aCovA.x, aCovA.y, aCovA.z,
    aCovA.y, aCovB.x, aCovB.y,
    aCovA.z, aCovB.y, aCovB.z
  );
  float a = dot(jx, sigma * jx) + 0.3;
  float b = dot(jx, sigma * jy);
  float c = dot(jy, sigma * jy) + 0.3;
  if (!finite1(a) || !finite1(b) || !finite1(c) || a <= 0.0 || c <= 0.0) { rejectSplat(); return; }
  float s = max(max(a, c), abs(b));
  float an = a / s, bn = b / s, cn = c / s;
  float ln = 0.5 * (an + cn + length(vec2(an - cn, 2.0 * bn)));
  float l1 = max(0.3, s * ln);
  float l2 = max(0.3, s * max(0.0, an * cn - bn * bn) / ln);
  vec2 e = abs(bn) > 1e-6 ? normalize(vec2(bn, ln - an)) : (an >= cn ? vec2(1.0, 0.0) : vec2(0.0, 1.0));
  vec2 axis1 = e * sqrt(l1);
  vec2 axis2 = vec2(-e.y, e.x) * sqrt(l2);
  vec2 extent = 3.0 * (abs(axis1) + abs(axis2));
  float maxDim = 0.35 * max(uRes.x, uRes.y);
  float peakExt = max(extent.x, extent.y);
  if (peakExt > maxDim) {
    float k = maxDim / peakExt;
    axis1 *= k; axis2 *= k; extent *= k;
  }
  if (any(isnan(center)) || any(isinf(center)) || any(isinf(extent))
      || peakExt < 0.25
      || any(lessThan(center + extent, vec2(0.0))) || any(greaterThan(center - extent, uRes))) {
    rejectSplat(); return;
  }
  vLocal = 3.0 * aCorner;
  ${hasSh ? "aColor.rgb = max(vec3(0.0), aColor.rgb + evalSh(idx, normalize(aPos - uCamPosLocal)));" : ""}
  if (uSelected > 0.5) {
    aColor.rgb = mix(aColor.rgb, vec3(1.0, 0.62, 0.12), 0.14);
  }
  vColor = vec4(clamp(aColor.rgb, 0.0, 1.0), aColor.a);
  vec2 pixel = center + axis1 * vLocal.x + axis2 * vLocal.y;
  gl_Position = vec4(2.0 * pixel.x / uRes.x - 1.0, 1.0 - 2.0 * pixel.y / uRes.y, 0.0, 1.0);
}`;
}

const SPLAT_FS = `precision highp float;
in vec2 vLocal;
flat in vec4 vColor;
out vec4 outColor;
void main() {
  float r2 = dot(vLocal, vLocal);
  if (r2 > 9.0) discard;
  float alpha = min(0.99, vColor.a * exp(-0.5 * r2));
  if (alpha < 1.0 / 255.0) discard;
  outColor = vec4(vColor.rgb * alpha, alpha);
}`;

function describeShPipeline(degree, count) {
  const restPerCh = (degree + 1) * (degree + 1) - 1;
  const texelsPerSplat = degree > 0 ? Math.ceil((restPerCh * 3) / 4) : 0;
  const bytesPerSplat = texelsPerSplat * 16;
  const shMiB = (count * bytesPerSplat) / 1048576;
  const labels = {
    0: "SH0 漫反射管线（无高阶纹理与视线求值）",
    1: "SH1 线性视角管线（3 项线性基函数）",
    2: "SH2 二阶视角管线（8 项方向基函数）",
    3: "SH3 三阶视角管线（15 项方向基函数）",
    4: "SH4 完整球谐管线（24 项高阶反射）",
  };
  return {
    degree,
    restPerCh,
    texelsPerSplat,
    bytesPerSplat,
    shMiB,
    summary: `${labels[degree] || `SH${degree}`} · ${texelsPerSplat} texels/点 (${bytesPerSplat} B/点, 共 ${shMiB.toFixed(1)} MiB)`,
  };
}

function buildSplatTextureForDegree(shRest, count, maxDegree, activeDegree, maxTex) {
  if (!shRest || activeDegree <= 0) {
    const dummy = new THREE.DataTexture(new Float32Array(4), 1, 1, THREE.RGBAFormat, THREE.FloatType);
    dummy.minFilter = THREE.NearestFilter;
    dummy.magFilter = THREE.NearestFilter;
    dummy.generateMipmaps = false;
    dummy.needsUpdate = true;
    return { tex: dummy, shW: 1 };
  }
  const maxRestPerCh = (maxDegree + 1) * (maxDegree + 1) - 1;
  const activeRestPerCh = (activeDegree + 1) * (activeDegree + 1) - 1;
  const activeFloatsPerSplat = activeRestPerCh * 3;
  const texelsPerSplat = Math.ceil(activeFloatsPerSplat / 4);
  const shW = maxTex;
  const shH = Math.ceil((count * texelsPerSplat) / shW);
  const shBuf = new Float32Array(shW * shH * 4);
  const srcStride = maxRestPerCh * 3;
  for (let i = 0; i < count; i++) {
    const srcBase = i * srcStride;
    const dstBase = i * texelsPerSplat * 4;
    for (let ch = 0; ch < 3; ch++) {
      const chSrc = srcBase + ch * maxRestPerCh;
      const chDst = dstBase + ch * activeRestPerCh;
      for (let k = 0; k < activeRestPerCh; k++) {
        shBuf[chDst + k] = shRest[chSrc + k];
      }
    }
  }
  const tex = new THREE.DataTexture(shBuf, shW, shH, THREE.RGBAFormat, THREE.FloatType);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return { tex, shW };
}

function createSplatMaterialForDegree(degree, dataTex, texW, shTex, shW, opacityScale, selectedFlag) {
  const uniforms = {
    uData: { value: dataTex },
    uDataWidth: { value: texW },
    uW: { value: [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()] },
    uRes: { value: new THREE.Vector2(800, 600) },
    uFocal: { value: 600 },
    uNear: { value: 0.01 },
    uOpacityScale: { value: opacityScale },
    uSelected: { value: selectedFlag },
  };
  if (degree > 0) {
    uniforms.uShData = { value: shTex };
    uniforms.uShWidth = { value: shW };
    uniforms.uCamPosLocal = { value: new THREE.Vector3() };
  }
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: buildSplatVertexShader(degree),
    fragmentShader: SPLAT_FS,
    uniforms,
    transparent: true,
    side: THREE.DoubleSide,
    forceSinglePass: true,
    depthTest: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  });
}

function createGaussianSplatGroup(parsed) {
  const { data, shRest, shDegree: maxDegree, count } = parsed;
  const maxTex = Math.min(2048, renderer.capabilities.maxTextureSize || 2048);
  const texW = Math.max(4, Math.floor(Math.min(maxTex, count * 4) / 4) * 4);
  const texH = Math.ceil((count * 4) / texW);
  const texels = new Float32Array(texW * texH * 4);
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (let i = 0; i < count; i++) {
    const b = i * 14, d = i * 16;
    const px = data[b], py = data[b + 1], pz = data[b + 2];
    let qw = data[b + 10], qx = data[b + 11], qy = data[b + 12], qz = data[b + 13];
    const qn = Math.hypot(qw, qx, qy, qz) || 1;
    qw /= qn; qx /= qn; qy /= qn; qz /= qn;
    const r00 = 1 - 2 * (qy * qy + qz * qz), r01 = 2 * (qx * qy - qw * qz), r02 = 2 * (qx * qz + qw * qy);
    const r10 = 2 * (qx * qy + qw * qz), r11 = 1 - 2 * (qx * qx + qz * qz), r12 = 2 * (qy * qz - qw * qx);
    const r20 = 2 * (qx * qz - qw * qy), r21 = 2 * (qy * qz + qw * qx), r22 = 1 - 2 * (qx * qx + qy * qy);
    const sx = Math.exp(2 * data[b + 7]), sy = Math.exp(2 * data[b + 8]), sz = Math.exp(2 * data[b + 9]);
    texels[d] = px; texels[d + 1] = py; texels[d + 2] = pz;
    texels[d + 3] = r00 * r00 * sx + r01 * r01 * sy + r02 * r02 * sz;
    texels[d + 4] = r00 * r10 * sx + r01 * r11 * sy + r02 * r12 * sz;
    texels[d + 5] = r00 * r20 * sx + r01 * r21 * sy + r02 * r22 * sz;
    texels[d + 6] = r10 * r10 * sx + r11 * r11 * sy + r12 * r12 * sz;
    texels[d + 7] = r10 * r20 * sx + r11 * r21 * sy + r12 * r22 * sz;
    texels[d + 8] = r20 * r20 * sx + r21 * r21 * sy + r22 * r22 * sz;
    texels[d + 9] = Math.max(0, 0.5 + SH_C0 * data[b + 3]);
    texels[d + 10] = Math.max(0, 0.5 + SH_C0 * data[b + 4]);
    texels[d + 11] = Math.max(0, 0.5 + SH_C0 * data[b + 5]);
    texels[d + 12] = 1 / (1 + Math.exp(-data[b + 6]));
    const rad = Math.min(2.0, 3 * Math.exp(Math.max(data[b + 7], data[b + 8], data[b + 9])));
    if (px - rad < minX) minX = px - rad; if (px + rad > maxX) maxX = px + rad;
    if (py - rad < minY) minY = py - rad; if (py + rad > maxY) maxY = py + rad;
    if (pz - rad < minZ) minZ = pz - rad; if (pz + rad > maxZ) maxZ = pz + rad;
  }

  const dataTex = new THREE.DataTexture(texels, texW, texH, THREE.RGBAFormat, THREE.FloatType);
  dataTex.minFilter = THREE.NearestFilter;
  dataTex.magFilter = THREE.NearestFilter;
  dataTex.generateMipmaps = false;
  dataTex.needsUpdate = true;

  let activeDegree = maxDegree;
  let { tex: shTex, shW } = buildSplatTextureForDegree(shRest, count, maxDegree, activeDegree, maxTex);

  const sorter = new SplatDepthSorter(count);
  const geom = new THREE.InstancedBufferGeometry();
  geom.setAttribute("aCorner", new THREE.BufferAttribute(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), 2));
  geom.setIndex([0, 1, 2, 2, 1, 3]);
  const indexAttr = new THREE.InstancedBufferAttribute(sorter.orderFloats, 1);
  indexAttr.setUsage(THREE.DynamicDrawUsage);
  geom.setAttribute("aIndex", indexAttr);
  geom.instanceCount = count;
  geom.boundingBox = new THREE.Box3(new THREE.Vector3(minX, minY, minZ), new THREE.Vector3(maxX, maxY, maxZ));
  geom.boundingSphere = new THREE.Sphere();
  geom.boundingBox.getBoundingSphere(geom.boundingSphere);

  let mat = createSplatMaterialForDegree(activeDegree, dataTex, texW, shTex, shW, 1.0, 0.0);
  const mesh = new THREE.Mesh(geom, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 10;
  mesh.rotation.x = Math.PI;
  mesh.userData.isGaussianSplat = true;
  mesh.userData.splatCount = count;
  mesh.userData.maxShDegree = maxDegree;
  mesh.userData.shDegree = activeDegree;
  mesh.userData.disposeSplat = () => {
    dataTex.dispose();
    if (shTex) shTex.dispose();
  };

  const w2cMat = new THREE.Matrix4();
  const invMat = new THREE.Matrix4();
  const w2cRowMajor = new Float32Array(12);
  const drawSize = new THREE.Vector2();
  const camLocal = new THREE.Vector3();
  const prevW2c = new Float32Array(12);
  let hasSorted = false;

  function switchShDegree(nextDegree) {
    const clamped = Math.max(0, Math.min(maxDegree, Number(nextDegree) | 0));
    if (clamped === activeDegree) return describeShPipeline(activeDegree, count);
    const prevOpacity = mat.uniforms.uOpacityScale.value;
    const prevSel = mat.uniforms.uSelected.value;
    if (shTex) shTex.dispose();
    mat.dispose();
    activeDegree = clamped;
    ({ tex: shTex, shW } = buildSplatTextureForDegree(shRest, count, maxDegree, activeDegree, maxTex));
    mat = createSplatMaterialForDegree(activeDegree, dataTex, texW, shTex, shW, prevOpacity, prevSel);
    mesh.material = mat;
    mesh.userData.shDegree = activeDegree;
    wrapper.userData.shDegree = activeDegree;
    return describeShPipeline(activeDegree, count);
  }

  function updateSplatForCamera(r, cam) {
    mesh.updateWorldMatrix(true, false);
    cam.updateMatrixWorld();
    w2cMat.multiplyMatrices(cam.matrixWorldInverse, mesh.matrixWorld);
    const e = w2cMat.elements;
    w2cRowMajor[0] = e[0];  w2cRowMajor[1] = e[4];  w2cRowMajor[2] = e[8];   w2cRowMajor[3] = e[12];
    w2cRowMajor[4] = -e[1]; w2cRowMajor[5] = -e[5]; w2cRowMajor[6] = -e[9];  w2cRowMajor[7] = -e[13];
    w2cRowMajor[8] = -e[2]; w2cRowMajor[9] = -e[6]; w2cRowMajor[10] = -e[10]; w2cRowMajor[11] = -e[14];

    let changed = !hasSorted;
    if (!changed) {
      for (let i = 0; i < 12; i++) {
        if (Math.abs(w2cRowMajor[i] - prevW2c[i]) > 1e-5) { changed = true; break; }
      }
    }
    if (changed) {
      prevW2c.set(w2cRowMajor);
      hasSorted = true;
      const nearClip = (Number.isFinite(parsed.initialNear) && parsed.initialNear > 0)
        ? Math.min(cam.near, parsed.initialNear)
        : Math.max(1e-4, cam.near);
      const visibleCount = sorter.sort(data, count, w2cRowMajor, nearClip);
      geom.instanceCount = visibleCount;
      indexAttr.needsUpdate = true;
    }

    r.getDrawingBufferSize(drawSize);
    mat.uniforms.uRes.value.copy(drawSize);
    mat.uniforms.uFocal.value = drawSize.y * 0.5 / Math.tan(THREE.MathUtils.degToRad(cam.fov) * 0.5);
    mat.uniforms.uNear.value = Math.max(1e-4, cam.near);
    mat.uniforms.uW.value[0].set(w2cRowMajor[0], w2cRowMajor[1], w2cRowMajor[2], w2cRowMajor[3]);
    mat.uniforms.uW.value[1].set(w2cRowMajor[4], w2cRowMajor[5], w2cRowMajor[6], w2cRowMajor[7]);
    mat.uniforms.uW.value[2].set(w2cRowMajor[8], w2cRowMajor[9], w2cRowMajor[10], w2cRowMajor[11]);
    if (mat.uniforms.uCamPosLocal) {
      invMat.copy(mesh.matrixWorld).invert();
      camLocal.copy(cam.position).applyMatrix4(invMat);
      mat.uniforms.uCamPosLocal.value.copy(camLocal);
    }
  }

  const wrapper = new THREE.Group();
  wrapper.add(mesh);
  wrapper.userData.isGaussianSplat = true;
  wrapper.userData.splatCount = count;
  wrapper.userData.maxShDegree = maxDegree;
  wrapper.userData.shDegree = activeDegree;
  wrapper.userData.initialW2c = parsed.initialW2c;
  wrapper.userData.initialFov = parsed.fov;
  wrapper.userData.prepareSplat = updateSplatForCamera;
  wrapper.userData.setShDegree = switchShDegree;
  return wrapper;
}

// ---------------- Parts, Explode & Assembly Cache ----------------

function registerPart(name, object3d) {
  const meshes = [];
  object3d.updateWorldMatrix(true, true);
  object3d.traverse(node => {
    if (!node.isMesh) return;
    if (!node.geometry.boundingBox) node.geometry.computeBoundingBox();
    meshes.push(node);
  });
  if (!meshes.length) return null;
  const isSplat = !!object3d.userData.isGaussianSplat || meshes.some(m => m.userData.isGaussianSplat);
  const color = nextColor();
  if (!isSplat) {
    for (const mesh of meshes) {
      mesh.material = new THREE.MeshStandardMaterial({
        color, metalness: 0.08, roughness: 0.62,
        side: THREE.DoubleSide,
      });
    }
  }
  const box = new THREE.Box3().setFromObject(object3d);
  const center = box.getCenter(new THREE.Vector3());
  const splatCount = isSplat
    ? meshes.reduce((sum, m) => sum + (m.userData.splatCount || 0), 0)
    : 0;
  const shDegree = isSplat
    ? Math.max(0, ...meshes.map(m => m.userData.shDegree || 0))
    : 0;
  const maxShDegree = isSplat
    ? Math.max(0, ...meshes.map(m => m.userData.maxShDegree ?? (m.userData.shDegree || 0)))
    : 0;
  const renderStructure = isSplat ? describeShPipeline(shDegree, splatCount) : null;
  const part = {
    id: `part-${parts.length}`,
    name,
    object: object3d,
    color,
    basePosition: object3d.position.clone(),
    userOffset: new THREE.Vector3(),
    baseBox: box.clone(),
    center0: center.clone(),
    triangles: isSplat ? 0 : meshes.reduce((sum, mesh) => sum + trianglesOf(mesh.geometry), 0),
    splatCount,
    shDegree,
    maxShDegree,
    renderStructure,
    isSplat,
    initialW2c: object3d.userData.initialW2c || null,
    initialFov: object3d.userData.initialFov || null,
    opacity: 1.0,
  };
  object3d.userData.partId = part.id;
  for (const mesh of meshes) mesh.userData.partId = part.id;
  parts.push(part);
  modelRoot.add(object3d);
  return part;
}

function rebuildAssemblyCache() {
  if (!parts.length) {
    assemblyCache = {
      center: new THREE.Vector3(),
      span: 50,
      maxRadius: 1,
      axisHalfSpan: { x: 1, y: 1, z: 1 },
    };
    return assemblyCache;
  }
  const box = new THREE.Box3();
  for (const part of parts) box.union(part.baseBox);
  const center = box.getCenter(new THREE.Vector3());
  const sizeVec = box.isEmpty() ? new THREE.Vector3(50, 50, 50) : box.getSize(new THREE.Vector3());
  const span = Math.max(sizeVec.length(), 1e-3);
  let maxRadius = 0;
  const axisMax = { x: 0, y: 0, z: 0 };
  for (const part of parts) {
    maxRadius = Math.max(maxRadius, part.center0.distanceTo(center));
    axisMax.x = Math.max(axisMax.x, Math.abs(part.center0.x - center.x));
    axisMax.y = Math.max(axisMax.y, Math.abs(part.center0.y - center.y));
    axisMax.z = Math.max(axisMax.z, Math.abs(part.center0.z - center.z));
  }
  assemblyCache = {
    center,
    span,
    maxRadius: Math.max(maxRadius, 1e-4),
    axisHalfSpan: {
      x: Math.max(axisMax.x, 1e-4),
      y: Math.max(axisMax.y, 1e-4),
      z: Math.max(axisMax.z, 1e-4),
    },
  };
  return assemblyCache;
}

function formatDist(mm) {
  if (mm >= 100) return mm.toFixed(1);
  if (mm >= 10) return mm.toFixed(1);
  return mm.toFixed(2);
}

function syncDefaultExplodeMax() {
  const { span } = rebuildAssemblyCache();
  const autoMax = Number(Math.max(0.05, span * 0.55).toPrecision(3));
  explodeMaxInput.value = String(autoMax);
  exactExplodeMm = (Number(explodeSlider.value) / 100) * autoMax;
  syncExplodeReadout();
}

function syncExplodeReadout() {
  const maxDist = Math.max(1e-4, Number(explodeMaxInput.value) || 50);
  const pct = Math.min(100, Math.max(0, (exactExplodeMm / maxDist) * 100));
  explodeSlider.value = String(pct);
  explodeOutput.textContent = `${Math.round(pct)}% · ${formatDist(exactExplodeMm)} mm`;
  explodeDistanceInput.value = formatDist(exactExplodeMm);
}

function applyTransforms() {
  markDirty();
  const dist = exactExplodeMm;
  const mode = explodeModeSelect.value;
  const { center, maxRadius, axisHalfSpan } = assemblyCache;
  if (mode === "x" || mode === "y" || mode === "z") {
    const half = axisHalfSpan[mode];
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const delta = part.center0[mode] - center[mode];
      const normalized = Math.abs(delta) > 1e-6 ? delta / half : 0;
      const shift = new THREE.Vector3();
      shift[mode] = normalized * dist;
      part.object.position.copy(part.basePosition).add(part.userOffset).add(shift);
    }
    return;
  }
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const offset = part.center0.clone().sub(center);
    const radius = offset.length();
    if (radius < 1e-6) offset.set(0, 1, 0);
    else offset.divideScalar(radius);
    const amount = mode === "radial-prop"
      ? dist * (radius / maxRadius)
      : dist;
    part.object.position.copy(part.basePosition)
      .add(part.userOffset)
      .addScaledVector(offset, amount);
  }
}

function disposePartObject(object3d) {
  modelRoot.remove(object3d);
  object3d.traverse(node => {
    if (node.userData?.disposeSplat) node.userData.disposeSplat();
    if (node.isMesh) {
      node.geometry.dispose();
      node.material.dispose();
    }
  });
}

function reindexParts() {
  parts.forEach((p, idx) => {
    p.id = `part-${idx}`;
    p.object.userData.partId = p.id;
    p.object.traverse(node => { if (node.isMesh) node.userData.partId = p.id; });
  });
}

function removePart(idOrName) {
  const index = parts.findIndex(p => p.id === idOrName || p.name === idOrName);
  if (index < 0) return false;
  const [removed] = parts.splice(index, 1);
  disposePartObject(removed.object);
  if (selected === removed) {
    selected = parts[Math.min(index, parts.length - 1)] || null;
  }
  reindexParts();
  rebuildAssemblyCache();
  if (!parts.length) {
    colorIndex = 0;
    exactExplodeMm = 0;
    explodeMaxInput.value = "50";
    syncExplodeReadout();
    moveMode = false;
    moveToggle.setAttribute("aria-pressed", "false");
    controls.enabled = true;
    refreshPartsList();
    selectPart(null);
    setStatus("未加载模型");
    return true;
  }
  refreshPartsList();
  applyTransforms();
  selectPart(selected ? selected.id : null);
  return true;
}

function refreshPartsList() {
  partsList.textContent = "";
  if (!parts.length) {
    const empty = document.createElement("p");
    empty.className = "empty-hint";
    empty.textContent = "尚未加载模型。点击“添加文件”、拖拽文件到视口，或在上方输入路径。";
    partsList.appendChild(empty);
    return;
  }
  for (const part of parts) {
    const row = document.createElement("div");
    row.className = "part-row";
    row.dataset.part = part.id;
    const check = document.createElement("input");
    check.type = "checkbox";
    check.checked = part.object.visible;
    check.setAttribute("aria-label", `显示 ${part.name}`);
    check.addEventListener("change", () => {
      part.object.visible = check.checked;
      summarize();
      markDirty();
    });
    const swatch = document.createElement("span");
    swatch.className = "swatch";
    swatch.style.background = part.isSplat
      ? "linear-gradient(135deg, #0b8888, #f59e0b)"
      : part.color;
    swatch.setAttribute("aria-hidden", "true");
    const label = document.createElement("button");
    label.type = "button";
    label.className = "part-name";
    label.textContent = part.isSplat
      ? `${part.name} (3DGS SH${part.shDegree})`
      : part.name;
    label.title = `选中 ${part.name}`;
    label.addEventListener("click", () => selectPart(part.id));

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "part-delete";
    delBtn.textContent = "×";
    delBtn.title = `删除 ${part.name}`;
    delBtn.setAttribute("aria-label", `删除 ${part.name}`);
    delBtn.addEventListener("click", event => {
      event.stopPropagation();
      removePart(part.id);
    });
    row.append(check, swatch, label, delBtn);

    const opacityWrap = document.createElement("div");
    opacityWrap.className = "opacity-row";
    const opacityLabel = document.createElement("span");
    opacityLabel.className = "opacity-label";
    opacityLabel.textContent = "透明度";
    const opacityInput = document.createElement("input");
    opacityInput.type = "range";
    opacityInput.min = "0";
    opacityInput.max = "100";
    opacityInput.value = String(Math.round(part.opacity * 100));
    opacityInput.setAttribute("aria-label", `${part.name} 透明度`);
    const opacityValue = document.createElement("span");
    opacityValue.className = "opacity-value";
    opacityValue.textContent = `${Math.round(part.opacity * 100)}%`;
    opacityInput.addEventListener("input", () => {
      applyPartOpacity(part, Number(opacityInput.value) / 100);
      opacityValue.textContent = `${opacityInput.value}%`;
    });
    opacityWrap.append(opacityLabel, opacityInput, opacityValue);
    row.append(opacityWrap);

    if (part.isSplat) {
      const shRow = document.createElement("div");
      shRow.className = "sh-row";
      const shLabel = document.createElement("span");
      shLabel.className = "sh-label";
      shLabel.textContent = "SH 等级";
      const shSelect = document.createElement("select");
      shSelect.setAttribute("aria-label", `${part.name} SH等级`);
      for (let d = 0; d <= part.maxShDegree; d++) {
        const opt = document.createElement("option");
        opt.value = String(d);
        opt.textContent = d === 0 ? "SH0 (纯漫反射)" : `SH${d} (${(d + 1) * (d + 1)} 系数)`;
        if (d === part.shDegree) opt.selected = true;
        shSelect.appendChild(opt);
      }
      shSelect.disabled = part.maxShDegree === 0;
      const shCap = document.createElement("span");
      shCap.className = "sh-cap";
      shCap.textContent = `最高 SH${part.maxShDegree}`;
      const pipeBadge = document.createElement("div");
      pipeBadge.className = "sh-pipeline-badge";
      pipeBadge.textContent = part.renderStructure.summary;
      shSelect.addEventListener("change", () => {
        setPartShDegree(part.id, Number(shSelect.value));
        pipeBadge.textContent = part.renderStructure.summary;
      });
      shRow.append(shLabel, shSelect, shCap);
      row.append(shRow, pipeBadge);
    }

    partsList.appendChild(row);
  }
  summarize();
}

function setPartShDegree(idOrName, degree) {
  const part = parts.find(p => p.id === idOrName || p.name === idOrName);
  if (!part || !part.isSplat || !part.object.userData.setShDegree) return false;
  const info = part.object.userData.setShDegree(degree);
  part.shDegree = info.degree;
  part.renderStructure = info;
  const row = partsList.querySelector(`.part-row[data-part="${part.id}"]`);
  if (row) {
    const sel = row.querySelector(".sh-row select");
    if (sel) sel.value = String(part.shDegree);
    const badge = row.querySelector(".sh-pipeline-badge");
    if (badge) badge.textContent = info.summary;
    const titleBtn = row.querySelector(".part-name");
    if (titleBtn) titleBtn.textContent = `${part.name} (3DGS SH${part.shDegree})`;
  }
  if (selected === part) selectPart(part.id);
  summarize();
  markDirty();
  return true;
}

function applyPartOpacity(part, value) {
  part.opacity = value;
  markDirty();
  part.object.traverse(node => {
    if (!node.isMesh) return;
    if (node.userData.isGaussianSplat && node.material.uniforms?.uOpacityScale) {
      node.material.uniforms.uOpacityScale.value = value;
    } else {
      node.material.opacity = value;
      node.material.transparent = value < 1;
      node.material.depthWrite = value >= 1;
    }
  });
}

function summarize() {
  if (!parts.length) {
    setStatus("未加载模型");
    return;
  }
  const box = new THREE.Box3();
  for (const part of parts) if (part.object.visible) box.expandByObject(part.object);
  const size = box.isEmpty() ? new THREE.Vector3() : box.getSize(new THREE.Vector3());
  const triangles = parts.reduce((sum, part) => sum + part.triangles, 0);
  const splats = parts.reduce((sum, part) => sum + part.splatCount, 0);
  const stats = [];
  stats.push(`${parts.length} 个模型/零件`);
  if (triangles > 0) stats.push(`${Math.round(triangles).toLocaleString()} 三角面`);
  if (splats > 0) stats.push(`${splats.toLocaleString()} 高斯`);
  stats.push(`包围盒 ${size.x.toFixed(1)} × ${size.y.toFixed(1)} × ${size.z.toFixed(1)} mm`);
  setStatus(stats.join(" · "));
}

function selectPart(id) {
  selected = parts.find(part => part.id === id) || null;
  markDirty();
  for (const part of parts) {
    const isSel = part === selected;
    part.object.traverse(node => {
      if (!node.isMesh) return;
      if (node.userData.isGaussianSplat && node.material.uniforms?.uSelected) {
        node.material.uniforms.uSelected.value = isSel ? 1.0 : 0.0;
      } else if (node.material.emissive) {
        node.material.emissive.set(isSel ? "#ff9500" : "#000000");
        node.material.emissiveIntensity = isSel ? 0.65 : 0;
      }
    });
  }
  for (const row of partsList.querySelectorAll(".part-row")) {
    row.classList.toggle("selected", selected?.id === row.dataset.part);
  }
  document.getElementById("selected-name").textContent = selected ? selected.name : "未选中零件";
  const pipeInfo = document.getElementById("render-pipeline-info");
  if (pipeInfo) {
    if (selected?.isSplat && selected.renderStructure) {
      pipeInfo.hidden = false;
      pipeInfo.textContent = `渲染结构：${selected.renderStructure.summary}`;
    } else if (selected) {
      pipeInfo.hidden = false;
      pipeInfo.textContent = `渲染结构：标准 PBR 网格着色器 (${Math.round(selected.triangles).toLocaleString()} 三角面)`;
    } else {
      pipeInfo.hidden = true;
    }
  }
  for (const [idKey, axis] of [["offset-x", "x"], ["offset-y", "y"], ["offset-z", "z"]]) {
    document.getElementById(idKey).value = selected ? selected.userOffset[axis].toFixed(2) : "0.00";
  }
  moveToggle.disabled = !selected;
}

function clearAllParts() {
  for (const part of parts) disposePartObject(part.object);
  parts.length = 0;
  colorIndex = 0;
  selected = null;
  exactExplodeMm = 0;
  explodeMaxInput.value = "50";
  syncExplodeReadout();
  rebuildAssemblyCache();
  moveToggle.disabled = true;
  moveToggle.setAttribute("aria-pressed", "false");
  moveMode = false;
  controls.enabled = true;
  refreshPartsList();
  selectPart(null);
  setStatus("未加载模型");
  markDirty();
}

function pick(event) {
  const rect = renderer.domElement.getBoundingClientRect();
  pointerNdc.set(
    ((event.clientX - rect.left) / rect.width) * 2 - 1,
    -((event.clientY - rect.top) / rect.height) * 2 + 1,
  );
  raycaster.setFromCamera(pointerNdc, camera);
  const meshList = [];
  for (const part of parts) {
    if (!part.object.visible || part.isSplat) continue;
    part.object.traverse(node => { if (node.isMesh) meshList.push(node); });
  }
  const hit = raycaster.intersectObjects(meshList, false)[0];
  if (hit) return { partId: hit.object.userData.partId, point: hit.point };

  let bestSplat = null;
  let bestDist = Infinity;
  const worldBox = new THREE.Box3();
  const hitPt = new THREE.Vector3();
  for (const part of parts) {
    if (!part.object.visible || !part.isSplat) continue;
    part.object.updateWorldMatrix(true, false);
    worldBox.copy(part.baseBox).translate(
      part.object.position.clone().sub(part.basePosition),
    );
    if (raycaster.ray.intersectBox(worldBox, hitPt)) {
      const d = raycaster.ray.origin.distanceTo(hitPt);
      if (d < bestDist) {
        bestDist = d;
        bestSplat = { partId: part.id, point: hitPt.clone() };
      }
    }
  }
  return bestSplat;
}

renderer.domElement.addEventListener("pointerdown", event => {
  if (!moveMode) return;
  const hit = pick(event);
  if (!hit) return;
  selectPart(hit.partId);
  dragging = {
    plane: new THREE.Plane().setFromNormalAndCoplanarPoint(
      camera.getWorldDirection(new THREE.Vector3()).negate(),
      hit.point,
    ),
    start: hit.point.clone(),
    offsetStart: selected.userOffset.clone(),
  };
  controls.enabled = false;
  renderer.domElement.setPointerCapture(event.pointerId);
});
renderer.domElement.addEventListener("pointermove", event => {
  if (!dragging) return;
  const rect = renderer.domElement.getBoundingClientRect();
  pointerNdc.set(
    ((event.clientX - rect.left) / rect.width) * 2 - 1,
    -((event.clientY - rect.top) / rect.height) * 2 + 1,
  );
  raycaster.setFromCamera(pointerNdc, camera);
  const point = new THREE.Vector3();
  if (!raycaster.ray.intersectPlane(dragging.plane, point)) return;
  selected.userOffset.copy(dragging.offsetStart).add(point.sub(dragging.start));
  applyTransforms();
  selectPart(selected.id);
});
renderer.domElement.addEventListener("pointerup", event => {
  if (!dragging) return;
  dragging = null;
  controls.enabled = true;
  renderer.domElement.releasePointerCapture(event.pointerId);
});
renderer.domElement.addEventListener("click", event => {
  if (moveMode) return;
  const hit = pick(event);
  selectPart(hit ? hit.partId : null);
});
loadState.addEventListener("click", () => {
  if (loadState.textContent.includes("serve.py")) loadState.hidden = true;
});

function frameView() {
  const box = new THREE.Box3();
  for (const part of parts) if (part.object.visible) box.expandByObject(part.object);
  if (box.isEmpty()) box.setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(100, 100, 100));
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z, 0.05);
  const distance = maxDim * 1.9;
  camera.fov = 40;
  controls.target.copy(center);
  camera.position.copy(center).add(new THREE.Vector3(1, 0.8, 1).normalize().multiplyScalar(distance));
  controls.minDistance = maxDim * 0.02;
  controls.maxDistance = maxDim * 25;
  camera.near = Math.max(1e-4, distance * 0.002);
  camera.far = Math.max(distance * 60, maxDim * 40);
  camera.updateProjectionMatrix();
  controls.update();
  grid.position.set(center.x, box.min.y - size.length() * 0.02, center.z);
  grid.scale.setScalar(maxDim / 50);
  markDirty();
}

function suffixOf(name) {
  return name.slice(name.lastIndexOf(".")).toLowerCase();
}

async function parseBuffer(name, buffer) {
  const suffix = suffixOf(name);
  if (suffix === ".ply") {
    const header = parsePlyHeader(buffer);
    if (header && header.isGaussian) {
      return createGaussianSplatGroup(parseGaussianPly(buffer, header));
    }
  }
  const loader = LOADERS[suffix];
  if (!loader) throw new Error(`不支持的格式 ${suffix}`);
  if (loader instanceof GLTFLoader) {
    const gltf = await loader.parseAsync(buffer, "");
    const group = new THREE.Group();
    gltf.scene.traverse(node => {
      if (node.isMesh) {
        const mesh = new THREE.Mesh(node.geometry.clone());
        mesh.name = node.name || node.parent?.name || "";
        node.updateWorldMatrix(true, false);
        mesh.applyMatrix4(node.matrixWorld);
        group.add(mesh);
      }
    });
    return group;
  }
  if (loader instanceof OBJLoader) {
    return loader.parse(new TextDecoder().decode(buffer));
  }
  const parsed = loader.parse(buffer);
  if (parsed.isBufferGeometry) {
    const group = new THREE.Group();
    group.add(new THREE.Mesh(parsed));
    return group;
  }
  return parsed;
}

function objectsFromGroup(group, fallbackName) {
  if (group.userData?.isGaussianSplat) return [[fallbackName, group]];
  const meshes = [];
  group.traverse(node => { if (node.isMesh) meshes.push(node); });
  if (meshes.length <= 1) return [[fallbackName, group]];
  return meshes.map((mesh, index) => [`${fallbackName} · ${mesh.name || index + 1}`, mesh]);
}

async function addSource(name, buffer) {
  const group = await parseBuffer(name, buffer);
  let added = 0;
  for (const [partName, object] of objectsFromGroup(group, name)) {
    if (registerPart(partName, object)) added += 1;
  }
  if (!added) throw new Error(`${name} 中没有可用网格或高斯`);
  syncDefaultExplodeMax();
  refreshPartsList();
  applyTransforms();
  return added;
}

function splitConnectedMeshes() {
  const target = selected || (parts.length === 1 ? parts[0] : null);
  if (!target) {
    setStatus("请先在零件列表中选中要拆分的网格");
    return 0;
  }
  if (target.isSplat) {
    setStatus(`${target.name} 为 3DGS 高斯场景，无需按三角面拆分`);
    return 0;
  }
  const sourceMeshes = [];
  target.object.traverse(node => { if (node.isMesh) sourceMeshes.push(node); });
  if (sourceMeshes.length !== 1) {
    setStatus(`${target.name} 已包含多个子对象或不可拆分`);
    return 0;
  }
  const mesh = sourceMeshes[0];
  // Temporarily restore un-exploded local transform so vertex coordinates stay at base positions
  const savedPos = target.object.position.clone();
  target.object.position.copy(target.basePosition).add(target.userOffset);
  target.object.updateWorldMatrix(true, true);

  const geom = mesh.geometry;
  const posAttr = geom.attributes.position;
  if (!posAttr) {
    target.object.position.copy(savedPos);
    return 0;
  }
  const indexAttr = geom.index;
  const triCount = indexAttr ? indexAttr.count / 3 : posAttr.count / 3;
  if (triCount < 2) {
    target.object.position.copy(savedPos);
    return 0;
  }

  const vMap = new Map();
  const triVerts = new Int32Array(triCount * 3);
  const tmpV = new THREE.Vector3();
  const vertTris = [];
  for (let t = 0; t < triCount; t++) {
    for (let k = 0; k < 3; k++) {
      const vi = indexAttr ? indexAttr.getX(t * 3 + k) : t * 3 + k;
      tmpV.fromBufferAttribute(posAttr, vi).applyMatrix4(mesh.matrixWorld);
      const key = `${Math.round(tmpV.x * 100)}_${Math.round(tmpV.y * 100)}_${Math.round(tmpV.z * 100)}`;
      let wid = vMap.get(key);
      if (wid === undefined) {
        wid = vertTris.length;
        vMap.set(key, wid);
        vertTris.push([]);
      }
      triVerts[t * 3 + k] = wid;
      vertTris[wid].push(t);
    }
  }

  const visited = new Uint8Array(triCount);
  const components = [];
  const queue = new Int32Array(triCount);
  for (let t = 0; t < triCount; t++) {
    if (visited[t]) continue;
    let qh = 0, qt = 0;
    queue[qt++] = t;
    visited[t] = 1;
    const comp = [];
    while (qh < qt) {
      const cur = queue[qh++];
      comp.push(cur);
      for (let k = 0; k < 3; k++) {
        const adj = vertTris[triVerts[cur * 3 + k]];
        for (let a = 0; a < adj.length; a++) {
          const nt = adj[a];
          if (!visited[nt]) {
            visited[nt] = 1;
            queue[qt++] = nt;
          }
        }
      }
    }
    components.push(comp);
  }
  if (components.length <= 1) {
    target.object.position.copy(savedPos);
    setStatus(`${target.name} 为单一连通体，无需拆分`);
    return 0;
  }

  const normAttr = geom.attributes.normal;
  const targetIdx = parts.indexOf(target);
  const baseName = target.name;
  disposePartObject(target.object);
  parts.splice(targetIdx, 1);

  const vA = new THREE.Vector3();
  const nMat = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
  const nA = new THREE.Vector3();
  components.forEach((comp, idx) => {
    const outPos = new Float32Array(comp.length * 9);
    const outNorm = normAttr ? new Float32Array(comp.length * 9) : null;
    for (let c = 0; c < comp.length; c++) {
      const tri = comp[c];
      for (let k = 0; k < 3; k++) {
        const vi = indexAttr ? indexAttr.getX(tri * 3 + k) : tri * 3 + k;
        vA.fromBufferAttribute(posAttr, vi).applyMatrix4(mesh.matrixWorld);
        const dst = (c * 3 + k) * 3;
        outPos[dst] = vA.x; outPos[dst + 1] = vA.y; outPos[dst + 2] = vA.z;
        if (outNorm) {
          nA.fromBufferAttribute(normAttr, vi).applyMatrix3(nMat).normalize();
          outNorm[dst] = nA.x; outNorm[dst + 1] = nA.y; outNorm[dst + 2] = nA.z;
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(outPos, 3));
    if (outNorm) g.setAttribute("normal", new THREE.BufferAttribute(outNorm, 3));
    else g.computeVertexNormals();
    registerPart(`${baseName} · 子件 ${idx + 1}`, new THREE.Mesh(g));
  });
  reindexParts();
  syncDefaultExplodeMax();
  refreshPartsList();
  applyTransforms();
  selectPart(parts[parts.length - 1]?.id ?? null);
  setStatus(`已将 ${baseName} 拆分为 ${components.length} 个独立可爆炸子零件`);
  return components.length;
}

async function loadFiles(files) {
  loadState.hidden = false;
  try {
    for (const file of files) {
      loadState.textContent = `正在解析 ${file.name}…`;
      await addSource(file.name, await file.arrayBuffer());
    }
    frameView();
    selectPart(parts[parts.length - 1]?.id ?? null);
    document.body.dataset.viewerReady = "true";
    loadState.hidden = true;
  } catch (error) {
    console.error(error);
    loadState.textContent = `加载失败：${error.message}`;
  }
}

function resolvePath(path) {
  const trimmed = path.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//.test(trimmed)) return trimmed;
  if (location.protocol === "file:") return null;
  if (trimmed.startsWith("/")) return `/__fs__/${trimmed.split("/").map(encodeURIComponent).join("/")}`;
  return trimmed;
}

async function loadPath(path) {
  const url = resolvePath(path);
  if (!url) {
    const message = location.protocol === "file:"
      ? `浏览器禁止 file:// 页面按路径读取磁盘文件。按路径加载请：1) 在本项目目录运行 python3 serve.py；2) 打开它打印的本机地址；3) 再次粘贴路径 ${path}。也可直接用“添加文件”或拖拽载入该文件。`
      : "路径为空或无效。";
    loadState.hidden = false;
    loadState.textContent = message;
    setStatus("file:// 不支持路径加载；见覆盖提示，或改用“添加文件”。");
    return;
  }
  loadState.hidden = false;
  loadState.textContent = `正在读取 ${path}…`;
  try {
    const response = await fetch(url);
    if (!response.ok) {
      if (response.status === 404 && url.startsWith("/__fs__/")) {
        throw new Error("当前部署未提供本地文件路由；请改用添加文件、拖拽或完整 URL");
      }
      throw new Error(`HTTP ${response.status}`);
    }
    const name = path.split("/").pop() || path;
    await addSource(name, await response.arrayBuffer());
    frameView();
    selectPart(parts[parts.length - 1]?.id ?? null);
    document.body.dataset.viewerReady = "true";
    loadState.hidden = true;
  } catch (error) {
    console.error(error);
    loadState.textContent = `加载失败：${error.message}`;
  }
}

document.getElementById("file-input").addEventListener("change", event => {
  loadFiles([...event.target.files]);
  event.target.value = "";
});
document.getElementById("open-button").addEventListener("click", () => {
  document.getElementById("file-input").click();
});
document.getElementById("path-form").addEventListener("submit", event => {
  event.preventDefault();
  loadPath(document.getElementById("path-input").value);
});
viewport.addEventListener("dragover", event => event.preventDefault());
viewport.addEventListener("drop", event => {
  event.preventDefault();
  if (event.dataTransfer?.files?.length) loadFiles([...event.dataTransfer.files]);
});
explodeSlider.addEventListener("input", () => {
  const maxDist = Math.max(1e-4, Number(explodeMaxInput.value) || 50);
  exactExplodeMm = (Number(explodeSlider.value) / 100) * maxDist;
  syncExplodeReadout();
  applyTransforms();
});
explodeDistanceInput.addEventListener("input", () => {
  const dist = Math.max(0, Number(explodeDistanceInput.value) || 0);
  let maxDist = Math.max(1e-4, Number(explodeMaxInput.value) || 50);
  if (dist > maxDist) {
    maxDist = Number(dist.toPrecision(3));
    explodeMaxInput.value = String(maxDist);
  }
  exactExplodeMm = dist;
  const pct = Math.min(100, Math.max(0, (exactExplodeMm / maxDist) * 100));
  explodeSlider.value = String(pct);
  explodeOutput.textContent = `${Math.round(pct)}% · ${formatDist(exactExplodeMm)} mm`;
  applyTransforms();
});
explodeMaxInput.addEventListener("change", () => {
  const maxDist = Math.max(1e-3, Number(explodeMaxInput.value) || 50);
  explodeMaxInput.value = String(maxDist);
  exactExplodeMm = (Number(explodeSlider.value) / 100) * maxDist;
  syncExplodeReadout();
  applyTransforms();
});
explodeModeSelect.addEventListener("change", applyTransforms);
splitPartsButton.addEventListener("click", splitConnectedMeshes);
moveToggle.addEventListener("click", () => {
  moveMode = !moveMode;
  moveToggle.setAttribute("aria-pressed", String(moveMode));
  controls.enabled = !moveMode || !dragging;
  renderer.domElement.style.cursor = moveMode ? "move" : "";
});
for (const [idKey, axis] of [["offset-x", "x"], ["offset-y", "y"], ["offset-z", "z"]]) {
  document.getElementById(idKey).addEventListener("change", event => {
    if (!selected) return;
    selected.userOffset[axis] = Number(event.target.value) || 0;
    applyTransforms();
  });
}
document.getElementById("reset-part").addEventListener("click", () => {
  if (!selected) return;
  selected.userOffset.set(0, 0, 0);
  applyTransforms();
  selectPart(selected.id);
});
document.getElementById("delete-part").addEventListener("click", () => {
  if (selected) removePart(selected.id);
});
document.getElementById("reset-all").addEventListener("click", () => {
  for (const part of parts) part.userOffset.set(0, 0, 0);
  exactExplodeMm = 0;
  syncExplodeReadout();
  applyTransforms();
  selectPart(selected?.id ?? null);
});
document.getElementById("clear-model").addEventListener("click", clearAllParts);
document.getElementById("fit-view").addEventListener("click", frameView);
const viewportHint = document.getElementById("viewport-hint");
const toggleHelpButton = document.getElementById("toggle-help");
toggleHelpButton.addEventListener("click", () => {
  const nextHidden = !viewportHint.hidden;
  viewportHint.hidden = nextHidden;
  toggleHelpButton.setAttribute("aria-pressed", String(!nextHidden));
});
window.addEventListener("keydown", event => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target?.closest?.("input, select, textarea")) return;
  const k = event.key.toLowerCase();
  if (k === "f") {
    event.preventDefault();
    frameView();
  } else if (k === "r") {
    event.preventDefault();
    document.getElementById("reset-all").click();
  } else if (k === "m" && !moveToggle.disabled) {
    event.preventDefault();
    moveToggle.click();
  } else if (k === "h" && selected) {
    event.preventDefault();
    selected.object.visible = !selected.object.visible;
    const row = partsList.querySelector(`.part-row[data-part="${selected.id}"] input[type="checkbox"]`);
    if (row) row.checked = selected.object.visible;
    summarize();
    markDirty();
  } else if ((event.key === "Delete" || event.key === "Backspace") && selected) {
    event.preventDefault();
    removePart(selected.id);
  } else if (event.key === "?" || (event.key === "/" && event.shiftKey)) {
    event.preventDefault();
    toggleHelpButton.click();
  }
});

function resize() {
  const width = viewport.clientWidth;
  const height = viewport.clientHeight;
  if (!width || !height) return;
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer.setSize(width, height, false);
  markDirty();
}
new ResizeObserver(resize).observe(viewport);
resize();
renderer.setAnimationLoop(() => {
  const moved = controls.update();
  if (!moved && !renderDirty) return;
  renderDirty = moved;
  const camDist = Math.max(1e-3, camera.position.distanceTo(controls.target));
  const desiredNear = Math.max(1e-4, camDist * 0.002);
  const desiredFar = Math.max(camDist * 50, assemblyCache.span * 40, 200);
  if (Math.abs(camera.near - desiredNear) / camera.near > 0.1 || Math.abs(camera.far - desiredFar) / camera.far > 0.1) {
    camera.near = desiredNear;
    camera.far = desiredFar;
    camera.updateProjectionMatrix();
  }
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part.isSplat && part.object.visible && part.object.userData.prepareSplat) {
      part.object.userData.prepareSplat(renderer, camera);
    }
  }
  renderer.render(scene, camera);
});

window.viewerDebug = {
  partCount: () => parts.length,
  partNames: () => parts.map(part => part.name),
  partCenter: name => {
    const part = parts.find(item => item.name === name || item.id === name);
    if (!part) return null;
    const box = new THREE.Box3().setFromObject(part.object);
    return box.getCenter(new THREE.Vector3()).toArray();
  },
  isGaussianPart: name => {
    const part = parts.find(item => item.name === name || item.id === name);
    return part ? part.isSplat : false;
  },
  partShDegree: name => {
    const part = parts.find(item => item.name === name || item.id === name);
    return part ? part.shDegree : 0;
  },
  partMaxShDegree: name => {
    const part = parts.find(item => item.name === name || item.id === name);
    return part ? part.maxShDegree : 0;
  },
  setPartShDegree,
  partRenderStructure: name => {
    const part = parts.find(item => item.name === name || item.id === name);
    return part ? part.renderStructure : null;
  },
  selected: () => selected?.id ?? null,
  explode: () => Number(explodeSlider.value),
  explodeDistanceMm: () => exactExplodeMm,
  explodeTo: value => {
    const maxDist = Math.max(1e-4, Number(explodeMaxInput.value) || 50);
    exactExplodeMm = (Number(value) / 100) * maxDist;
    syncExplodeReadout();
    applyTransforms();
  },
  setExplodeDistanceMm: mm => {
    explodeDistanceInput.value = String(mm);
    explodeDistanceInput.dispatchEvent(new Event("input"));
  },
  setExplodeMode: mode => {
    explodeModeSelect.value = mode;
    applyTransforms();
  },
  splitConnected: splitConnectedMeshes,
  removePart,
  clearAll: clearAllParts,
  setPartOpacity: (name, value) => {
    const part = parts.find(item => item.name === name || item.id === name);
    if (!part) return false;
    applyPartOpacity(part, value);
    return true;
  },
  partOpacity: name => {
    const part = parts.find(item => item.name === name || item.id === name);
    return part ? part.opacity : null;
  },
  setPartVisible: (name, visible) => {
    const part = parts.find(item => item.name === name || item.id === name);
    if (!part) return false;
    part.object.visible = visible;
    markDirty();
    return true;
  },
  partVisible: name => {
    const part = parts.find(item => item.name === name || item.id === name);
    return part ? part.object.visible : null;
  },
  loadPath,
  screen: name => {
    const part = parts.find(item => item.name === name || item.id === name);
    if (!part) return null;
    const box = new THREE.Box3().setFromObject(part.object);
    const point = box.getCenter(new THREE.Vector3()).project(camera);
    const rect = renderer.domElement.getBoundingClientRect();
    return [
      rect.left + ((point.x + 1) / 2) * rect.width,
      rect.top + ((1 - point.y) / 2) * rect.height,
    ];
  },
};
if (window.lucide) window.lucide.createIcons();

// Auto-load from ?model=<relative-path> for shared deployments
const modelParam = new URLSearchParams(location.search).get("model");
if (modelParam) {
  loadPath(modelParam);
}
