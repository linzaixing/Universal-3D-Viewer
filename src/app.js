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
import {
  exportGltfJson,
  exportObjZip,
  exportPcdAscii,
  exportPlyMesh,
  exportPlyPointCloud,
  exportStlBinary,
  exportXyz,
} from "./exporters.js";
import { buildPointMesh, parsePointCloudBuffer, pointCloudGroup } from "./pointcloud.js";
import { collectDroppedFiles } from './file_drop.js';

const PALETTE = ["#0b8888", "#e59b39", "#4c809f", "#bd7559", "#7c6bb0",
  "#5d9c59", "#c05661", "#64748b", "#2f8f83", "#a3702d"];
const COMPANION_EXTS = new Set([".mtl", ".bin", ".png", ".jpg", ".jpeg", ".webp", ".bmp"]);
const MODEL_EXTS = new Set(['.stl', '.obj', '.ply', '.glb', '.gltf', '.3mf', '.fbx',
  '.urdf', '.step', '.stp', '.igs', '.iges', '.brep', '.splat', '.spz', '.ksplat',
  '.sog', '.xyz', '.pcd', '.las', '.pts', '.asc']);
const stlLoader = new STLLoader();
const plyLoader = new PLYLoader();
const gltfLoader = new GLTFLoader();

const viewport = document.getElementById("viewport");
const viewerArea = document.getElementById("viewer-area");
const emptyDropzone = document.getElementById("empty-dropzone");
const statusDot = document.getElementById("status-dot");
const partsList = document.getElementById("parts-list");
const selectAllParts = document.getElementById("select-all-parts");
const statusLine = document.getElementById("status-line");
const loadState = document.getElementById("load-state");
const explodeSlider = document.getElementById("explode-slider");
const explodeOutput = document.getElementById("explode-output");
const explodeModeSelect = document.getElementById("explode-mode");
const partProps = document.getElementById("part-props");
const toastEl = document.getElementById("toast");
const moveToggle = document.getElementById("move-toggle");
const materialModeSelect = document.getElementById("material-mode");
const bgModeSelect = document.getElementById("bg-mode");
const bgColorInput = document.getElementById("bg-color");
const envRange = document.getElementById("env-intensity");
const clipToggle = document.getElementById("clip-toggle");
const clipControls = document.getElementById("clip-controls");
const measureToggle = document.getElementById("measure-toggle");
const measureOutput = document.getElementById("measure-output");
const projToggle = document.getElementById("proj-toggle");
const displayModeSelect = document.getElementById("display-mode");
const splatAnimSelect = document.getElementById("splat-anim-mode");
const splatAnimReplay = document.getElementById("splat-anim-replay");
const gridToggle = document.getElementById("grid-toggle");
const orbitAxisSelect = document.getElementById("orbit-axis");
const undoBtn = document.getElementById("undo-btn");
const redoBtn = document.getElementById("redo-btn");
const urdfSection = document.getElementById("urdf-section");
const urdfJointsList = document.getElementById("urdf-joints-list");
const axisCanvas = document.getElementById("axis-gizmo");

const scene = new THREE.Scene();
scene.background = new THREE.Color("#eef2f3");
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance", preserveDrawingBuffer: true });
const BASE_PIXEL_RATIO = Math.min(window.devicePixelRatio || 1, 2);
const INTERACTION_PIXEL_RATIO = Math.min(BASE_PIXEL_RATIO, 1.5);
renderer.setPixelRatio(BASE_PIXEL_RATIO);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.localClippingEnabled = false;

// 转台轴 / 屏幕上方轴：默认 Z-up（CAD / 机器人惯例），可切换为 Y-up 以适配 Y 轴朝上的原始扫描模型
const UP_Z = new THREE.Vector3(0, 0, 1);
const UP_Y = new THREE.Vector3(0, 1, 0);
let orbitUpAxis = "z";

const perspCam = new THREE.PerspectiveCamera(40, 1, 0.05, 20000);
const orthoCam = new THREE.OrthographicCamera(-50, 50, 50, -50, 0.05, 20000);
// 本查看器统一使用 Z-up 世界坐标（CAD / 机器人 / 点云惯例）
perspCam.up.copy(UP_Z);
orthoCam.up.copy(UP_Z);
let activeCam = perspCam;
let isOrtho = false;

const controls = new OrbitControls(activeCam, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.09;
controls.screenSpacePanning = true;

let renderDirty = true;
let isInteracting = false;
let suppressInteracting = false;
let suppressRenderLoop = false;
let settleTimer = 0;
let lastDrawMs = 0;
function markDirty() { renderDirty = true; }
function markInteracting() {
  if (suppressInteracting) return;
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
const hemi = new THREE.HemisphereLight("#ffffff", "#8fa6ad", 2.2);
scene.add(hemi);
const key = new THREE.DirectionalLight("#ffffff", 2.6);
key.position.set(120, 160, 90);
scene.add(key);
const fill = new THREE.DirectionalLight("#dceaf5", 1.0);
fill.position.set(-110, 40, -80);
scene.add(fill);
// 中性环境贴图：避免金属材质（metalness≈1 的 GLB）在无环境反射时渲染成纯黑
const envCanvas = document.createElement("canvas");
envCanvas.width = 64;
envCanvas.height = 32;
const envCtx = envCanvas.getContext("2d");
const envGradient = envCtx.createLinearGradient(0, 0, 0, 32);
envGradient.addColorStop(0, "#ffffff");
envGradient.addColorStop(0.5, "#e2e9ec");
envGradient.addColorStop(1, "#9db0b7");
envCtx.fillStyle = envGradient;
envCtx.fillRect(0, 0, 64, 32);
const envSource = new THREE.CanvasTexture(envCanvas);
envSource.mapping = THREE.EquirectangularReflectionMapping;
envSource.colorSpace = THREE.SRGBColorSpace;
const pmremGenerator = new THREE.PMREMGenerator(renderer);
scene.environment = pmremGenerator.fromEquirectangular(envSource).texture;
scene.environmentIntensity = 0.35;
pmremGenerator.dispose();
envSource.dispose();

const grid = new THREE.GridHelper(200, 40, "#a9bcc2", "#d7e1e4");
// GridHelper 默认躺在 XZ 平面；旋转到 XY 平面，使法线指向 +Z
grid.rotation.x = Math.PI / 2;
grid.material.transparent = true;
grid.material.opacity = 0.5;
scene.add(grid);
const modelRoot = new THREE.Group();
scene.add(modelRoot);

const measureGroup = new THREE.Group();
scene.add(measureGroup);

// 桌面端默认关闭 3DGS 入场动画：载入后直接呈现完整模型，
// 避免动画中间态（高斯尚未汇聚）被误判为渲染不完整。网页版保留该演示效果。
const DEFAULT_SPLAT_ANIM_MODE = getTauriInvoke() ? "none" : "gather";
const splatCompositor = new GlobalSplatCompositor(scene, renderer, markDirty);
splatCompositor.setAnimMode(DEFAULT_SPLAT_ANIM_MODE);

const parts = [];
// 记录已归属某个零件的材质实例，用于把跨零件共用的材质拆开
const claimedMaterials = new WeakSet();
// 多选：与 selected 并存，selected 仅表示“主选中”（属性面板用它）
const selectedIds = new Set();
// 已载入的图片伴随文件（用于零件属性里手动指定贴图）
const imageFiles = new Map();
const textureCache = new Map();
let selected = null;
let moveMode = false;
let measureMode = false;
let displayMode = "solid";
const DISPLAY_MODE_LABEL = { solid: "实体", wireframe: "线框", points: "点云" };
let dragging = null;
let colorIndex = 0;
let exactExplodeMm = 0;
let explodeMaxMm = 50;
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
  // Commit any pending field change before restoring history, so blur cannot reapply the old field value.
  document.activeElement?.blur?.();
  if (!undoStack.length) return false;
  redoStack.push(captureSnapshot());
  applySnapshot(undoStack.pop());
  syncUndoButtons();
  return true;
}

function redo() {
  document.activeElement?.blur?.();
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
  if (part.isPointCloud) {
    syncPointCloudPart(part);
    return;
  }
  const useOrig = materialModeSelect.value === "original";
  const activeClipPlanes = clipToggle.getAttribute("aria-pressed") === "true" ? clipPlanes : null;
  part.object.traverse(node => {
    if (!node.isMesh) return;
    const chosen = (useOrig && node.userData.origMaterial) ? node.userData.origMaterial : node.userData.paletteMaterial;
    if (chosen) node.material = chosen;
    const mats = Array.isArray(node.material) ? node.material : [node.material];
    for (const m of mats) {
      if (!m) continue;
      m.wireframe = displayMode === "wireframe";
      m.visible = displayMode !== "points";
      m.opacity = part.opacity * (m.userData?.baseOpacity ?? 1);
      m.transparent = m.opacity < 1;
      m.depthWrite = m.opacity >= 1;
      m.clippingPlanes = activeClipPlanes;
      m.clipShadows = true;
      m.needsUpdate = true;
    }
    const points = node.userData.pointCloud;
    if (points) {
      points.material.opacity = part.opacity;
      points.material.needsUpdate = true;
    }
  });
}

// ---------------- 显示模式：实体 / 线框 / 点云 ----------------

const DISPLAY_MODE_ORDER = ["solid", "wireframe", "points"];

function pointCloudSize() {
  // 点尺寸必须按场景跨度等比缩放；之前 0.02 的绝对下限会把小尺度模型（如 0.2 单位的 PLY）
  // 的每个点撑成几十像素的大方块，叠在一起像一团色块而非点云。
  return Math.max(assemblyCache.span * 0.0032, 1e-5);
}

// 点云颜色与线框保持一致：跟随当前生效材质（色板色或原材质色、顶点色、贴图平均色）
function averageTextureColor(texture) {
  if (!texture?.image) return null;
  if (texture.userData?.avgColor) return texture.userData.avgColor;
  try {
    const size = 16;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(texture.image, 0, 0, size, size);
    const data = ctx.getImageData(0, 0, size, size).data;
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 0) continue;
      r += data[i];
      g += data[i + 1];
      b += data[i + 2];
      n += 1;
    }
    if (!n) return null;
    const color = new THREE.Color().setRGB(r / n / 255, g / n / 255, b / n / 255, THREE.SRGBColorSpace);
    texture.userData = texture.userData || {};
    texture.userData.avgColor = color;
    return color;
  } catch {
    return null;
  }
}

function pointColorForMaterial(source, part, hasVertexColor) {
  const color = new THREE.Color(source?.color ?? part.color);
  if (hasVertexColor) return color;
  const avg = averageTextureColor(source?.map);
  if (avg) color.multiply(avg);
  return color;
}

function usesVertexColors(source, geometry) {
  return !!(source?.vertexColors && geometry?.attributes?.color);
}

function ensurePointsForMesh(mesh, part) {
  if (mesh.userData.pointCloud) return mesh.userData.pointCloud;
  const geometry = mesh.geometry;
  if (!geometry?.attributes?.position) return null;
  const source = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  const hasVertexColor = usesVertexColors(source, geometry);
  const material = new THREE.PointsMaterial({
    size: pointCloudSize(),
    sizeAttenuation: true,
    vertexColors: hasVertexColor,
    color: pointColorForMaterial(source, part, hasVertexColor),
    transparent: true,
    opacity: part.opacity,
    depthWrite: true,
  });
  const points = new THREE.Points(geometry, material);
  points.userData.isPointCloud = true;
  // 点云仅用于显示，拾取仍由网格负责
  points.raycast = () => {};
  mesh.add(points);
  mesh.userData.pointCloud = points;
  return points;
}

function syncPointCloud(mesh, part, visible) {
  const points = visible ? ensurePointsForMesh(mesh, part) : mesh.userData.pointCloud;
  if (!points) return;
  points.visible = visible;
  if (!visible) return;
  const source = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  const hasVertexColor = usesVertexColors(source, mesh.geometry);
  points.material.size = pointCloudSize();
  points.material.opacity = part.opacity;
  points.material.vertexColors = hasVertexColor;
  points.material.clippingPlanes = source?.clippingPlanes ?? null;
  points.material.color.copy(pointColorForMaterial(source, part, hasVertexColor));
  points.material.needsUpdate = true;
}

function applyDisplayMode() {
  const pointsMode = displayMode === "points";
  for (const part of parts) {
    if (part.isSplat) continue;
    if (part.isPointCloud) {
      syncPointCloudPart(part);
      continue;
    }
    applyMaterialModeToPart(part);
    part.object.traverse(node => {
      if (!node.isMesh) return;
      syncPointCloud(node, part, pointsMode);
    });
  }
  markDirty();
}

function cycleDisplayMode() {
  if (!parts.some(part => !part.isSplat && (!part.isPointCloud || part.pointMesh))) return;
  const index = DISPLAY_MODE_ORDER.indexOf(displayMode);
  displayMode = DISPLAY_MODE_ORDER[(index + 1) % DISPLAY_MODE_ORDER.length];
  if (displayModeSelect) displayModeSelect.value = displayMode;
  applyDisplayMode();
  toast(`显示模式：${DISPLAY_MODE_LABEL[displayMode]}`);
}

function registerPart(name, object3d, source = name) {
  const meshes = [];
  const pointNodes = [];
  object3d.updateWorldMatrix(true, true);
  object3d.traverse(node => {
    if (node.isMesh) {
      if (!node.geometry.boundingBox) node.geometry.computeBoundingBox();
      meshes.push(node);
    } else if (node.isPoints && !node.userData.isPointCloud) {
      if (!node.geometry.boundingBox) node.geometry.computeBoundingBox();
      pointNodes.push(node);
    }
  });
  if (!meshes.length && !pointNodes.length) return null;
  const isSplat = !!object3d.userData.isGaussianSplat || meshes.some(m => m.userData.isGaussianSplat);
  const isPointCloud = !isSplat && meshes.length === 0 && pointNodes.length > 0;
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
    for (const points of pointNodes) {
      if (points.material) points.material.userData.baseOpacity = points.material.opacity ?? 1;
    }
  }
  // glTF/OBJ 经常在不同零件间复用同一个材质实例；这里按零件隔离实例，
  // 否则选中一个零件会把所有共用该材质的零件一起高亮，看起来像“选中不了”。
  object3d.traverse(node => {
    if (!node.isMesh || !node.material) return;
    const isolate = material => {
      if (!material) return material;
      if (!claimedMaterials.has(material)) {
        claimedMaterials.add(material);
        return material;
      }
      const copy = material.clone();
      copy.userData.hasOriginalMaterial = material.userData.hasOriginalMaterial;
      copy.userData.textureName = material.userData.textureName;
      copy.userData.baseOpacity = material.userData.baseOpacity;
      return copy;
    };
    node.material = Array.isArray(node.material) ? node.material.map(isolate) : isolate(node.material);
  });
  const box = new THREE.Box3().setFromObject(object3d);
  const center = box.getCenter(new THREE.Vector3());
  const sizeVec = box.isEmpty() ? new THREE.Vector3(1, 1, 1) : box.getSize(new THREE.Vector3());
  const splatCount = isSplat ? meshes.reduce((sum, m) => sum + (m.userData.splatCount || 0), 0) : 0;
  const shDegree = isSplat ? Math.max(0, ...meshes.map(m => m.userData.shDegree || 0)) : 0;
  const maxShDegree = isSplat ? Math.max(0, ...meshes.map(m => m.userData.maxShDegree ?? (m.userData.shDegree || 0))) : 0;
  const pointCount = isPointCloud
    ? pointNodes.reduce((sum, p) => sum + (p.geometry.attributes.position?.count || 0), 0)
    : 0;
  const part = {
    id: `part-${parts.length}`,
    name,
    source,
    object: object3d,
    color,
    basePosition: object3d.position.clone(),
    userOffset: new THREE.Vector3(),
    baseBox: box.clone(),
    center0: center.clone(),
    triangles: (isSplat || isPointCloud) ? 0 : meshes.reduce((sum, mesh) => sum + trianglesOf(mesh.geometry), 0),
    splatCount,
    shDegree,
    maxShDegree,
    renderStructure: isSplat ? describeShPipeline(shDegree, splatCount) : null,
    isSplat,
    isPointCloud,
    pointCount,
    pointsNode: isPointCloud ? pointNodes[0] : null,
    pointMesh: null,
    meshTriangles: 0,
    splatParsed: object3d.userData.parsedSplat || null,
    urdfJoints: object3d.userData.urdfJoints || null,
    initialW2c: object3d.userData.initialW2c || null,
    initialFov: object3d.userData.initialFov || null,
    opacity: 1.0,
  };
  if (isPointCloud && part.pointsNode) {
    const material = part.pointsNode.material;
    material.size = Math.max(sizeVec.length() * 0.004, 1e-5);
    if (material.vertexColors) material.color.set("#ffffff");
    else material.color.set(color);
    buildPointCloudMeshForPart(part);
  }
  if (isSplat && object3d.userData.parsedSplat?.shConvention !== undefined) {
    splatCompositor.shConvention = object3d.userData.parsedSplat.shConvention;
  }
  applyMaterialModeToPart(part);
  object3d.userData.partId = part.id;
  for (const mesh of meshes) mesh.userData.partId = part.id;
  for (const points of pointNodes) points.userData.partId = part.id;
  parts.push(part);
  if (!isSplat) modelRoot.add(object3d);
  else modelRoot.add(object3d);
  return part;
}

// 点云网格化：体素邻接三角化，作为实体的显示网格；也可切到线框查看边线
function buildPointCloudMeshForPart(part) {
  const points = part.pointsNode;
  const position = points?.geometry?.attributes?.position;
  if (!position) return null;
  const result = buildPointMesh(position.array, position.count);
  if (!result) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(position.array, 3));
  geometry.setIndex(new THREE.BufferAttribute(result.indices, 1));
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  const material = new THREE.MeshStandardMaterial({
    color: part.color,
    metalness: 0.08,
    roughness: 0.62,
    side: THREE.DoubleSide,
  });
  if (points.geometry.attributes.color) {
    material.vertexColors = true;
    material.color.set("#ffffff");
  }
  const mesh = new THREE.Mesh(geometry, material);
  mesh.userData.isPointCloudMesh = true;
  mesh.userData.partId = part.id;
  mesh.visible = displayMode !== "points";
  part.object.add(mesh);
  part.pointMesh = mesh;
  part.meshTriangles = result.triangles;
  return mesh;
}

function syncPointCloudPart(part) {
  const points = part.pointsNode;
  const mesh = part.pointMesh;
  const pointsMode = displayMode === "points";
  if (points) {
    points.visible = pointsMode || !mesh;
    const material = points.material;
    material.clippingPlanes = renderer.localClippingEnabled ? clipPlanes : null;
    material.opacity = part.opacity;
    material.transparent = part.opacity < 1;
    material.depthWrite = part.opacity >= 1;
    material.needsUpdate = true;
  }
  if (mesh) {
    mesh.visible = !pointsMode;
    const material = mesh.material;
    material.clippingPlanes = renderer.localClippingEnabled ? clipPlanes : null;
    material.wireframe = displayMode === "wireframe";
    material.opacity = part.opacity;
    material.transparent = part.opacity < 1;
    material.depthWrite = part.opacity >= 1;
    material.needsUpdate = true;
  }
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
  explodeMaxMm = Math.max(0.05, span * 0.55);
  exactExplodeMm = (Number(explodeSlider.value) / 100) * explodeMaxMm;
  syncExplodeReadout();
}

function syncExplodeReadout() {
  const pct = explodeMaxMm > 1e-6
    ? Math.min(100, Math.max(0, (exactExplodeMm / explodeMaxMm) * 100))
    : 0;
  explodeSlider.value = String(Number(pct.toFixed(1)));
  explodeOutput.textContent = `${Math.round(pct)}% · ${formatDist(exactExplodeMm)} mm`;
}

const transformShift = new THREE.Vector3();
const transformOffset = new THREE.Vector3();

function halfExtentOf(part, axis) {
  const box = part.baseBox;
  return Math.max(1e-6, (box.max[axis] - box.min[axis]) * 0.5);
}

function radiusOf(part) {
  const box = part.baseBox;
  const dx = box.max.x - box.min.x;
  const dy = box.max.y - box.min.y;
  const dz = box.max.z - box.min.z;
  return Math.max(1e-6, 0.5 * Math.sqrt(dx * dx + dy * dy + dz * dz));
}

function applyTransforms() {
  markDirty();
  const dist = exactExplodeMm;
  const mode = explodeModeSelect.value;
  const { center, maxRadius } = assemblyCache;
  if (mode === "x" || mode === "y" || mode === "z") {
    // 沿轴向按包围盒排序排布：相邻零件净间隙不小于 dist，中心重合的零件也会被分开
    const items = parts.map(part => ({
      part,
      c: part.center0[mode],
      half: halfExtentOf(part, mode),
    })).sort((a, b) => a.c - b.c);
    const gap = Math.max(0, dist);
    let cursor = -Infinity;
    let sumDelta = 0;
    for (const item of items) {
      const start = Math.max(item.c - item.half, cursor + gap);
      const newCenter = start + item.half;
      item.delta = newCenter - item.c;
      sumDelta += item.delta;
      cursor = newCenter + item.half;
    }
    // 抵消累积排布造成的整体漂移，保持装配中心不变
    const meanDelta = items.length ? sumDelta / items.length : 0;
    for (const item of items) {
      transformShift.set(0, 0, 0);
      transformShift[mode] = item.delta - meanDelta;
      item.part.object.position.copy(item.part.basePosition).add(item.part.userOffset).add(transformShift);
    }
  } else {
    // 径向爆炸：按包围球由内向外逐级排布，保证相邻零件的包围球不再相交
    const ratio = explodeMaxMm > 1e-6 ? Math.min(1, Math.max(0, dist / explodeMaxMm)) : 0;
    const items = parts.map(part => {
      const offset = transformOffset.copy(part.center0).sub(center);
      const radius = offset.length();
      const dir = radius < 1e-6 ? new THREE.Vector3(0, 0, 1) : offset.clone().divideScalar(radius);
      const base = mode === "radial-prop" ? dist * (radius / Math.max(maxRadius, 1e-6)) : dist;
      return { part, radius, dir, r: radiusOf(part), outer: radius + base };
    }).sort((a, b) => a.radius - b.radius);
    let prevOuter = -Infinity;
    let prevR = 0;
    for (const item of items) {
      const required = prevOuter + prevR + item.r;
      if (ratio > 0 && item.outer < required) {
        item.outer += (required - item.outer) * ratio;
      }
      prevOuter = item.outer;
      prevR = item.r;
    }
    for (const item of items) {
      item.part.object.position.copy(item.part.basePosition).add(item.part.userOffset)
        .addScaledVector(item.dir, item.outer - item.radius);
    }
  }
  if (parts.some(p => p.isSplat)) splatCompositor.markTransformDirty();
  updateClipPlanes();
}

function disposePartObject(object3d) {
  modelRoot.remove(object3d);
  object3d.traverse(node => {
    if (node.userData.pointCloud) {
      node.userData.pointCloud.material?.dispose?.();
      node.userData.pointCloud = null;
    }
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
    } else if (node.isPoints && !node.userData.isPointCloud) {
      node.geometry.dispose();
      node.material?.dispose?.();
    }
  });
}

function reindexParts() {
  parts.forEach((p, idx) => {
    p.id = `part-${idx}`;
    p.object.userData.partId = p.id;
    p.object.traverse(node => { if (node.isMesh || node.isPoints) node.userData.partId = p.id; });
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
    clearAllParts();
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
    slider.step = "any";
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

const collapsedSources = new Set();

function shortPartName(part) {
  const source = part.source || "";
  if (source && part.name.startsWith(`${source} · `)) return part.name.slice(source.length + 3);
  return part.name;
}

function childNodesOf(node) {
  return node.children.filter(child => {
    if (child.userData.isPointCloud || child.userData.isPointCloudMesh) return false;
    return child.isMesh || child.children.length;
  });
}

function nodeDisplayName(node, index) {
  if (node.name) return node.name;
  return node.isMesh ? `mesh ${index + 1}` : `节点 ${index + 1}`;
}

function appendChildRows(container, parent, depth, part) {
  const children = childNodesOf(parent);
  children.forEach((child, index) => {
    const kids = childNodesOf(child);
    // 折叠无信息量的容器节点：未命名的分组、与父级同名的包装层
    const redundant = (!child.name && !child.isMesh) || (!!parent.name && child.name === parent.name);
    if (redundant) {
      if (kids.length) appendChildRows(container, child, depth, part);
      return;
    }
    const row = document.createElement("div");
    row.className = "tree-row node-level";
    row.style.paddingLeft = `${18 + (depth + 1) * 13}px`;

    const hasChildren = kids.length > 0;
    const caret = document.createElement("button");
    caret.type = "button";
    caret.className = "tree-caret";
    caret.textContent = child.userData.__collapsed ? "▸" : "▾";
    caret.disabled = !hasChildren;
    if (hasChildren) {
      caret.addEventListener("click", () => {
        child.userData.__collapsed = !child.userData.__collapsed;
        refreshPartsList();
      });
    }

    const icon = document.createElement("span");
    icon.className = "tree-icon";
    icon.textContent = child.isMesh ? "▦" : "▣";

    const name = document.createElement("button");
    name.type = "button";
    name.className = "tree-name";
    name.textContent = nodeDisplayName(child, index);
    name.title = `${part.name} / ${nodeDisplayName(child, index)}`;
    name.addEventListener("click", event => {
    const additive = event.ctrlKey || event.metaKey || event.shiftKey;
    selectPart(part.id, { additive });
  });

    const vis = document.createElement("input");
    vis.type = "checkbox";
    vis.className = "tree-vis";
    vis.checked = child.visible;
    vis.title = "显示 / 隐藏该节点";
    vis.addEventListener("change", () => {
      child.visible = vis.checked;
      if (part.isSplat) splatCompositor.markDirty();
      markDirty();
    });

    row.append(caret, icon, name, vis);
    container.appendChild(row);

    if (hasChildren && !child.userData.__collapsed) {
      appendChildRows(container, child, depth + 1, part);
    }
  });
}

function buildTreeRow(part) {
  const row = document.createElement("div");
  row.className = "tree-row";
  row.dataset.part = part.id;
  row.classList.toggle("selected", selectedIds.has(part.id));

  const nestedChildren = !part.isSplat && childNodesOf(part.object).length > 0;
  const expanded = !!part.object.userData.__expanded;
  const caret = document.createElement("button");
  caret.type = "button";
  caret.className = "tree-caret";
  caret.textContent = nestedChildren && expanded ? "▾" : "▸";
  caret.disabled = !nestedChildren;
  if (nestedChildren) {
    caret.setAttribute("aria-label", expanded ? "折叠子节点" : "展开子节点");
    caret.addEventListener("click", () => {
      part.object.userData.__expanded = !expanded;
      refreshPartsList();
    });
  }

  const icon = document.createElement("span");
  icon.className = "tree-icon";
  icon.textContent = part.isSplat ? "✦" : (part.isPointCloud ? "⁘" : "▦");

  const name = document.createElement("button");
  name.type = "button";
  name.className = "tree-name";
  name.textContent = shortPartName(part);
  name.title = part.isSplat
    ? `${part.name} · ${part.splatCount.toLocaleString()} 高斯`
    : part.isPointCloud
      ? `${part.name} · ${part.pointCount.toLocaleString()} 点`
      : `${part.name} · ${part.triangles.toLocaleString()} 三角面`;
  name.addEventListener("click", event => {
    const additive = event.ctrlKey || event.metaKey || event.shiftKey;
    selectPart(part.id, { additive });
  });

  const vis = document.createElement("input");
  vis.type = "checkbox";
  vis.className = "tree-vis";
  vis.checked = part.object.visible;
  vis.title = "显示 / 隐藏";
  vis.setAttribute("aria-label", `显示 ${part.name}`);
  vis.addEventListener("change", () => {
    part.object.visible = vis.checked;
    if (part.isSplat) splatCompositor.markDirty();
    summarize();
    markDirty();
  });

  row.append(caret, icon, name, vis);
  return row;
}

function refreshPartsList() {
  partsList.textContent = "";
  if (!parts.length) {
    const empty = document.createElement("p");
    empty.className = "empty-hint";
    empty.textContent = "尚未加载模型。点击“添加文件”或拖拽文件到视口。";
    partsList.appendChild(empty);
    return;
  }
  const groups = new Map();
  for (const part of parts) {
    const source = part.source || part.name;
    if (!groups.has(source)) groups.set(source, []);
    groups.get(source).push(part);
  }
  const showHeaders = groups.size > 1 || [...groups.values()].some(list => list.length > 1);
  for (const [source, list] of groups) {
    if (showHeaders) {
      const collapsed = collapsedSources.has(source);
      const head = document.createElement("div");
      head.className = "tree-group-row";
      const caret = document.createElement("button");
      caret.type = "button";
      caret.className = "tree-caret";
      caret.textContent = collapsed ? "▸" : "▾";
      caret.setAttribute("aria-label", `${collapsed ? "展开" : "折叠"} ${source}`);
      caret.addEventListener("click", () => {
        if (collapsedSources.has(source)) collapsedSources.delete(source);
        else collapsedSources.add(source);
        refreshPartsList();
      });
      const nameEl = document.createElement("span");
      nameEl.className = "tree-group-name";
      nameEl.textContent = source;
      nameEl.title = source;
      const countEl = document.createElement("span");
      countEl.className = "tree-group-count";
      countEl.textContent = `${list.length}`;
      head.append(caret, nameEl, countEl);
      partsList.appendChild(head);
      if (collapsed) continue;
    }
    for (const part of list) {
      const row = buildTreeRow(part);
      if (showHeaders) row.classList.add("nested");
      partsList.appendChild(row);
      if (!part.isSplat && part.object.userData.__expanded) {
        appendChildRows(partsList, part.object, 0, part);
      }
    }
  }
  summarize();
  syncSelectAllCheckbox();
}

function refreshPartsTreeSelection() {
  for (const row of partsList.querySelectorAll(".tree-row")) {
    row.classList.toggle("selected", selectedIds.has(row.dataset.part));
  }
}

function syncSelectAllCheckbox() {
  if (!selectAllParts) return;
  const total = parts.length;
  const picked = selectedIds.size;
  selectAllParts.checked = total > 0 && picked === total;
  selectAllParts.indeterminate = picked > 0 && picked < total;
  selectAllParts.disabled = total === 0;
}

function currentTextureName(part) {
  let found = null;
  part.object.traverse(node => {
    if (found || !node.isMesh) return;
    const mats = Array.isArray(node.material) ? node.material : [node.material];
    for (const material of mats) {
      if (material?.map) {
        found = material.userData?.textureName || null;
        break;
      }
    }
  });
  return found;
}

async function textureForImage(name) {
  const key = String(name).toLowerCase();
  if (textureCache.has(key)) return textureCache.get(key);
  const file = imageFiles.get(key);
  if (!file) return null;
  const bmp = await createImageBitmap(new Blob([await file.arrayBuffer()]));
  const canvas = document.createElement("canvas");
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  const ctx = canvas.getContext("2d");
  ctx.translate(0, bmp.height);
  ctx.scale(1, -1);
  ctx.drawImage(bmp, 0, 0);
  bmp.close?.();
  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.userData.fileName = name;
  tex.needsUpdate = true;
  textureCache.set(key, tex);
  return tex;
}

async function applyPartTexture(part, name) {
  const tex = name ? await textureForImage(name) : null;
  if (name && !tex) throw new Error(`未找到图片 ${name}`);
  part.object.traverse(node => {
    if (!node.isMesh) return;
    const mats = Array.isArray(node.material) ? node.material : [node.material];
    for (const material of mats) {
      if (!material) continue;
      material.map = tex;
      material.color.set(tex ? 0xffffff : 0xcccccc);
      material.userData.textureName = tex ? name : null;
      material.needsUpdate = true;
    }
  });
  markDirty();
  selectPart(part.id);
}

function renderMultiSelection() {
  if (!partProps) return;
  const list = [...selectedIds].map(id => parts.find(p => p.id === id)).filter(Boolean);
  const rowOf = (label, node) => {
    const row = document.createElement("div");
    row.className = "prop-row";
    const lab = document.createElement("span");
    lab.className = "prop-label";
    lab.textContent = label;
    row.append(lab, node);
    partProps.appendChild(row);
  };

  const countEl = document.createElement("span");
  countEl.className = "prop-value";
  countEl.textContent = `已选择 ${list.length} 个零件`;
  rowOf("批量", countEl);

  const visBox = document.createElement("input");
  visBox.type = "checkbox";
  visBox.checked = list.every(p => p.object.visible);
  visBox.setAttribute("aria-label", "批量显示零件");
  visBox.addEventListener("change", () => {
    for (const p of list) p.object.visible = visBox.checked;
    if (list.some(p => p.isSplat)) splatCompositor.markDirty();
    refreshPartsList();
    markDirty();
  });
  rowOf("全部可见", visBox);

  const opacity = document.createElement("input");
  opacity.type = "range";
  opacity.min = "0";
  opacity.max = "100";
  const initial = Math.round((list[0]?.opacity ?? 1) * 100);
  opacity.value = String(initial);
  opacity.setAttribute("aria-label", "批量透明度");
  const opacityValue = document.createElement("span");
  opacityValue.className = "prop-unit";
  opacityValue.textContent = `${initial}%`;
  opacity.addEventListener("input", () => {
    const value = Number(opacity.value) / 100;
    for (const p of list) applyPartOpacity(p, value);
    opacityValue.textContent = `${opacity.value}%`;
  });
  const opacityWrap = document.createElement("span");
  opacityWrap.style.display = "inline-flex";
  opacityWrap.style.alignItems = "center";
  opacityWrap.style.gap = "6px";
  opacityWrap.append(opacity, opacityValue);
  rowOf("透明度", opacityWrap);

  const hint = document.createElement("p");
  hint.className = "empty-hint";
  hint.textContent = "Ctrl / Shift + 点击左侧条目可增减选择；只选一个后展示单件属性。";
  partProps.appendChild(hint);
}

function renderPartProps() {
  if (!partProps) return;
  partProps.textContent = "";
  if (!selected) {
    const empty = document.createElement("p");
    empty.className = "empty-hint";
    empty.textContent = "未选中零件：在视口点击或在左侧树中选择";
    partProps.appendChild(empty);
    return;
  }
  if (selectedIds.size > 1) {
    renderMultiSelection();
    return;
  }
  const part = selected;
  const addRow = (label, node) => {
    const row = document.createElement("div");
    row.className = "prop-row";
    const lab = document.createElement("span");
    lab.className = "prop-label";
    lab.textContent = label;
    row.append(lab, node);
    partProps.appendChild(row);
    return row;
  };

  const nameEl = document.createElement("span");
  nameEl.className = "prop-value";
  nameEl.textContent = part.name;
  nameEl.title = part.name;
  addRow("名称", nameEl);

  const infoEl = document.createElement("span");
  infoEl.className = "prop-value";
  infoEl.textContent = part.isSplat
    ? `3DGS · ${part.splatCount.toLocaleString()} 高斯 · SH${part.shDegree}`
    : part.isPointCloud
      ? `点云 · ${part.pointCount.toLocaleString()} 点${part.meshTriangles ? ` · 网格 ${part.meshTriangles.toLocaleString()} 面` : " · 未网格化"}`
      : `网格 · ${part.triangles.toLocaleString()} 三角面`;
  addRow("类型", infoEl);

  const visBox = document.createElement("input");
  visBox.type = "checkbox";
  visBox.checked = part.object.visible;
  visBox.setAttribute("aria-label", "显示零件");
  visBox.addEventListener("change", () => {
    part.object.visible = visBox.checked;
    if (part.isSplat) splatCompositor.markDirty();
    refreshPartsList();
    markDirty();
  });
  addRow("可见", visBox);

  const opacity = document.createElement("input");
  opacity.type = "range";
  opacity.min = "0";
  opacity.max = "100";
  opacity.value = String(Math.round(part.opacity * 100));
  opacity.setAttribute("aria-label", "零件透明度");
  const opacityValue = document.createElement("span");
  opacityValue.className = "prop-unit";
  opacityValue.textContent = `${Math.round(part.opacity * 100)}%`;
  opacity.addEventListener("input", () => {
    applyPartOpacity(part, Number(opacity.value) / 100);
    opacityValue.textContent = `${opacity.value}%`;
  });
  addRow("透明度", opacity).appendChild(opacityValue);

  if (!part.isSplat) {
    const color = document.createElement("input");
    color.type = "color";
    color.value = part.color;
    color.setAttribute("aria-label", "零件颜色");
    color.addEventListener("input", () => {
      part.color = color.value;
      part.object.traverse(node => {
        if (node.isMesh && node.userData.paletteMaterial) node.userData.paletteMaterial.color.set(color.value);
        if (node.isMesh && !part.isPointCloud) {
          const materials = Array.isArray(node.material) ? node.material : [node.material];
          for (const material of materials) material.color?.set(color.value);
        }
        if (part.isPointCloud && node.isPoints && !node.userData.isPointCloud) {
          node.material.vertexColors = false;
          node.material.color.set(color.value);
          node.material.needsUpdate = true;
        }
        if (part.isPointCloud && node.userData.isPointCloudMesh) {
          node.material.vertexColors = false;
          node.material.color.set(color.value);
          node.material.needsUpdate = true;
        }
      });
      markDirty();
    });
    addRow("颜色", color);
  }

  if (!part.isSplat && !part.isPointCloud && imageFiles.size) {
    const texSelect = document.createElement("select");
    texSelect.className = "prop-select";
    const none = document.createElement("option");
    none.value = "";
    none.textContent = "（无贴图）";
    texSelect.appendChild(none);
    for (const name of imageFiles.keys()) {
      const opt = document.createElement("option");
      opt.value = name;
      opt.textContent = name;
      texSelect.appendChild(opt);
    }
    const current = currentTextureName(part);
    if (current && imageFiles.has(current.toLowerCase())) texSelect.value = current.toLowerCase();
    texSelect.addEventListener("change", async () => {
      try {
        await applyPartTexture(part, texSelect.value);
        toast(texSelect.value ? `已应用贴图 ${texSelect.value}` : "已移除贴图");
      } catch (error) {
        toast(`贴图应用失败：${error.message}`);
      }
    });
    addRow("贴图", texSelect);

    const activeName = currentTextureName(part);
    if (activeName && imageFiles.has(activeName.toLowerCase())) {
      const preview = document.createElement("canvas");
      preview.width = 64;
      preview.height = 64;
      preview.className = "tex-preview";
      preview.title = activeName;
      const file = imageFiles.get(activeName.toLowerCase());
      file.arrayBuffer()
        .then(buf => createImageBitmap(new Blob([buf])))
        .then(bmp => {
          preview.getContext("2d").drawImage(bmp, 0, 0, 64, 64);
          bmp.close?.();
        })
        .catch(() => {});
      addRow("预览", preview);
    }
  }

  for (const axis of ["x", "y", "z"]) {
    const input = document.createElement("input");
    input.type = "number";
    input.step = "0.5";
    input.value = part.userOffset[axis].toFixed(2);
    input.setAttribute("aria-label", `${axis.toUpperCase()} 偏移 (mm)`);
    input.title = `${axis.toUpperCase()} 偏移 (mm)`;
    input.addEventListener("change", () => {
      const value = Number(input.value) || 0;
      if (value === part.userOffset[axis]) return;
      pushUndoSnapshot(captureSnapshot());
      part.userOffset[axis] = value;
      applyTransforms();
    });
    const row = addRow(`偏移 ${axis.toUpperCase()}`, input);
    const unit = document.createElement("span");
    unit.className = "prop-unit";
    unit.textContent = "mm";
    row.appendChild(unit);
  }

  if (part.isSplat && part.maxShDegree > 0) {
    const shSelect = document.createElement("select");
    shSelect.className = "prop-select";
    shSelect.setAttribute("aria-label", `${part.name} SH等级`);
    for (let d = 0; d <= part.maxShDegree; d++) {
      const opt = document.createElement("option");
      opt.value = String(d);
      opt.textContent = d === 0 ? "SH0 (纯漫反射)" : `SH${d}`;
      if (d === part.shDegree) opt.selected = true;
      shSelect.appendChild(opt);
    }
    shSelect.addEventListener("change", () => {
      setPartShDegree(part.id, Number(shSelect.value));
    });
    addRow("SH 等级", shSelect);

    const convSelect = document.createElement("select");
    convSelect.className = "prop-select";
    convSelect.setAttribute("aria-label", "3DGS SH 轴序");
    for (const [val, label] of [["1", "标准 3DGS (COLMAP)"], ["0", "e3nn (PanSplat)"]]) {
      const opt = document.createElement("option");
      opt.value = val;
      opt.textContent = label;
      if (String(splatCompositor.shConvention) === val) opt.selected = true;
      convSelect.appendChild(opt);
    }
    convSelect.addEventListener("change", () => {
      splatCompositor.shConvention = Number(convSelect.value) | 0;
      markDirty();
    });
    addRow("SH 轴序", convSelect);

    if (part.renderStructure) {
      const pipeInfo = document.createElement("div");
      pipeInfo.id = "render-pipeline-info";
      pipeInfo.className = "sh-pipeline-badge";
      pipeInfo.textContent = part.renderStructure.summary;
      partProps.appendChild(pipeInfo);
    }
  }

  if (part.isSplat) {
    const animRowWrap = document.createElement("div");
    animRowWrap.style.display = "flex";
    animRowWrap.style.gap = "6px";
    animRowWrap.style.flex = "1";
    const animSel = document.createElement("select");
    animSel.className = "prop-select";
    animSel.setAttribute("aria-label", "3DGS 入场动画（属性）");
    for (const [val, label] of [["gather", "粒子汇聚"], ["wave", "点云扫描波"], ["stagger", "稀疏渐密"], ["none", "关闭"]]) {
      const opt = document.createElement("option");
      opt.value = val;
      opt.textContent = label;
      if (splatCompositor.animMode === val) opt.selected = true;
      animSel.appendChild(opt);
    }
    animSel.addEventListener("change", () => {
      if (splatAnimSelect) splatAnimSelect.value = animSel.value;
      splatCompositor.setAnimMode(animSel.value);
    });
    const replayBtn = document.createElement("button");
    replayBtn.type = "button";
    replayBtn.className = "toggle-button";
    replayBtn.style.height = "26px";
    replayBtn.style.padding = "0 8px";
    replayBtn.textContent = "重播";
    replayBtn.addEventListener("click", () => {
      if (splatCompositor.animMode === "none") {
        animSel.value = "gather";
        if (splatAnimSelect) splatAnimSelect.value = "gather";
        splatCompositor.setAnimMode("gather");
      } else {
        splatCompositor.startAnimation();
      }
    });
    animRowWrap.append(animSel, replayBtn);
    addRow("入场动画", animRowWrap);
  }

  const actions = document.createElement("div");
  actions.className = "prop-actions";
  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.textContent = "复位偏移";
  resetBtn.addEventListener("click", () => {
    pushUndoSnapshot(captureSnapshot());
    part.userOffset.set(0, 0, 0);
    applyTransforms();
    renderPartProps();
  });
  const delBtn = document.createElement("button");
  delBtn.type = "button";
  delBtn.textContent = "删除零件";
  delBtn.addEventListener("click", () => removePart(part.id));
  actions.append(resetBtn, delBtn);
  partProps.appendChild(actions);
}

function setPartShDegree(idOrName, degree) {
  const part = parts.find(p => p.id === idOrName || p.name === idOrName);
  if (!part || !part.isSplat) return false;
  const clamped = Math.max(0, Math.min(part.maxShDegree, Number(degree) | 0));
  part.shDegree = clamped;
  part.renderStructure = describeShPipeline(clamped, part.splatCount);
  part.object.userData.shDegree = clamped;
  splatCompositor.finishAnimation();
  splatCompositor.markDirty();
  const row = partsList.querySelector(`.tree-row[data-part="${part.id}"]`);
  if (row) {
    const titleBtn = row.querySelector(".tree-name");
    if (titleBtn) titleBtn.title = `${part.name} · ${part.splatCount.toLocaleString()} 高斯 · SH${part.shDegree}`;
  }
  if (selected === part) selectPart(part.id);
  summarize();
  markDirty();
  return true;
}

function applyPartOpacity(part, value) {
  part.opacity = value;
  if (part.isSplat) {
    splatCompositor.markOpacityDirty();
  } else {
    applyMaterialModeToPart(part);
  }
  markDirty();
}

function summarize() {
  if (emptyDropzone) emptyDropzone.hidden = parts.length > 0;
  if (statusDot) statusDot.classList.toggle("active", parts.length > 0);
  updateCapabilitiesUi();
  if (!parts.length) {
    setStatus("未加载模型");
    return;
  }
  const box = new THREE.Box3();
  for (const part of parts) if (part.object.visible) box.expandByObject(part.object);
  const size = box.isEmpty() ? new THREE.Vector3() : box.getSize(new THREE.Vector3());
  const triangles = parts.reduce((sum, part) => sum + part.triangles, 0);
  const splats = parts.reduce((sum, part) => sum + part.splatCount, 0);
  const points = parts.reduce((sum, part) => sum + (part.pointCount || 0), 0);
  const stats = [];
  stats.push(`${parts.length} 个模型/零件`);
  if (triangles > 0) stats.push(`${Math.round(triangles).toLocaleString()} 三角面`);
  if (points > 0) stats.push(`${points.toLocaleString()} 点`);
  if (splats > 0) stats.push(`${splats.toLocaleString()} 高斯`);
  stats.push(`包围盒 ${size.x.toFixed(1)} × ${size.y.toFixed(1)} × ${size.z.toFixed(1)} mm`);
  setStatus(stats.join(" · "));
}

function updateCapabilitiesUi() {
  const hasMesh = parts.some(p => !p.isSplat && (!p.isPointCloud || p.pointMesh));
  const hasPoints = parts.some(p => !p.isSplat);
  const hasSplat = parts.some(p => p.isSplat);
  const capabilities = {
    model: parts.length > 0,
    selection: !!selected,
    assembly: parts.length > 1,
    mesh: hasMesh,
    points: hasPoints,
    splat: hasSplat,
    measure: hasPoints,
  };
  for (const el of document.querySelectorAll('[data-capability]')) {
    const supported = !!capabilities[el.dataset.capability];
    el.hidden = !supported;
    if ('disabled' in el) el.disabled = !supported;
    if (!supported && el.tagName === 'DETAILS') el.open = false;
  }
  // Export capability depends on actual geometry, even when the display is in points mode.
  for (const [ids, supported] of [
    [["export-glb", "export-gltf", "export-obj", "export-stl", "export-mesh-ply"], hasMesh],
    [["export-xyz", "export-pcd", "export-pc-ply"], hasPoints],
    [["export-ply"], hasSplat],
  ]) {
    for (const id of ids) {
      const button = document.getElementById(id);
      button.hidden = !supported;
      button.disabled = !supported;
    }
  }
  if (!hasMesh && displayMode !== 'solid') {
    displayMode = 'solid';
    displayModeSelect.value = 'solid';
    applyDisplayMode();
  }
}

function applySelectionHighlight() {
  for (const part of parts) {
    const isSel = selectedIds.has(part.id);
    if (part.isSplat) continue;
    part.object.traverse(node => {
      if (!node.isMesh) return;
      const mats = Array.isArray(node.material) ? node.material : [node.material];
      for (const m of mats) {
        if (!m?.emissive) continue;
        // 贴图材质也给出选中反馈，但强度降低，避免把整张贴图染成橙色
        m.emissive.set(isSel ? "#ff9500" : "#000000");
        m.emissiveIntensity = isSel ? (m.map ? 0.22 : 0.6) : 0;
      }
    });
  }
}

function commitSelection() {
  applySelectionHighlight();
  refreshPartsTreeSelection();
  renderPartProps();
  moveToggle.disabled = !selected || selectedIds.size > 1;
  updateCapabilitiesUi();
  syncSelectAllCheckbox();
  markDirty();
}

function selectPart(id, options = {}) {
  if (!id) {
    selectedIds.clear();
    selected = null;
  } else {
    if (options.additive) {
      if (selectedIds.has(id)) selectedIds.delete(id);
      else selectedIds.add(id);
    } else {
      selectedIds.clear();
      selectedIds.add(id);
    }
    selected = selectedIds.has(id)
      ? parts.find(part => part.id === id)
      : parts.find(part => selectedIds.has(part.id)) || null;
  }
  commitSelection();
}

let loadGeneration = 0;

function clearAllParts() {
  loadGeneration += 1;
  document.body.dataset.viewerReady = "false";
  dragging = null;
  if (settleTimer) clearTimeout(settleTimer);
  settleTimer = 0;
  isInteracting = false;
  controls.enabled = true;
  // Drain OrbitControls damping before framing the next model.
  suppressInteracting = true;
  controls.enableDamping = false;
  controls.update();
  controls.enableDamping = true;
  suppressInteracting = false;
  for (const part of parts) disposePartObject(part.object);
  parts.length = 0;
  colorIndex = 0;
  selected = null;
  selectedIds.clear();
  exactExplodeMm = 0;
  explodeMaxMm = 50;
  explodeModeSelect.value = 'radial-prop';
  explodeSnapBeforeDrag = null;
  collapsedSources.clear();
  imageFiles.clear();
  for (const tex of textureCache.values()) tex.dispose();
  textureCache.clear();
  displayMode = 'solid';
  displayModeSelect.value = 'solid';
  materialModeSelect.value = 'original';
  measureMode = false;
  measureToggle.setAttribute('aria-pressed', 'false');
  clipToggle.setAttribute('aria-pressed', 'false');
  clipControls.hidden = true;
  for (const axis of ['x', 'y', 'z']) {
    document.getElementById(`clip-${axis}min`).value = '0';
    document.getElementById(`clip-${axis}max`).value = '100';
  }
  renderer.localClippingEnabled = false;
  splatCompositor.clipActive = false;
  splatCompositor.shConvention = 1;
  splatCompositor.animMode = DEFAULT_SPLAT_ANIM_MODE;
  if (splatAnimSelect) splatAnimSelect.value = DEFAULT_SPLAT_ANIM_MODE;
  splatCompositor.finishAnimation();
  perspCam.fov = 40;
  perspCam.zoom = 1;
  orthoCam.zoom = 1;
  isOrtho = false;
  activeCam = perspCam;
  controls.object = activeCam;
  projToggle.textContent = '透视';
  projToggle.setAttribute('aria-pressed', 'false');
  bgModeSelect.value = 'gradient';
  bgColorInput.value = '#eef2f3';
  envRange.value = '100';
  applyBackground();
  applyEnvIntensity();
  grid.visible = true;
  gridToggle.setAttribute('aria-pressed', 'true');
  document.getElementById('viewport-hint').hidden = false;
  document.getElementById('toggle-help').setAttribute('aria-pressed', 'true');
  renderer.domElement.style.cursor = '';
  viewerArea?.classList.remove('drag-active');
  clearTimeout(toastTimer);
  toastEl.hidden = true;
  toastEl.classList.remove('show');
  toastEl.textContent = '';
  for (const menu of document.querySelectorAll('.menu')) menu.open = false;
  loadState.hidden = true;
  loadState.textContent = '';
  loadState.title = '';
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
  frameView();
  markDirty();
}

// ---------------- Section Clipping & Two-Point Measurement ----------------

let lastClipActive = null;

function updateClipPlanes() {
  const active = clipToggle.getAttribute("aria-pressed") === "true";
  const activeChanged = active !== lastClipActive;
  lastClipActive = active;
  renderer.localClippingEnabled = active;
  splatCompositor.clipActive = active;
  // 未开启剖切时，位置/爆炸变化不需要重新计算包围盒和刷新每个材质。
  if (!active) {
    if (activeChanged) for (const p of parts) applyMaterialModeToPart(p);
    markDirty();
    return;
  }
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

  splatCompositor.clipMin.set(Math.min(xmin, xmax), Math.min(ymin, ymax), Math.min(zmin, zmax));
  splatCompositor.clipMax.set(Math.max(xmin, xmax), Math.max(ymin, ymax), Math.max(zmin, zmax));
  if (activeChanged) for (const p of parts) applyMaterialModeToPart(p);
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
  raycaster.params.Points = { threshold: Math.max(0.01, assemblyCache.span * 0.004) };
  const meshList = [];
  for (const part of parts) {
    if (!part.object.visible || part.isSplat) continue;
    part.object.traverse(node => {
      if (node.isMesh) meshList.push(node);
      else if (node.isPoints && !node.userData.isPointCloud) meshList.push(node);
    });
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
  loadState.hidden = true;
});

function setStandardView(viewKey) {
  const box = new THREE.Box3();
  for (const part of parts) if (part.object.visible) box.expandByObject(part.object);
  if (box.isEmpty()) box.setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(100, 100, 100));
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z, 0.05);
  const distance = maxDim * 1.9;
  const yUp = orbitUpAxis === "y";
  const dirs = yUp ? {
    iso: new THREE.Vector3(1, 0.8, 1),
    front: new THREE.Vector3(0, 0, 1),
    back: new THREE.Vector3(0, 0, -1),
    left: new THREE.Vector3(-1, 0, 0),
    right: new THREE.Vector3(1, 0, 0),
    top: new THREE.Vector3(0, 1, 0.001),
    bottom: new THREE.Vector3(0, -1, 0.001),
  } : {
    iso: new THREE.Vector3(1, -1, 0.85),
    front: new THREE.Vector3(0, -1, 0),
    back: new THREE.Vector3(0, 1, 0),
    left: new THREE.Vector3(-1, 0, 0),
    right: new THREE.Vector3(1, 0, 0),
    // 俯视/仰视几乎与 Z 轴平行，用 0.001 的偏移避开 lookAt 退化；
    // 取 y 负向偏移让俯视保持 +X 向右、+Y 向上（标准平面图方向）。
    top: new THREE.Vector3(0, -0.001, 1),
    bottom: new THREE.Vector3(0, -0.001, -1),
  };
  const dir = (dirs[viewKey] || dirs.iso).clone().normalize();
  controls.target.copy(center);
  activeCam.position.copy(center).addScaledVector(dir, distance);
  activeCam.up.copy(yUp ? UP_Y : UP_Z);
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
  suppressInteracting = true;
  controls.update();
  suppressInteracting = false;
  if (yUp) grid.position.set(center.x, box.min.y - size.length() * 0.02, center.z);
  else grid.position.set(center.x, center.y, box.min.z - size.length() * 0.02);
  grid.scale.setScalar(maxDim / 50);
  markDirty();
}

// 切换转台轴（同时改变屏幕上方轴）：Z 轴为默认 Z-up；Y 轴适合 Y-up 原始模型（水平拖动绕 Y 转）
function setOrbitUpAxis(axis) {
  orbitUpAxis = axis === "y" ? "y" : "z";
  const up = orbitUpAxis === "y" ? UP_Y : UP_Z;
  perspCam.up.copy(up);
  orthoCam.up.copy(up);
  // OrbitControls 在构造时缓存了 object.up → (0,1,0) 的旋转（_quat），切换上轴后必须同步，
  // 否则拖动仍绕旧轴旋转。
  controls._quat.setFromUnitVectors(up, new THREE.Vector3(0, 1, 0));
  controls._quatInverse.copy(controls._quat).invert();
  if (orbitAxisSelect) orbitAxisSelect.value = orbitUpAxis;
  // GridHelper 默认躺在 XZ 平面（法线 +Y）；Z-up 时旋到 XY 平面（法线 +Z）。
  grid.rotation.x = orbitUpAxis === "y" ? 0 : Math.PI / 2;
  setStandardView("iso");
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

async function parseBuffer(name, buffer, resolveCompanion, imageCompanions = []) {
  const suffix = suffixOf(name);
  if (suffix === ".ply") {
    const header = parsePlyHeader(buffer);
    if (header && header.isGaussian) {
      return splatCompositor.createProxyGroup(parseGaussianPly(buffer, header));
    }
    const g = plyLoader.parse(buffer);
    if (header && !header.hasFaces) {
      // 无 face 元素的 PLY 按纯点云处理
      g.computeBoundingBox();
      const mat = new THREE.PointsMaterial({
        size: 1,
        sizeAttenuation: true,
        vertexColors: !!g.attributes.color,
        color: 0x808080,
      });
      const points = new THREE.Points(g, mat);
      points.userData.isPointCloudPart = true;
      const grp = new THREE.Group();
      grp.add(points);
      grp.userData.isPointCloudPart = true;
      return grp;
    }
    g.computeVertexNormals();
    const grp = new THREE.Group();
    grp.add(new THREE.Mesh(g));
    return grp;
  }
  if (suffix === ".xyz" || suffix === ".pcd" || suffix === ".las" || suffix === ".pts" || suffix === ".asc") {
    return pointCloudGroup(parsePointCloudBuffer(name, buffer));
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
  if (suffix === ".obj") return parseObjWithMtl(buffer, resolveCompanion, imageCompanions);
  if (suffix === ".3mf") return parse3mfFile(buffer);
  if (suffix === ".fbx") return parseFbxFile(buffer);
  if (suffix === ".urdf") return parseUrdfFile(buffer, resolveCompanion);
  if (suffix === ".step" || suffix === ".stp" || suffix === ".igs" || suffix === ".iges" || suffix === ".brep") {
    return parseCadOcctFile(name, buffer);
  }
  if (suffix === ".glb" || suffix === ".gltf") {
    let loader = gltfLoader;
    const blobUrls = [];
    if (suffix === ".gltf" && resolveCompanion) {
      // .gltf 的外部 .bin / 贴图：把同名伴随文件映射成 blob URL，交给 GLTFLoader 解析
      try {
        const json = JSON.parse(new TextDecoder().decode(buffer));
        const refs = [...(json.buffers || []), ...(json.images || [])]
          .map(item => item && item.uri)
          .filter(uri => typeof uri === "string" && uri && !uri.startsWith("data:"));
        const urlMap = new Map();
        for (const ref of refs) {
          const data = await resolveCompanion(ref);
          if (!data) continue;
          const url = URL.createObjectURL(new Blob([data]));
          blobUrls.push(url);
          urlMap.set(ref.toLowerCase(), url);
          urlMap.set(ref.split("/").pop().toLowerCase(), url);
        }
        if (urlMap.size) {
          const manager = new THREE.LoadingManager();
          manager.setURLModifier(url => {
            const lower = url.toLowerCase();
            return urlMap.get(lower) || urlMap.get(lower.split("/").pop()) || url;
          });
          loader = new GLTFLoader(manager);
        }
      } catch (error) {
        console.warn("gltf 外部资源映射失败，按内嵌资源解析", error);
      }
    }
    const gltf = await loader.parseAsync(buffer, "");
    if (blobUrls.length) setTimeout(() => blobUrls.forEach(url => URL.revokeObjectURL(url)), 10000);
    const group = new THREE.Group();
    // glTF 规范是 Y-up，旋转 +90°X 转到本查看器的 Z-up 世界
    const toZUp = new THREE.Matrix4().makeRotationX(Math.PI / 2);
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
        mesh.applyMatrix4(toZUp);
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

async function addSource(name, buffer, resolveCompanion = null, imageCompanions = [], generation = loadGeneration) {
  const group = await parseBuffer(name, buffer, resolveCompanion, imageCompanions);
  if (generation !== loadGeneration) {
    disposePartObject(group);
    return 0;
  }
  if (group.userData?.textureWarnings?.length) {
    toast(`贴图提示：${group.userData.textureWarnings[0]}`);
  }
  let added = 0;
  for (const [partName, object] of objectsFromGroup(group, name)) {
    if (registerPart(partName, object, name)) added += 1;
  }
  if (!added) throw new Error(`${name} 中没有可用网格、点云或高斯`);
  syncDefaultExplodeMax();
  splatCompositor.syncParts(parts, selected);
  refreshUrdfJointsUi();
  refreshPartsList();
  applyTransforms();
  applyDisplayMode();
  return added;
}

async function finalizeModelLoad(generation = loadGeneration) {
  frameView();
  selectPart(parts[parts.length - 1]?.id ?? null);
  if (parts.some(p => p.isSplat)) {
    suppressRenderLoop = true;
    try {
      if (renderer.getPixelRatio() !== BASE_PIXEL_RATIO) {
        renderer.setPixelRatio(BASE_PIXEL_RATIO);
      }
      splatCompositor.startAnimation();
      splatCompositor.prepareFrame(activeCam, false);
      if (typeof renderer.compileAsync === "function") {
        await renderer.compileAsync(scene, activeCam);
      }
      if (generation !== loadGeneration) return;
      splatCompositor.prepareFrame(activeCam, false);
      renderer.render(scene, activeCam);
      drawAxisGizmo();
    } finally {
      suppressRenderLoop = false;
    }
  }
  if (generation !== loadGeneration) return;
  document.body.dataset.viewerReady = "true";
  loadState.hidden = true;
}

async function loadFiles(files) {
  const fileList = [...files];
  if (!fileList.length) return;
  clearAllParts();
  const generation = loadGeneration;
  loadState.hidden = false;
  try {
    const companionMap = new Map();
    for (const f of fileList) {
      companionMap.set(f.name.toLowerCase(), f);
      if (f.webkitRelativePath) companionMap.set(f.webkitRelativePath.toLowerCase(), f);
    }
    const resolveCompanion = async ref => {
      const clean = decodeURIComponent(String(ref))
        .replace(/^package:\/\/[^/]+\//i, "")
        .replace(/\\/g, "/")
        .replace(/^(\.\/)+/, "")
        .toLowerCase();
      const base = clean.split("/").pop();
      const match = companionMap.get(clean)
        || [...companionMap].find(([key]) => key.endsWith(`/${clean}`))?.[1]
        || companionMap.get(base);
      return match ? await match.arrayBuffer() : null;
    };
    const imageCompanions = fileList
      .filter(f => [".png", ".jpg", ".jpeg", ".webp", ".bmp"].includes(suffixOf(f.name)))
      .map(f => f.name);
    for (const file of fileList) {
      if (suffixOf(file.name) && [".png", ".jpg", ".jpeg", ".webp", ".bmp"].includes(suffixOf(file.name))) {
        const key = file.name.toLowerCase();
        if (!imageFiles.has(key)) imageFiles.set(key, file);
      }
    }
    const primaries = fileList.filter(f => MODEL_EXTS.has(suffixOf(f.name)));
    const robotMeshes = new Set();
    for (const file of primaries.filter(f => suffixOf(f.name) === '.urdf')) {
      const doc = new DOMParser().parseFromString(await file.text(), 'application/xml');
      for (const mesh of doc.querySelectorAll('mesh[filename]')) {
        robotMeshes.add(mesh.getAttribute('filename').replace(/\\/g, '/').split('/').pop().toLowerCase());
      }
    }
    // Robot visual/collision resources belong to the URDF; do not also add them as independent models.
    const targets = primaries.length
      ? primaries.filter(f => suffixOf(f.name) === '.urdf' || !robotMeshes.has(f.name.toLowerCase()))
      : fileList.filter(f => !COMPANION_EXTS.has(suffixOf(f.name)));
    if (!targets.length) throw new Error('请选择模型文件或包含模型的文件夹');
    const missing = [];
    for (const file of targets) {
      if (generation !== loadGeneration) return;
      const suffix = suffixOf(file.name);
      if (suffix === ".obj") {
        const head = await file.slice(0, 8192).text();
        const mtlMatch = head.match(/^\s*mtllib\s+(.+)$/im);
        if (!mtlMatch) {
          missing.push(`${file.name} 未声明 mtllib`);
        } else {
          const mtlName = mtlMatch[1].trim().split(/\s+/)[0];
          if (!companionMap.has(mtlName.toLowerCase()) && !companionMap.has(mtlName.toLowerCase().split("/").pop())) {
            missing.push(`${file.name} 缺少 ${mtlName}（及其贴图）`);
          }
        }
      } else if (suffix === ".gltf") {
        try {
          const json = JSON.parse(await file.text());
          for (const ref of [...(json.buffers || []), ...(json.images || [])].map(item => item && item.uri).filter(Boolean)) {
            if (ref.startsWith("data:")) continue;
            const base = ref.toLowerCase().split("/").pop();
            if (!companionMap.has(ref.toLowerCase()) && !companionMap.has(base)) missing.push(`${file.name} 缺少外部资源 ${ref}`);
          }
        } catch {
          // 非法 JSON 交由解析阶段报错
        }
      }
    }
    // 并行读取所有主模型文件，避免多文件选择时逐个等待磁盘/解码。
    const targetBuffers = await Promise.all(targets.map(file => file.arrayBuffer()));
    for (let i = 0; i < targets.length; i++) {
      if (generation !== loadGeneration) return;
      const file = targets[i];
      loadState.textContent = `正在解析 ${file.name}…`;
      await addSource(file.name, targetBuffers[i], resolveCompanion, imageCompanions, generation);
    }
    if (generation !== loadGeneration) return;
    await finalizeModelLoad(generation);
    if (generation !== loadGeneration) return;
    if (missing.length) {
      toast(`贴图/材质可能缺失：${missing[0]}${missing.length > 1 ? ` 等 ${missing.length} 项` : ""}；可改用“打开文件夹”整包载入`);
    }
  } catch (error) {
    if (generation !== loadGeneration) return;
    console.error(error);
    const message = `加载失败：${error.message || error}（点击关闭）`;
    loadState.hidden = false;
    loadState.textContent = message;
    loadState.title = "点击关闭";
    setTimeout(() => {
      if (loadState.textContent === message) loadState.hidden = true;
    }, 6000);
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

async function loadPath(path, replace = true) {
  const trimmed = path.trim();
  if (!trimmed) return;
  const tauriInvoke = getTauriInvoke();
  if (tauriInvoke && trimmed && !/^https?:\/\//.test(trimmed)) {
    if (replace) clearAllParts();
    const generation = loadGeneration;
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
      await addSource(name, mainBuf, resolveCompanion, [], generation);
      if (generation !== loadGeneration) return;
      await finalizeModelLoad(generation);
    } catch (error) {
      if (generation !== loadGeneration) return;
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
  if (replace) clearAllParts();
  const generation = loadGeneration;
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
      const clean = ref.replace(/^package:\/\/[^/]+\//i, "").replace(/^\.\//, "");
      const relative = clean.replace(/^\/+/, "");
      // URDF 常以 /meshes/... 这种包根路径引用资源，先按相对 URDF 目录解析，
      // 再退回纯文件名和原始绝对路径。
      const candidates = [];
      if (relative) candidates.push(`${baseDir}${relative}`);
      candidates.push(`${baseDir}${clean.split("/").pop()}`);
      if (clean.startsWith("/")) candidates.push(clean);
      for (const candidate of [...new Set(candidates)]) {
        const cUrl = resolvePath(candidate);
        if (!cUrl) continue;
        const res = await fetch(cUrl);
        if (res.ok) return await res.arrayBuffer();
      }
      return null;
    };
    const name = path.split("/").pop() || path;
    await addSource(name, await response.arrayBuffer(), resolveCompanion, [], generation);
    if (generation !== loadGeneration) return;
    await finalizeModelLoad(generation);
  } catch (error) {
    if (generation !== loadGeneration) return;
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
const SAMPLE_MODELS = [
  { id: "urdf", path: "asset/urdf/ur5_urdf/ur5.urdf" },
  { id: "glb", path: "asset/glb/Duck.glb" },
  { id: "sog", path: "asset/sog/skull.sog" },
];
const sampleActions = document.getElementById("sample-actions");
// 桌面端按需提供默认演示样张会与本地工作流冲突，只在浏览器版本展示。
if (sampleActions && location.protocol !== "file:" && !getTauriInvoke()) {
  sampleActions.hidden = false;
  sampleActions.addEventListener("click", async event => {
    const button = event.target.closest("button[data-sample]");
    if (!button || button.disabled) return;
    const sample = SAMPLE_MODELS.find(item => item.id === button.dataset.sample);
    if (!sample) return;
    // 桌面版把样张打包进应用资源，必须走应用协议读取；相对路径会落到本地文件命令而找不到文件。
    const sampleUrl = new URL(sample.path, location.href).href;
    if (!/^https?:/i.test(sampleUrl)) return;
    const buttons = [...sampleActions.querySelectorAll("button")];
    buttons.forEach(item => { item.disabled = true; });
    try {
      await loadPath(sampleUrl);
    } finally {
      buttons.forEach(item => { item.disabled = false; });
    }
  });
}
document.getElementById("open-folder").addEventListener("click", () => {
  document.getElementById("folder-input").click();
});
document.getElementById("folder-input").addEventListener("change", event => {
  loadFiles([...event.target.files]);
  event.target.value = "";
});
// 拖放与加载提示：挂到 window，保证错误浮层/其它元素覆盖视口时仍能接收文件，
// 同时阻止浏览器把拖入的文件当导航目标直接“保存”。
window.addEventListener("dragover", event => {
  if (!event.dataTransfer || !Array.from(event.dataTransfer.types || []).includes("Files")) return;
  event.preventDefault();
  viewerArea?.classList.add("drag-active");
});
window.addEventListener("dragleave", event => {
  if (!event.relatedTarget) viewerArea?.classList.remove("drag-active");
});
window.addEventListener("drop", async event => {
  event.preventDefault();
  viewerArea?.classList.remove("drag-active");
  if (!event.dataTransfer?.files?.length && !event.dataTransfer?.items?.length) return;
  clearAllParts();
  const generation = loadGeneration;
  loadState.hidden = false;
  loadState.textContent = '正在读取拖入的文件和目录…';
  try {
    const files = await collectDroppedFiles(event.dataTransfer);
    if (generation !== loadGeneration) return;
    if (!files.length) throw new Error('目录中没有可读取的文件');
    await loadFiles(files);
  } catch (error) {
    if (generation !== loadGeneration) return;
    loadState.hidden = false;
    loadState.textContent = `加载失败：${error.message || error}（点击关闭）`;
  }
});

let explodeSnapBeforeDrag = null;
explodeSlider.addEventListener("pointerdown", () => { explodeSnapBeforeDrag = captureSnapshot(); });
explodeSlider.addEventListener("change", () => {
  if (explodeSnapBeforeDrag) { pushUndoSnapshot(explodeSnapBeforeDrag); explodeSnapBeforeDrag = null; }
});
explodeSlider.addEventListener("input", () => {
  exactExplodeMm = (Number(explodeSlider.value) / 100) * explodeMaxMm;
  syncExplodeReadout();
  applyTransforms();
});
explodeModeSelect.addEventListener("change", () => {
  pushUndoSnapshot(captureSnapshot());
  applyTransforms();
});
moveToggle.addEventListener("click", () => {
  moveMode = !moveMode;
  if (moveMode && measureMode) measureToggle.click();
  moveToggle.setAttribute("aria-pressed", String(moveMode));
  controls.enabled = !moveMode || !dragging;
  renderer.domElement.style.cursor = moveMode ? "move" : "";
});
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

// ---------------- 背景与环境光 ----------------

const LIGHT_BASE = { hemi: 2.2, key: 2.6, fill: 1.0 };

function applyBackground() {
  const mode = bgModeSelect.value;
  const custom = mode === "custom";
  bgColorInput.parentElement.hidden = !custom;
  scene.background = mode === "gradient" ? null : new THREE.Color(custom ? bgColorInput.value : mode);
  markDirty();
}

function applyEnvIntensity() {
  const k = Math.max(0, Number(envRange.value) || 0) / 100;
  hemi.intensity = LIGHT_BASE.hemi * k;
  key.intensity = LIGHT_BASE.key * k;
  fill.intensity = LIGHT_BASE.fill * k;
  scene.environmentIntensity = 0.35 * k;
  markDirty();
}

bgModeSelect.addEventListener("change", applyBackground);
bgColorInput.addEventListener("input", applyBackground);
envRange.addEventListener("input", applyEnvIntensity);
applyBackground();
applyEnvIntensity();

materialModeSelect.addEventListener("change", () => {
  for (const p of parts) applyMaterialModeToPart(p);
  selectPart(selected?.id ?? null);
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
  if (!parts.some(part => !part.isSplat)) return;
  measureMode = !measureMode;
  if (measureMode && moveMode) moveToggle.click();
  if (!measureMode) clearMeasurements();
  measureToggle.setAttribute("aria-pressed", String(measureMode));
  renderer.domElement.style.cursor = measureMode ? "crosshair" : "";
});
let toastTimer = 0;
function toast(text) {
  if (!toastEl) return;
  toastEl.textContent = text;
  toastEl.hidden = false;
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.classList.remove("show");
    toastEl.hidden = true;
  }, 2600);
}

function sceneBaseName() {
  const source = (parts[0] && parts[0].source) || "scene";
  return source.replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]/g, "_") || "scene";
}

async function saveBytes(bytes, extension, mime, description, baseName = sceneBaseName()) {
  const filename = `${baseName}.${extension}`;
  if (typeof window.showSaveFilePicker === "function") {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: [{ description, accept: { [mime]: [`.${extension}`] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(new Blob([bytes], { type: mime }));
      await writable.close();
      toast(`已保存 ${handle.name}`);
      return true;
    } catch (error) {
      if (error && error.name === "AbortError") return false;
    }
  }
  downloadBlob(bytes, filename, mime);
  toast(`已导出 ${filename}`);
  return true;
}

document.getElementById("export-glb").addEventListener("click", async () => {
  if (!parts.some(part => !part.isSplat)) { toast("当前没有可导出的网格模型（3DGS 请用 PLY）"); return; }
  try {
    await saveBytes(exportMeshPartsToGlb(parts), "glb", "model/gltf-binary", "GLB 场景");
  } catch (err) {
    toast(`导出失败：${err.message}`);
  }
});
document.getElementById("export-gltf").addEventListener("click", async () => {
  try {
    await saveBytes(exportGltfJson(parts), "gltf", "model/gltf+json", "glTF 单文件");
  } catch (err) {
    toast(`导出失败：${err.message}`);
  }
});
document.getElementById("export-obj").addEventListener("click", async () => {
  try {
    await saveBytes(exportObjZip(parts), "zip", "application/zip", "OBJ + MTL 压缩包");
  } catch (err) {
    toast(`导出失败：${err.message}`);
  }
});
document.getElementById("export-stl").addEventListener("click", async () => {
  try {
    await saveBytes(exportStlBinary(parts), "stl", "model/stl", "STL 模型");
  } catch (err) {
    toast(`导出失败：${err.message}`);
  }
});
document.getElementById("export-mesh-ply").addEventListener("click", async () => {
  try {
    await saveBytes(exportPlyMesh(parts), "ply", "application/octet-stream", "网格 PLY");
  } catch (err) {
    toast(`导出失败：${err.message}`);
  }
});
document.getElementById("export-xyz").addEventListener("click", async () => {
  try {
    await saveBytes(exportXyz(parts), "xyz", "text/plain", "XYZ 点云");
  } catch (err) {
    toast(`导出失败：${err.message}`);
  }
});
document.getElementById("export-pcd").addEventListener("click", async () => {
  try {
    await saveBytes(exportPcdAscii(parts), "pcd", "text/plain", "PCD 点云");
  } catch (err) {
    toast(`导出失败：${err.message}`);
  }
});
document.getElementById("export-pc-ply").addEventListener("click", async () => {
  try {
    await saveBytes(exportPlyPointCloud(parts), "ply", "application/octet-stream", "点云 PLY");
  } catch (err) {
    toast(`导出失败：${err.message}`);
  }
});
document.getElementById("export-ply").addEventListener("click", async () => {
  const splatPart = (selected && selected.isSplat ? selected : null) || parts.find(p => p.isSplat);
  if (!splatPart) { toast("当前场景没有 3DGS 模型，无法导出 PLY"); return; }
  try {
    const bytes = encodeGaussianPly(splatPart);
    const base = splatPart.name.replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]/g, "_");
    await saveBytes(bytes, "ply", "application/octet-stream", "3DGS PLY", `${base}_sh${splatPart.shDegree}`);
  } catch (err) {
    toast(`导出失败：${err.message}`);
  }
});

// ---------------- 功能栏下拉菜单 ----------------

const menus = [...document.querySelectorAll(".menu")];
for (const menu of menus) {
  menu.addEventListener("toggle", () => {
    if (!menu.open) return;
    for (const other of menus) if (other !== menu) other.open = false;
  });
}
document.addEventListener("pointerdown", event => {
  if (event.target.closest(".menu")) return;
  for (const menu of menus) menu.open = false;
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape") for (const menu of menus) menu.open = false;
});
for (const panel of document.querySelectorAll(".menu-panel")) {
  panel.addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button || button.hasAttribute("aria-pressed")) return;
    const menu = panel.closest(".menu");
    if (menu) menu.open = false;
  });
}

projToggle.addEventListener("click", () => toggleProjection());
displayModeSelect.addEventListener("change", () => {
  if (!parts.some(part => !part.isSplat && (!part.isPointCloud || part.pointMesh))) return;
  displayMode = displayModeSelect.value;
  applyDisplayMode();
});
splatAnimSelect?.addEventListener("change", () => {
  splatCompositor.setAnimMode(splatAnimSelect.value);
  if (selected?.isSplat) renderPartProps();
});
splatAnimReplay?.addEventListener("click", () => {
  if (!parts.some(p => p.isSplat)) return;
  if (splatCompositor.animMode === "none") {
    splatCompositor.setAnimMode("gather");
    if (splatAnimSelect) splatAnimSelect.value = "gather";
    if (selected?.isSplat) renderPartProps();
  } else {
    splatCompositor.startAnimation();
  }
});
selectAllParts?.addEventListener("change", () => {
  selectedIds.clear();
  if (selectAllParts.checked) for (const part of parts) selectedIds.add(part.id);
  selected = selectedIds.size ? parts.find(p => selectedIds.has(p.id)) || null : null;
  commitSelection();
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
orbitAxisSelect.addEventListener("change", () => {
  setOrbitUpAxis(orbitAxisSelect.value);
  toast(`转台轴：${orbitUpAxis === "y" ? "Y 轴（Y-up）" : "Z 轴（Z-up）"}`);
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
  else if (k === "w") { event.preventDefault(); cycleDisplayMode(); }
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
  else if (event.key === "6") { event.preventDefault(); setStandardView("bottom"); }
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
  if (suppressRenderLoop) return;
  // 交互时临时降低绘制分辨率，静止后恢复，减少高 DPI 屏幕的片元开销。
  const targetRatio = isInteracting ? INTERACTION_PIXEL_RATIO : BASE_PIXEL_RATIO;
  if (renderer.getPixelRatio() !== targetRatio) {
    renderer.setPixelRatio(targetRatio);
    markDirty();
  }
  const moved = controls.update();
  const animatingSplat = splatCompositor.isAnimating();
  if (!moved && !renderDirty && !animatingSplat) return;
  renderDirty = moved || animatingSplat;
  const t0 = performance.now();
  const camDist = Math.max(1e-3, activeCam.position.distanceTo(controls.target));
  const desiredNear = Math.max(1e-4, camDist * 0.002);
  const desiredFar = Math.max(camDist * 50, assemblyCache.span * 40, 200);
  if (Math.abs(activeCam.near - desiredNear) / activeCam.near > 0.1 || Math.abs(activeCam.far - desiredFar) / activeCam.far > 0.1) {
    activeCam.near = desiredNear;
    activeCam.far = desiredFar;
    activeCam.updateProjectionMatrix();
  }
  splatCompositor.prepareFrame(activeCam, isInteracting);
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
  setSplatAnimMode: mode => {
    if (splatAnimSelect) splatAnimSelect.value = mode;
    splatCompositor.setAnimMode(mode);
  },
  replaySplatAnimation: () => splatCompositor.startAnimation(),
  finishSplatAnimation: () => splatCompositor.finishAnimation(),
  splatAnimMorph: () => splatCompositor.animMorph,
  drawMs: () => lastDrawMs,
  splatStats: () => ({ ...splatCompositor.stats }),
  splatUniforms: () => splatCompositor.mat ? {
    opacity: splatCompositor.mat.uniforms.uOpacity.value,
    offset: splatCompositor.mat.uniforms.uOffset.value.toArray(),
    single: !!splatCompositor.singleEntry,
  } : null,
  selected: () => selected?.id ?? null,
  explode: () => Number(explodeSlider.value),
  explodeDistanceMm: () => exactExplodeMm,
  explodeTo: value => {
    exactExplodeMm = (Number(value) / 100) * explodeMaxMm;
    explodeSlider.value = String(value);
    syncExplodeReadout();
    applyTransforms();
  },
  setExplodeMode: mode => {
    explodeModeSelect.value = mode;
    applyTransforms();
  },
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
updateCapabilitiesUi();

const tauriInvoke = getTauriInvoke();
if (tauriInvoke) {
  tauriInvoke("get_launch_files").then(async files => {
    if (Array.isArray(files) && files.length) {
      for (let i = 0; i < files.length; i++) await loadPath(files[i], i === 0);
    }
  }).catch(() => {});
} else if (location.protocol !== "file:") {
  const qPath = new URLSearchParams(location.search).get("path");
  if (qPath) loadPath(qPath, true);
}
