import * as THREE from "three";
import { OrbitControls } from "../vendor/controls/OrbitControls.js";
import { STLLoader } from "../vendor/loaders/STLLoader.js";
import { PLYLoader } from "../vendor/loaders/PLYLoader.js";
import { GLTFLoader } from "../vendor/loaders/GLTFLoader.js";
import {
  GlobalSplatCompositor,
  describeShPipeline,
  encodeGaussianPly,
  parseGaussianPly,
  parseKsplatFile,
  parsePlyHeader,
  parseSogFile,
  parseSplatFile,
  parseSpzFile,
} from "./splat_engine.js";
import {
  exportMeshPartsToGlb,
  parse3mfFile,
  parseCadOcctFile,
  parseFbxFile,
  parseObjWithMtl,
  parseUrdfFile,
} from "./formats_cad.js";

const PALETTE = ["#0b8888", "#e59b39", "#4c809f", "#bd7559", "#7c6bb0",
  "#5d9c59", "#c05661", "#64748b", "#2f8f83", "#a3702d"];
const COMPANION_EXTS = new Set([".mtl", ".png", ".jpg", ".jpeg", ".webp"]);
const stlLoader = new STLLoader();
const plyLoader = new PLYLoader();
const gltfLoader = new GLTFLoader();

const viewport = document.getElementById("viewport");
const viewerArea = document.getElementById("viewer-area");
const emptyDropzone = document.getElementById("empty-dropzone");
const statusDot = document.getElementById("status-dot");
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
const materialModeSelect = document.getElementById("material-mode");
const shConventionSelect = document.getElementById("sh-convention");
const clipToggle = document.getElementById("clip-toggle");
const clipControls = document.getElementById("clip-controls");
const measureToggle = document.getElementById("measure-toggle");
const measureOutput = document.getElementById("measure-output");
const projToggle = document.getElementById("proj-toggle");
const wireframeToggle = document.getElementById("wireframe-toggle");
const gridToggle = document.getElementById("grid-toggle");
const undoBtn = document.getElementById("undo-btn");
const redoBtn = document.getElementById("redo-btn");
const urdfSection = document.getElementById("urdf-section");
const urdfJointsList = document.getElementById("urdf-joints-list");
const axisCanvas = document.getElementById("axis-gizmo");

const scene = new THREE.Scene();
scene.background = new THREE.Color("#eef2f3");
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance", preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.localClippingEnabled = false;

const perspCam = new THREE.PerspectiveCamera(40, 1, 0.05, 20000);
const orthoCam = new THREE.OrthographicCamera(-50, 50, 50, -50, 0.05, 20000);
let activeCam = perspCam;
let isOrtho = false;

const controls = new OrbitControls(activeCam, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.09;
controls.screenSpacePanning = true;

let renderDirty = true;
let isInteracting = false;
let settleTimer = 0;
let lastDrawMs = 0;
function markDirty() { renderDirty = true; }
function markInteracting() {
  isInteracting = true;
  if (settleTimer) clearTimeout(settleTimer);
  settleTimer = setTimeout(() => {
    isInteracting = false;
    settleTimer = 0;
    markDirty();
  }, 140);
}
controls.addEventListener("change", () => { markDirty(); markInteracting(); });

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

const measureGroup = new THREE.Group();
scene.add(measureGroup);

const splatCompositor = new GlobalSplatCompositor(scene, renderer, markDirty);

const parts = [];
let selected = null;
let moveMode = false;
let measureMode = false;
let wireframeMode = false;
let dragging = null;
let colorIndex = 0;
let exactExplodeMm = 0;
let assemblyCache = {
  box: new THREE.Box3(new THREE.Vector3(-25, -25, -25), new THREE.Vector3(25, 25, 25)),
  center: new THREE.Vector3(),
  span: 50,
  maxRadius: 1,
  axisHalfSpan: { x: 1, y: 1, z: 1 },
};
const clipPlanes = [
  new THREE.Plane(new THREE.Vector3(1, 0, 0), 1e6),
  new THREE.Plane(new THREE.Vector3(-1, 0, 0), 1e6),
  new THREE.Plane(new THREE.Vector3(0, 1, 0), 1e6),
  new THREE.Plane(new THREE.Vector3(0, -1, 0), 1e6),
  new THREE.Plane(new THREE.Vector3(0, 0, 1), 1e6),
  new THREE.Plane(new THREE.Vector3(0, 0, -1), 1e6),
];
const raycaster = new THREE.Raycaster();
const pointerNdc = new THREE.Vector2();
const measurePoints = [];
const undoStack = [];
const redoStack = [];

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

// ---------------- Undo / Redo History ----------------

function captureSnapshot() {
  return {
    explodeMm: exactExplodeMm,
    explodeMode: explodeModeSelect.value,
    offsets: parts.map(p => ({ id: p.id, x: p.userOffset.x, y: p.userOffset.y, z: p.userOffset.z })),
  };
}

function pushUndoSnapshot(snap) {
  undoStack.push(snap);
  if (undoStack.length > 50) undoStack.shift();
  redoStack.length = 0;
  syncUndoButtons();
}

function applySnapshot(snap) {
  if (!snap) return;
  exactExplodeMm = snap.explodeMm;
  explodeModeSelect.value = snap.explodeMode;
  for (const item of snap.offsets) {
    const p = parts.find(pt => pt.id === item.id);
    if (p) p.userOffset.set(item.x, item.y, item.z);
  }
  syncExplodeReadout();
  applyTransforms();
  selectPart(selected?.id ?? null);
}

function undo() {
  if (!undoStack.length) return false;
  redoStack.push(captureSnapshot());
  applySnapshot(undoStack.pop());
  syncUndoButtons();
  return true;
}

function redo() {
  if (!redoStack.length) return false;
  undoStack.push(captureSnapshot());
  applySnapshot(redoStack.pop());
  syncUndoButtons();
  return true;
}

function syncUndoButtons() {
  undoBtn.disabled = undoStack.length === 0;
  redoBtn.disabled = redoStack.length === 0;
}

// ---------------- Parts, Materials & Assembly ----------------

function applyMaterialModeToPart(part) {
  if (part.isSplat) return;
  const useOrig = materialModeSelect.value === "original";
  const activeClipPlanes = clipToggle.getAttribute("aria-pressed") === "true" ? clipPlanes : null;
  part.object.traverse(node => {
    if (!node.isMesh) return;
    const chosen = (useOrig && node.userData.origMaterial) ? node.userData.origMaterial : node.userData.paletteMaterial;
    if (chosen) node.material = chosen;
    const mats = Array.isArray(node.material) ? node.material : [node.material];
    for (const m of mats) {
      if (!m) continue;
      m.wireframe = wireframeMode;
      m.opacity = part.opacity * (m.userData?.baseOpacity ?? 1);
      m.transparent = m.opacity < 1;
      m.depthWrite = m.opacity >= 1;
      m.clippingPlanes = activeClipPlanes;
      m.clipShadows = true;
      m.needsUpdate = true;
    }
  });
}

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
      if (mesh.userData.hasOriginalMaterial || mesh.material?.userData?.hasOriginalMaterial) {
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) if (m) m.userData.baseOpacity = m.opacity ?? 1;
        mesh.userData.origMaterial = mesh.material;
      }
      mesh.userData.paletteMaterial = new THREE.MeshStandardMaterial({
        color, metalness: 0.08, roughness: 0.62, side: THREE.DoubleSide,
      });
    }
  }
  const box = new THREE.Box3().setFromObject(object3d);
  const center = box.getCenter(new THREE.Vector3());
  const splatCount = isSplat ? meshes.reduce((sum, m) => sum + (m.userData.splatCount || 0), 0) : 0;
  const shDegree = isSplat ? Math.max(0, ...meshes.map(m => m.userData.shDegree || 0)) : 0;
  const maxShDegree = isSplat ? Math.max(0, ...meshes.map(m => m.userData.maxShDegree ?? (m.userData.shDegree || 0))) : 0;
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
    renderStructure: isSplat ? describeShPipeline(shDegree, splatCount) : null,
    isSplat,
    splatParsed: object3d.userData.parsedSplat || null,
    urdfJoints: object3d.userData.urdfJoints || null,
    initialW2c: object3d.userData.initialW2c || null,
    initialFov: object3d.userData.initialFov || null,
    opacity: 1.0,
  };
  applyMaterialModeToPart(part);
  object3d.userData.partId = part.id;
  for (const mesh of meshes) mesh.userData.partId = part.id;
  parts.push(part);
  if (!isSplat) modelRoot.add(object3d);
  else modelRoot.add(object3d);
  return part;
}

function rebuildAssemblyCache() {
  if (!parts.length) {
    assemblyCache = {
      box: new THREE.Box3(new THREE.Vector3(-25, -25, -25), new THREE.Vector3(25, 25, 25)),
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
    box: box.clone(),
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
  } else {
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const offset = part.center0.clone().sub(center);
      const radius = offset.length();
      if (radius < 1e-6) offset.set(0, 1, 0);
      else offset.divideScalar(radius);
      const amount = mode === "radial-prop" ? dist * (radius / maxRadius) : dist;
      part.object.position.copy(part.basePosition).add(part.userOffset).addScaledVector(offset, amount);
    }
  }
  if (parts.some(p => p.isSplat)) splatCompositor.markDirty();
  updateClipPlanes();
}

function disposePartObject(object3d) {
  modelRoot.remove(object3d);
  object3d.traverse(node => {
    if (node.isMesh) {
      node.geometry.dispose();
      const mats = new Set([node.material, node.userData.origMaterial, node.userData.paletteMaterial]);
      for (const m of mats) {
        if (!m) continue;
        const arr = Array.isArray(m) ? m : [m];
        for (const sub of arr) {
          if (sub?.map) sub.map.dispose();
          sub?.dispose?.();
        }
      }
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
  splatCompositor.syncParts(parts, selected);
  refreshUrdfJointsUi();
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
    summarize();
    markDirty();
    return true;
  }
  refreshPartsList();
  applyTransforms();
  selectPart(selected ? selected.id : null);
  return true;
}

function refreshUrdfJointsUi() {
  const allJoints = [];
  for (const p of parts) {
    if (p.urdfJoints?.length) {
      for (const j of p.urdfJoints) allJoints.push({ part: p, joint: j });
    }
  }
  if (!allJoints.length) {
    urdfSection.hidden = true;
    urdfJointsList.textContent = "";
    return;
  }
  urdfSection.hidden = false;
  urdfJointsList.textContent = "";
  for (const { joint } of allJoints) {
    const row = document.createElement("div");
    row.className = "urdf-joint-row";
    const head = document.createElement("div");
    head.className = "urdf-joint-head";
    const nameEl = document.createElement("span");
    nameEl.textContent = joint.name;
    const valEl = document.createElement("span");
    valEl.textContent = joint.type === "prismatic"
      ? `${(joint.value * 1000).toFixed(1)} mm`
      : `${THREE.MathUtils.radToDeg(joint.value).toFixed(1)}°`;
    head.append(nameEl, valEl);

    const slider = document.createElement("input");
    slider.type = "range";
    slider.min = String(joint.lo);
    slider.max = String(joint.hi);
    slider.step = "0.01";
    slider.value = String(joint.value);
    slider.setAttribute("aria-label", `关节 ${joint.name}`);
    slider.addEventListener("input", () => {
      applyUrdfJointValue(joint, Number(slider.value));
      valEl.textContent = joint.type === "prismatic"
        ? `${(joint.value * 1000).toFixed(1)} mm`
        : `${THREE.MathUtils.radToDeg(joint.value).toFixed(1)}°`;
    });
    row.append(head, slider);
    urdfJointsList.appendChild(row);
  }
}

function applyUrdfJointValue(joint, value) {
  const v = Math.max(joint.lo, Math.min(joint.hi, value));
  joint.value = v;
  if (joint.type === "prismatic") {
    joint.node.position.copy(joint.axis).multiplyScalar(v);
  } else {
    joint.node.quaternion.setFromAxisAngle(joint.axis, v);
  }
  markDirty();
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
      if (part.isSplat) splatCompositor.markDirty();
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
    label.textContent = part.isSplat ? `${part.name} (3DGS SH${part.shDegree})` : part.name;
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
  if (!part || !part.isSplat) return false;
  const clamped = Math.max(0, Math.min(part.maxShDegree, Number(degree) | 0));
  part.shDegree = clamped;
  part.renderStructure = describeShPipeline(clamped, part.splatCount);
  part.object.userData.shDegree = clamped;
  splatCompositor.markDirty();
  const row = partsList.querySelector(`.part-row[data-part="${part.id}"]`);
  if (row) {
    const sel = row.querySelector(".sh-row select");
    if (sel) sel.value = String(part.shDegree);
    const badge = row.querySelector(".sh-pipeline-badge");
    if (badge) badge.textContent = part.renderStructure.summary;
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
  if (part.isSplat) {
    splatCompositor.markDirty();
  } else {
    applyMaterialModeToPart(part);
  }
  markDirty();
}

function summarize() {
  if (emptyDropzone) emptyDropzone.hidden = parts.length > 0;
  if (statusDot) statusDot.classList.toggle("active", parts.length > 0);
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
  let splatSelectionChanged = false;
  for (const part of parts) {
    const isSel = part === selected;
    if (part.isSplat) {
      splatSelectionChanged = true;
    } else {
      part.object.traverse(node => {
        if (!node.isMesh) return;
        const mats = Array.isArray(node.material) ? node.material : [node.material];
        for (const m of mats) {
          if (m?.emissive) {
            m.emissive.set(isSel ? "#ff9500" : "#000000");
            m.emissiveIntensity = isSel ? 0.65 : 0;
          }
        }
      });
    }
  }
  if (splatSelectionChanged) splatCompositor.syncParts(parts, selected);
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
      pipeInfo.textContent = `渲染结构：${materialModeSelect.value === "original" ? "原材质/PBR" : "零件色板"} (${Math.round(selected.triangles).toLocaleString()} 三角面)`;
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
  splatCompositor.syncParts(parts, null);
  refreshUrdfJointsUi();
  clearMeasurements();
  undoStack.length = 0;
  redoStack.length = 0;
  syncUndoButtons();
  moveToggle.disabled = true;
  moveToggle.setAttribute("aria-pressed", "false");
  moveMode = false;
  controls.enabled = true;
  refreshPartsList();
  selectPart(null);
  summarize();
  markDirty();
}

// ---------------- Section Clipping & Two-Point Measurement ----------------

function updateClipPlanes() {
  const active = clipToggle.getAttribute("aria-pressed") === "true";
  renderer.localClippingEnabled = active;
  const box = new THREE.Box3();
  for (const part of parts) if (part.object.visible) box.expandByObject(part.object);
  if (box.isEmpty()) box.copy(assemblyCache.box);
  const pad = Math.max(0.05, box.getSize(new THREE.Vector3()).length() * 0.02);
  box.expandByScalar(pad);

  const lerp = (minV, maxV, pct) => minV + (maxV - minV) * (Number(pct) / 100);
  const xmin = lerp(box.min.x, box.max.x, document.getElementById("clip-xmin").value);
  const xmax = lerp(box.min.x, box.max.x, document.getElementById("clip-xmax").value);
  const ymin = lerp(box.min.y, box.max.y, document.getElementById("clip-ymin").value);
  const ymax = lerp(box.min.y, box.max.y, document.getElementById("clip-ymax").value);
  const zmin = lerp(box.min.z, box.max.z, document.getElementById("clip-zmin").value);
  const zmax = lerp(box.min.z, box.max.z, document.getElementById("clip-zmax").value);

  clipPlanes[0].constant = -Math.min(xmin, xmax);
  clipPlanes[1].constant = Math.max(xmin, xmax);
  clipPlanes[2].constant = -Math.min(ymin, ymax);
  clipPlanes[3].constant = Math.max(ymin, ymax);
  clipPlanes[4].constant = -Math.min(zmin, zmax);
  clipPlanes[5].constant = Math.max(zmin, zmax);

  splatCompositor.clipActive = active;
  splatCompositor.clipMin.set(Math.min(xmin, xmax), Math.min(ymin, ymax), Math.min(zmin, zmax));
  splatCompositor.clipMax.set(Math.max(xmin, xmax), Math.max(ymin, ymax), Math.max(zmin, zmax));
  for (const p of parts) applyMaterialModeToPart(p);
  markDirty();
}

function clearMeasurements() {
  measurePoints.length = 0;
  while (measureGroup.children.length) {
    const ch = measureGroup.children.pop();
    ch.geometry?.dispose?.();
    ch.material?.dispose?.();
  }
  measureOutput.hidden = true;
  measureOutput.textContent = "";
  markDirty();
}

function addMeasurePoint(pt) {
  if (measurePoints.length >= 3) clearMeasurements();
  measurePoints.push(pt.clone());
  const markerRadius = Math.max(0.01, assemblyCache.span * 0.012);
  const marker = new THREE.Mesh(
    new THREE.SphereGeometry(markerRadius, 12, 10),
    new THREE.MeshBasicMaterial({ color: 0xef4444, depthTest: false }),
  );
  marker.renderOrder = 999;
  marker.position.copy(pt);
  measureGroup.add(marker);

  if (measurePoints.length >= 2) {
    const pA = measurePoints[measurePoints.length - 2];
    const pB = measurePoints[measurePoints.length - 1];
    const lineGeom = new THREE.BufferGeometry().setFromPoints([pA, pB]);
    const line = new THREE.Line(lineGeom, new THREE.LineBasicMaterial({ color: 0x0b8888, depthTest: false }));
    line.renderOrder = 998;
    measureGroup.add(line);
  }
  measureOutput.hidden = false;
  if (measurePoints.length === 1) {
    measureOutput.textContent = `P1: (${pt.x.toFixed(2)}, ${pt.y.toFixed(2)}, ${pt.z.toFixed(2)}) — 请点选第 2 点`;
  } else if (measurePoints.length === 2) {
    const d = measurePoints[0].distanceTo(measurePoints[1]);
    const dx = Math.abs(measurePoints[1].x - measurePoints[0].x);
    const dy = Math.abs(measurePoints[1].y - measurePoints[0].y);
    const dz = Math.abs(measurePoints[1].z - measurePoints[0].z);
    measureOutput.textContent = `距离: ${d.toFixed(2)} mm (ΔX ${dx.toFixed(1)}, ΔY ${dy.toFixed(1)}, ΔZ ${dz.toFixed(1)}) · 再点第3点测角`;
  } else {
    const v1 = measurePoints[0].clone().sub(measurePoints[1]).normalize();
    const v2 = measurePoints[2].clone().sub(measurePoints[1]).normalize();
    const deg = THREE.MathUtils.radToDeg(Math.acos(Math.max(-1, Math.min(1, v1.dot(v2)))));
    const d12 = measurePoints[0].distanceTo(measurePoints[1]);
    const d23 = measurePoints[1].distanceTo(measurePoints[2]);
    measureOutput.textContent = `L1=${d12.toFixed(2)}mm · L2=${d23.toFixed(2)}mm · 夹角 ${deg.toFixed(1)}°`;
  }
  markDirty();
}

// ---------------- Picking, Dragging, Camera Views & Gizmo ----------------

function pick(event) {
  const rect = renderer.domElement.getBoundingClientRect();
  pointerNdc.set(
    ((event.clientX - rect.left) / rect.width) * 2 - 1,
    -((event.clientY - rect.top) / rect.height) * 2 + 1,
  );
  raycaster.setFromCamera(pointerNdc, activeCam);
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
    worldBox.copy(part.baseBox).translate(part.object.position.clone().sub(part.basePosition));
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
  if (!moveMode || measureMode) return;
  const hit = pick(event);
  if (!hit) return;
  selectPart(hit.partId);
  dragging = {
    plane: new THREE.Plane().setFromNormalAndCoplanarPoint(
      activeCam.getWorldDirection(new THREE.Vector3()).negate(),
      hit.point,
    ),
    start: hit.point.clone(),
    offsetStart: selected.userOffset.clone(),
    undoSnap: captureSnapshot(),
    moved: false,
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
  raycaster.setFromCamera(pointerNdc, activeCam);
  const point = new THREE.Vector3();
  if (!raycaster.ray.intersectPlane(dragging.plane, point)) return;
  dragging.moved = true;
  selected.userOffset.copy(dragging.offsetStart).add(point.sub(dragging.start));
  applyTransforms();
  selectPart(selected.id);
});
renderer.domElement.addEventListener("pointerup", event => {
  if (!dragging) return;
  if (dragging.moved) pushUndoSnapshot(dragging.undoSnap);
  dragging = null;
  controls.enabled = true;
  renderer.domElement.releasePointerCapture(event.pointerId);
});
renderer.domElement.addEventListener("click", event => {
  if (measureMode) {
    const hit = pick(event);
    if (hit) addMeasurePoint(hit.point);
    return;
  }
  if (moveMode) return;
  const hit = pick(event);
  selectPart(hit ? hit.partId : null);
});
loadState.addEventListener("click", () => {
  if (loadState.textContent.includes("serve.py")) loadState.hidden = true;
});

function setStandardView(viewKey) {
  const box = new THREE.Box3();
  for (const part of parts) if (part.object.visible) box.expandByObject(part.object);
  if (box.isEmpty()) box.setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(100, 100, 100));
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z, 0.05);
  const distance = maxDim * 1.9;
  const dirs = {
    iso: new THREE.Vector3(1, 0.8, 1),
    front: new THREE.Vector3(0, 0, 1),
    back: new THREE.Vector3(0, 0, -1),
    left: new THREE.Vector3(-1, 0, 0),
    right: new THREE.Vector3(1, 0, 0),
    top: new THREE.Vector3(0, 1, 0.001),
  };
  const dir = (dirs[viewKey] || dirs.iso).clone().normalize();
  controls.target.copy(center);
  activeCam.position.copy(center).addScaledVector(dir, distance);
  activeCam.up.set(0, 1, 0);
  if (isOrtho) {
    const halfH = distance * Math.tan(THREE.MathUtils.degToRad(perspCam.fov) * 0.5);
    const aspect = Math.max(0.1, viewport.clientWidth / Math.max(1, viewport.clientHeight));
    orthoCam.left = -halfH * aspect;
    orthoCam.right = halfH * aspect;
    orthoCam.top = halfH;
    orthoCam.bottom = -halfH;
    orthoCam.zoom = 1;
  }
  controls.minDistance = maxDim * 0.02;
  controls.maxDistance = maxDim * 25;
  activeCam.near = Math.max(1e-4, distance * 0.002);
  activeCam.far = Math.max(distance * 60, maxDim * 40);
  activeCam.updateProjectionMatrix();
  controls.update();
  grid.position.set(center.x, box.min.y - size.length() * 0.02, center.z);
  grid.scale.setScalar(maxDim / 50);
  markDirty();
}

function frameView() {
  setStandardView("iso");
}

function toggleProjection(forceOrtho = null) {
  const next = forceOrtho !== null ? !!forceOrtho : !isOrtho;
  if (next === isOrtho) return;
  const aspect = Math.max(0.1, viewport.clientWidth / Math.max(1, viewport.clientHeight));
  const dist = Math.max(1e-3, activeCam.position.distanceTo(controls.target));
  if (next) {
    const halfH = dist * Math.tan(THREE.MathUtils.degToRad(perspCam.fov) * 0.5);
    orthoCam.left = -halfH * aspect;
    orthoCam.right = halfH * aspect;
    orthoCam.top = halfH;
    orthoCam.bottom = -halfH;
    orthoCam.zoom = 1;
    orthoCam.position.copy(perspCam.position);
    orthoCam.quaternion.copy(perspCam.quaternion);
    orthoCam.up.copy(perspCam.up);
    orthoCam.near = perspCam.near;
    orthoCam.far = perspCam.far;
    orthoCam.updateProjectionMatrix();
    activeCam = orthoCam;
  } else {
    const dir = orthoCam.position.clone().sub(controls.target).normalize();
    const newDist = dist / Math.max(0.05, orthoCam.zoom);
    perspCam.position.copy(controls.target).addScaledVector(dir, newDist);
    perspCam.quaternion.copy(orthoCam.quaternion);
    perspCam.up.copy(orthoCam.up);
    perspCam.aspect = aspect;
    perspCam.updateProjectionMatrix();
    activeCam = perspCam;
  }
  isOrtho = next;
  controls.object = activeCam;
  controls.update();
  projToggle.textContent = isOrtho ? "正" : "透";
  projToggle.setAttribute("aria-pressed", String(isOrtho));
  markDirty();
}

function drawAxisGizmo() {
  const ctx = axisCanvas.getContext("2d");
  if (!ctx) return;
  const w = axisCanvas.width, h = axisCanvas.height, cx = w * 0.5, cy = h * 0.5;
  ctx.clearRect(0, 0, w, h);
  const invQ = activeCam.quaternion.clone().invert();
  const axes = [
    { v: new THREE.Vector3(1, 0, 0), label: "X", color: "#ef4444" },
    { v: new THREE.Vector3(0, 1, 0), label: "Y", color: "#16a34a" },
    { v: new THREE.Vector3(0, 0, 1), label: "Z", color: "#2563eb" },
  ].map(a => {
    const p = a.v.clone().applyQuaternion(invQ);
    return { ...a, x: p.x, y: p.y, z: p.z };
  }).sort((a, b) => a.z - b.z);

  const len = w * 0.31;
  ctx.lineWidth = 3;
  ctx.font = "bold 18px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const a of axes) {
    const ex = cx + a.x * len;
    const ey = cy - a.y * len;
    ctx.strokeStyle = a.color;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(ex, ey);
    ctx.stroke();
    ctx.fillStyle = a.color;
    ctx.beginPath();
    ctx.arc(ex, ey, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.fillText(a.label, ex, ey + 1);
  }
}

// ---------------- File & Companion Loading ----------------

function suffixOf(name) {
  const i = name.lastIndexOf(".");
  return i >= 0 ? name.slice(i).toLowerCase() : "";
}

async function parseBuffer(name, buffer, resolveCompanion) {
  const suffix = suffixOf(name);
  if (suffix === ".ply") {
    const header = parsePlyHeader(buffer);
    if (header && header.isGaussian) {
      return splatCompositor.createProxyGroup(parseGaussianPly(buffer, header));
    }
    const g = plyLoader.parse(buffer);
    g.computeVertexNormals();
    const grp = new THREE.Group();
    grp.add(new THREE.Mesh(g));
    return grp;
  }
  if (suffix === ".splat") return splatCompositor.createProxyGroup(parseSplatFile(buffer));
  if (suffix === ".spz") return splatCompositor.createProxyGroup(await parseSpzFile(buffer));
  if (suffix === ".ksplat") return splatCompositor.createProxyGroup(parseKsplatFile(buffer));
  if (suffix === ".sog") return splatCompositor.createProxyGroup(await parseSogFile(buffer));
  if (suffix === ".stl") {
    const g = stlLoader.parse(buffer);
    g.computeVertexNormals();
    const grp = new THREE.Group();
    grp.add(new THREE.Mesh(g));
    return grp;
  }
  if (suffix === ".obj") return parseObjWithMtl(buffer, resolveCompanion);
  if (suffix === ".3mf") return parse3mfFile(buffer);
  if (suffix === ".fbx") return parseFbxFile(buffer);
  if (suffix === ".urdf") return parseUrdfFile(buffer, resolveCompanion);
  if (suffix === ".step" || suffix === ".stp" || suffix === ".igs" || suffix === ".iges" || suffix === ".brep") {
    return parseCadOcctFile(name, buffer);
  }
  if (suffix === ".glb" || suffix === ".gltf") {
    const gltf = await gltfLoader.parseAsync(buffer, "");
    const group = new THREE.Group();
    gltf.scene.traverse(node => {
      if (node.isMesh) {
        const origMat = node.material;
        if (origMat) {
          const arr = Array.isArray(origMat) ? origMat : [origMat];
          for (const m of arr) if (m) m.userData.hasOriginalMaterial = true;
        }
        const g = node.geometry.clone();
        g.computeBoundingBox();
        const mesh = new THREE.Mesh(g, origMat);
        mesh.name = node.name || node.parent?.name || "";
        mesh.userData.hasOriginalMaterial = !!origMat;
        node.updateWorldMatrix(true, false);
        mesh.applyMatrix4(node.matrixWorld);
        group.add(mesh);
      }
    });
    return group;
  }
  throw new Error(`不支持的格式 ${suffix}`);
}

function objectsFromGroup(group, fallbackName) {
  if (group.userData?.isGaussianSplat) return [[fallbackName, group]];
  if (group.userData?.urdfJoints) return [[fallbackName, group]];
  const meshes = [];
  group.traverse(node => { if (node.isMesh) meshes.push(node); });
  if (meshes.length <= 1) return [[fallbackName, group]];
  return meshes.map((mesh, index) => [`${fallbackName} · ${mesh.name || index + 1}`, mesh]);
}

async function addSource(name, buffer, resolveCompanion = null) {
  const group = await parseBuffer(name, buffer, resolveCompanion);
  let added = 0;
  for (const [partName, object] of objectsFromGroup(group, name)) {
    if (registerPart(partName, object)) added += 1;
  }
  if (!added) throw new Error(`${name} 中没有可用网格或高斯`);
  syncDefaultExplodeMax();
  splatCompositor.syncParts(parts, selected);
  refreshUrdfJointsUi();
  refreshPartsList();
  applyTransforms();
  return added;
}

function splitConnectedMeshes() {
  const target = selected || (parts.length === 1 ? parts[0] : null);
  if (!target) { setStatus("请先在零件列表中选中要拆分的网格"); return 0; }
  if (target.isSplat) { setStatus(`${target.name} 为 3DGS 高斯场景，无需按三角面拆分`); return 0; }
  const sourceMeshes = [];
  target.object.traverse(node => { if (node.isMesh) sourceMeshes.push(node); });
  if (sourceMeshes.length !== 1) { setStatus(`${target.name} 已包含多个子对象或不可拆分`); return 0; }
  const mesh = sourceMeshes[0];
  const savedPos = target.object.position.clone();
  target.object.position.copy(target.basePosition).add(target.userOffset);
  target.object.updateWorldMatrix(true, true);

  const geom = mesh.geometry;
  const posAttr = geom.attributes.position;
  if (!posAttr) { target.object.position.copy(savedPos); return 0; }
  const indexAttr = geom.index;
  const triCount = indexAttr ? indexAttr.count / 3 : posAttr.count / 3;
  if (triCount < 2) { target.object.position.copy(savedPos); return 0; }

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
      if (wid === undefined) { wid = vertTris.length; vMap.set(key, wid); vertTris.push([]); }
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
          if (!visited[nt]) { visited[nt] = 1; queue[qt++] = nt; }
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
    const fileList = [...files];
    const companionMap = new Map();
    for (const f of fileList) {
      companionMap.set(f.name.toLowerCase(), f);
      if (f.webkitRelativePath) companionMap.set(f.webkitRelativePath.toLowerCase(), f);
    }
    const resolveCompanion = async ref => {
      const clean = ref.replace(/^package:\/\/[^/]+\//i, "").replace(/^\.\//, "").toLowerCase();
      const base = clean.split("/").pop();
      const match = companionMap.get(clean) || companionMap.get(base);
      return match ? await match.arrayBuffer() : null;
    };
    const primaries = fileList.filter(f => !COMPANION_EXTS.has(suffixOf(f.name)));
    const targets = primaries.length ? primaries : fileList;
    for (const file of targets) {
      loadState.textContent = `正在解析 ${file.name}…`;
      await addSource(file.name, await file.arrayBuffer(), resolveCompanion);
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

function getTauriInvoke() {
  return window.__TAURI__?.core?.invoke || window.__TAURI_INTERNALS__?.invoke || null;
}

function toArrayBuffer(raw) {
  if (raw instanceof ArrayBuffer) return raw;
  if (ArrayBuffer.isView(raw)) return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
  if (Array.isArray(raw)) return new Uint8Array(raw).buffer;
  throw new Error("无效的二进制文件响应");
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
  const trimmed = path.trim();
  const tauriInvoke = getTauriInvoke();
  if (tauriInvoke && trimmed && !/^https?:\/\//.test(trimmed)) {
    loadState.hidden = false;
    loadState.textContent = `正在读取 ${trimmed}…`;
    try {
      const mainBuf = toArrayBuffer(await tauriInvoke("read_local_file", { path: trimmed }));
      const lastSep = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
      const baseDir = lastSep >= 0 ? trimmed.slice(0, lastSep + 1) : "";
      const resolveCompanion = async ref => {
        const clean = ref.replace(/^package:\/\/[^/]+\//i, "").replace(/^\.\//, "");
        const candidates = [
          (/^([A-Za-z]:[\\/]|\/)/.test(clean) ? clean : `${baseDir}${clean}`),
          `${baseDir}${clean.split(/[\\/]/).pop()}`,
        ];
        for (const cand of candidates) {
          try {
            return toArrayBuffer(await tauriInvoke("read_local_file", { path: cand }));
          } catch {
            // Try next fallback path
          }
        }
        return null;
      };
      const name = (lastSep >= 0 ? trimmed.slice(lastSep + 1) : trimmed) || trimmed;
      await addSource(name, mainBuf, resolveCompanion);
      frameView();
      selectPart(parts[parts.length - 1]?.id ?? null);
      document.body.dataset.viewerReady = "true";
      loadState.hidden = true;
    } catch (error) {
      console.error(error);
      loadState.textContent = `加载失败：${error.message || error}`;
    }
    return;
  }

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
    const baseDir = path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "";
    const resolveCompanion = async ref => {
      const clean = ref.replace(/^package:\/\/[^/]+\//i, "");
      const candidate = clean.startsWith("/") ? clean : `${baseDir}${clean}`;
      const cUrl = resolvePath(candidate);
      if (!cUrl) return null;
      const res = await fetch(cUrl);
      if (res.ok) return await res.arrayBuffer();
      const baseOnly = `${baseDir}${clean.split("/").pop()}`;
      const r2 = await fetch(resolvePath(baseOnly));
      return r2.ok ? await r2.arrayBuffer() : null;
    };
    const name = path.split("/").pop() || path;
    await addSource(name, await response.arrayBuffer(), resolveCompanion);
    frameView();
    selectPart(parts[parts.length - 1]?.id ?? null);
    document.body.dataset.viewerReady = "true";
    loadState.hidden = true;
  } catch (error) {
    console.error(error);
    loadState.textContent = `加载失败：${error.message}`;
  }
}

function downloadBlob(bytes, filename, mime = "application/octet-stream") {
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------- Event Listeners ----------------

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
viewport.addEventListener("dragover", event => {
  event.preventDefault();
  viewerArea?.classList.add("drag-active");
});
viewport.addEventListener("dragleave", event => {
  if (!event.relatedTarget || !viewerArea?.contains(event.relatedTarget)) {
    viewerArea?.classList.remove("drag-active");
  }
});
viewport.addEventListener("drop", event => {
  event.preventDefault();
  viewerArea?.classList.remove("drag-active");
  if (event.dataTransfer?.files?.length) loadFiles([...event.dataTransfer.files]);
});

let explodeSnapBeforeDrag = null;
explodeSlider.addEventListener("pointerdown", () => { explodeSnapBeforeDrag = captureSnapshot(); });
explodeSlider.addEventListener("change", () => {
  if (explodeSnapBeforeDrag) { pushUndoSnapshot(explodeSnapBeforeDrag); explodeSnapBeforeDrag = null; }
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
  if (dist > maxDist) { maxDist = Number(dist.toPrecision(3)); explodeMaxInput.value = String(maxDist); }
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
explodeModeSelect.addEventListener("change", () => {
  pushUndoSnapshot(captureSnapshot());
  applyTransforms();
});
splitPartsButton.addEventListener("click", splitConnectedMeshes);
moveToggle.addEventListener("click", () => {
  moveMode = !moveMode;
  if (moveMode && measureMode) measureToggle.click();
  moveToggle.setAttribute("aria-pressed", String(moveMode));
  controls.enabled = !moveMode || !dragging;
  renderer.domElement.style.cursor = moveMode ? "move" : "";
});
for (const [idKey, axis] of [["offset-x", "x"], ["offset-y", "y"], ["offset-z", "z"]]) {
  document.getElementById(idKey).addEventListener("change", event => {
    if (!selected) return;
    pushUndoSnapshot(captureSnapshot());
    selected.userOffset[axis] = Number(event.target.value) || 0;
    applyTransforms();
  });
}
document.getElementById("reset-part").addEventListener("click", () => {
  if (!selected) return;
  pushUndoSnapshot(captureSnapshot());
  selected.userOffset.set(0, 0, 0);
  applyTransforms();
  selectPart(selected.id);
});
document.getElementById("delete-part").addEventListener("click", () => {
  if (selected) removePart(selected.id);
});
document.getElementById("reset-all").addEventListener("click", () => {
  pushUndoSnapshot(captureSnapshot());
  for (const part of parts) part.userOffset.set(0, 0, 0);
  exactExplodeMm = 0;
  syncExplodeReadout();
  applyTransforms();
  selectPart(selected?.id ?? null);
});
document.getElementById("clear-model").addEventListener("click", clearAllParts);
undoBtn.addEventListener("click", undo);
redoBtn.addEventListener("click", redo);

materialModeSelect.addEventListener("change", () => {
  for (const p of parts) applyMaterialModeToPart(p);
  selectPart(selected?.id ?? null);
  markDirty();
});
shConventionSelect.addEventListener("change", () => {
  splatCompositor.shConvention = Number(shConventionSelect.value) | 0;
  markDirty();
});
clipToggle.addEventListener("click", () => {
  const next = clipToggle.getAttribute("aria-pressed") !== "true";
  clipToggle.setAttribute("aria-pressed", String(next));
  clipControls.hidden = !next;
  updateClipPlanes();
});
for (const id of ["clip-xmin", "clip-xmax", "clip-ymin", "clip-ymax", "clip-zmin", "clip-zmax"]) {
  document.getElementById(id).addEventListener("input", updateClipPlanes);
}
measureToggle.addEventListener("click", () => {
  measureMode = !measureMode;
  if (measureMode && moveMode) moveToggle.click();
  measureToggle.setAttribute("aria-pressed", String(measureMode));
  renderer.domElement.style.cursor = measureMode ? "crosshair" : "";
});
document.getElementById("measure-clear").addEventListener("click", clearMeasurements);
document.getElementById("export-glb").addEventListener("click", () => {
  try {
    const bytes = exportMeshPartsToGlb(parts);
    downloadBlob(bytes, "scene-export.glb", "model/gltf-binary");
  } catch (err) { setStatus(`导出失败：${err.message}`); }
});
document.getElementById("export-ply").addEventListener("click", () => {
  const splatPart = (selected && selected.isSplat ? selected : null) || parts.find(p => p.isSplat);
  if (!splatPart) { setStatus("当前没有可导出的 3DGS 模型"); return; }
  const bytes = encodeGaussianPly(splatPart);
  downloadBlob(bytes, `${splatPart.name.replace(/\.[^.]+$/, "")}_sh${splatPart.shDegree}.ply`);
});

projToggle.addEventListener("click", () => toggleProjection());
wireframeToggle.addEventListener("click", () => {
  wireframeMode = !wireframeMode;
  wireframeToggle.setAttribute("aria-pressed", String(wireframeMode));
  for (const p of parts) applyMaterialModeToPart(p);
  markDirty();
});
gridToggle.addEventListener("click", () => {
  grid.visible = !grid.visible;
  gridToggle.setAttribute("aria-pressed", String(grid.visible));
  markDirty();
});
document.getElementById("view-strip").addEventListener("click", event => {
  const btn = event.target.closest("button[data-view]");
  if (btn) setStandardView(btn.dataset.view);
});
axisCanvas.addEventListener("click", () => setStandardView("iso"));
document.getElementById("fit-view").addEventListener("click", frameView);
const viewportHint = document.getElementById("viewport-hint");
const toggleHelpButton = document.getElementById("toggle-help");
toggleHelpButton.addEventListener("click", () => {
  const nextHidden = !viewportHint.hidden;
  viewportHint.hidden = nextHidden;
  toggleHelpButton.setAttribute("aria-pressed", String(!nextHidden));
});

window.addEventListener("keydown", event => {
  if ((event.ctrlKey || event.metaKey) && !event.altKey) {
    const lk = event.key.toLowerCase();
    if (lk === "z" && !event.shiftKey) { event.preventDefault(); undo(); return; }
    if (lk === "y" || (lk === "z" && event.shiftKey)) { event.preventDefault(); redo(); return; }
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target?.closest?.("input, select, textarea")) return;
  const k = event.key.toLowerCase();
  if (k === "f") { event.preventDefault(); frameView(); }
  else if (k === "r") { event.preventDefault(); document.getElementById("reset-all").click(); }
  else if (k === "p") { event.preventDefault(); toggleProjection(); }
  else if (k === "w") { event.preventDefault(); wireframeToggle.click(); }
  else if (k === "g") { event.preventDefault(); gridToggle.click(); }
  else if (k === "d") { event.preventDefault(); measureToggle.click(); }
  else if (k === "m" && !moveToggle.disabled) { event.preventDefault(); moveToggle.click(); }
  else if (k === "h" && selected) {
    event.preventDefault();
    selected.object.visible = !selected.object.visible;
    const row = partsList.querySelector(`.part-row[data-part="${selected.id}"] input[type="checkbox"]`);
    if (row) row.checked = selected.object.visible;
    if (selected.isSplat) splatCompositor.markDirty();
    summarize();
    markDirty();
  } else if ((event.key === "Delete" || event.key === "Backspace") && selected) {
    event.preventDefault();
    removePart(selected.id);
  } else if (event.key === "0") { event.preventDefault(); setStandardView("iso"); }
  else if (event.key === "1") { event.preventDefault(); setStandardView("front"); }
  else if (event.key === "2") { event.preventDefault(); setStandardView("back"); }
  else if (event.key === "3") { event.preventDefault(); setStandardView("left"); }
  else if (event.key === "4") { event.preventDefault(); setStandardView("right"); }
  else if (event.key === "5") { event.preventDefault(); setStandardView("top"); }
  else if (event.key === "?" || (event.key === "/" && event.shiftKey)) {
    event.preventDefault();
    toggleHelpButton.click();
  }
});

// ---------------- Render Loop & Debug API ----------------

function resize() {
  const width = viewport.clientWidth;
  const height = viewport.clientHeight;
  if (!width || !height) return;
  const aspect = width / height;
  perspCam.aspect = aspect;
  perspCam.updateProjectionMatrix();
  const halfH = (orthoCam.top - orthoCam.bottom) * 0.5 || 50;
  orthoCam.left = -halfH * aspect;
  orthoCam.right = halfH * aspect;
  orthoCam.updateProjectionMatrix();
  renderer.setSize(width, height, false);
  markDirty();
}
new ResizeObserver(resize).observe(viewport);
resize();
renderer.setAnimationLoop(() => {
  const moved = controls.update();
  if (!moved && !renderDirty) return;
  renderDirty = moved;
  const t0 = performance.now();
  const camDist = Math.max(1e-3, activeCam.position.distanceTo(controls.target));
  const desiredNear = Math.max(1e-4, camDist * 0.002);
  const desiredFar = Math.max(camDist * 50, assemblyCache.span * 40, 200);
  if (Math.abs(activeCam.near - desiredNear) / activeCam.near > 0.1 || Math.abs(activeCam.far - desiredFar) / activeCam.far > 0.1) {
    activeCam.near = desiredNear;
    activeCam.far = desiredFar;
    activeCam.updateProjectionMatrix();
  }
  splatCompositor.prepareFrame(activeCam, isInteracting, lastDrawMs);
  renderer.render(scene, activeCam);
  drawAxisGizmo();
  lastDrawMs = performance.now() - t0;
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
  splatInstanceCount: () => splatCompositor.geom?.instanceCount ?? 0,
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
    if (part.isSplat) splatCompositor.markDirty();
    markDirty();
    return true;
  },
  partVisible: name => {
    const part = parts.find(item => item.name === name || item.id === name);
    return part ? part.object.visible : null;
  },
  isOrtho: () => isOrtho,
  setProjection: ortho => toggleProjection(ortho),
  setView: setStandardView,
  setMaterialMode: mode => {
    materialModeSelect.value = mode;
    materialModeSelect.dispatchEvent(new Event("change"));
  },
  setShConvention: conv => {
    shConventionSelect.value = String(conv);
    shConventionSelect.dispatchEvent(new Event("change"));
  },
  setClipActive: active => {
    clipToggle.setAttribute("aria-pressed", String(!!active));
    clipControls.hidden = !active;
    updateClipPlanes();
  },
  setClipAxis: (axis, minPct, maxPct) => {
    document.getElementById(`clip-${axis}min`).value = String(minPct);
    document.getElementById(`clip-${axis}max`).value = String(maxPct);
    updateClipPlanes();
  },
  measurePointCount: () => measurePoints.length,
  addMeasurePoint: (x, y, z) => addMeasurePoint(new THREE.Vector3(x, y, z)),
  measureText: () => measureOutput.textContent,
  undo,
  redo,
  urdfJointCount: () => parts.reduce((s, p) => s + (p.urdfJoints?.length || 0), 0),
  setUrdfJointValue: (idx, val) => {
    const list = parts.flatMap(p => p.urdfJoints || []);
    if (!list[idx]) return false;
    applyUrdfJointValue(list[idx], val);
    return true;
  },
  exportGlbBytes: () => Array.from(exportMeshPartsToGlb(parts).slice(0, 12)),
  exportPlyBytes: name => {
    const p = parts.find(item => item.name === name || item.id === name);
    if (!p?.isSplat) return null;
    return Array.from(encodeGaussianPly(p).slice(0, 12));
  },
  loadPath,
  screen: name => {
    const part = parts.find(item => item.name === name || item.id === name);
    if (!part) return null;
    const box = new THREE.Box3().setFromObject(part.object);
    const point = box.getCenter(new THREE.Vector3()).project(activeCam);
    const rect = renderer.domElement.getBoundingClientRect();
    return [
      rect.left + ((point.x + 1) / 2) * rect.width,
      rect.top + ((1 - point.y) / 2) * rect.height,
    ];
  },
};
if (window.lucide) window.lucide.createIcons();

const modelParam = new URLSearchParams(location.search).get("model");
if (modelParam) {
  loadPath(modelParam);
} else {
  const tauriInvoke = getTauriInvoke();
  if (tauriInvoke) {
    tauriInvoke("get_launch_files").then(async files => {
      if (Array.isArray(files) && files.length) {
        for (const f of files) await loadPath(f);
      }
    }).catch(() => {});
  }
}
