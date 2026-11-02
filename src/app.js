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

const viewport = document.getElementById("viewport");
const partsList = document.getElementById("parts-list");
const statusLine = document.getElementById("status-line");
const loadState = document.getElementById("load-state");
const explodeSlider = document.getElementById("explode-slider");
const moveToggle = document.getElementById("move-toggle");

const scene = new THREE.Scene();
scene.background = new THREE.Color("#eef2f3");
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
const camera = new THREE.PerspectiveCamera(40, 1, 0.05, 20000);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.09;
controls.screenSpacePanning = true;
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

function registerPart(name, object3d) {
  const meshes = [];
  object3d.updateWorldMatrix(true, true);
  object3d.traverse(node => {
    if (!node.isMesh) return;
    node.geometry.computeBoundingBox();
    meshes.push(node);
  });
  if (!meshes.length) return null;
  const color = nextColor();
  for (const mesh of meshes) {
    mesh.material = new THREE.MeshStandardMaterial({
      color, metalness: 0.08, roughness: 0.62,
      side: THREE.DoubleSide,
    });
  }
  const box = new THREE.Box3().setFromObject(object3d);
  const center = box.getCenter(new THREE.Vector3());
  const part = {
    id: `part-${parts.length}`,
    name,
    object: object3d,
    color,
    basePosition: object3d.position.clone(),
    userOffset: new THREE.Vector3(),
    center0: center.clone(),
    triangles: meshes.reduce((sum, mesh) => sum + trianglesOf(mesh.geometry), 0),
    opacity: 1.0,
  };
  object3d.userData.partId = part.id;
  for (const mesh of meshes) mesh.userData.partId = part.id;
  parts.push(part);
  modelRoot.add(object3d);
  return part;
}

function assemblyCenter() {
  if (!parts.length) return new THREE.Vector3();
  const box = new THREE.Box3();
  for (const part of parts) box.expandByObject(part.object);
  return box.getCenter(new THREE.Vector3());
}

function applyTransforms() {
  const factor = Number(explodeSlider.value) / 100;
  const center = assemblyCenter();
  const size = new THREE.Box3();
  for (const part of parts) size.expandByObject(part.object);
  const scale = size.isEmpty() ? 50 : size.getSize(new THREE.Vector3()).length() * 0.35;
  for (const part of parts) {
    const direction = part.center0.clone().sub(center);
    if (direction.lengthSq() < 1e-9) direction.set(0, 1, 0);
    direction.normalize();
    part.object.position.copy(part.basePosition)
      .add(part.userOffset)
      .addScaledVector(direction, factor * scale);
  }
}

function refreshPartsList() {
  partsList.textContent = "";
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
    });
    const swatch = document.createElement("span");
    swatch.className = "swatch";
    swatch.style.background = part.color;
    swatch.setAttribute("aria-hidden", "true");
    const label = document.createElement("button");
    label.type = "button";
    label.className = "part-name";
    label.textContent = part.name;
    label.title = `选中 ${part.name}`;
    label.addEventListener("click", () => selectPart(part.id));
    row.append(check, swatch, label);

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
      part.opacity = Number(opacityInput.value) / 100;
      opacityValue.textContent = `${opacityInput.value}%`;
      part.object.traverse(node => {
        if (!node.isMesh) return;
        node.material.opacity = part.opacity;
        node.material.transparent = part.opacity < 1;
        node.material.depthWrite = part.opacity >= 1;
      });
    });
    opacityWrap.append(opacityLabel, opacityInput, opacityValue);
    row.append(opacityWrap);

    partsList.appendChild(row);
  }
  summarize();
}

function summarize() {
  const box = new THREE.Box3();
  for (const part of parts) if (part.object.visible) box.expandByObject(part.object);
  const size = box.isEmpty() ? new THREE.Vector3() : box.getSize(new THREE.Vector3());
  const triangles = parts.reduce((sum, part) => sum + part.triangles, 0);
  setStatus(`${parts.length} 个零件 · ${Math.round(triangles).toLocaleString()} 三角面 · 包围盒 ${size.x.toFixed(1)} × ${size.y.toFixed(1)} × ${size.z.toFixed(1)} mm`);
}

function selectPart(id) {
  selected = parts.find(part => part.id === id) || null;
  for (const part of parts) {
    part.object.traverse(node => {
      if (node.isMesh) {
        node.material.emissive.set(part === selected ? "#ff9500" : "#000000");
        node.material.emissiveIntensity = part === selected ? 0.65 : 0;
      }
    });
  }
  for (const row of partsList.querySelectorAll(".part-row")) {
    row.classList.toggle("selected", selected?.id === row.dataset.part);
  }
  document.getElementById("selected-name").textContent = selected ? selected.name : "未选中零件";
  for (const [idKey, axis] of [["offset-x", "x"], ["offset-y", "y"], ["offset-z", "z"]]) {
    document.getElementById(idKey).value = selected ? selected.userOffset[axis].toFixed(2) : "0.00";
  }
  moveToggle.disabled = !selected;
}

function clearAllParts() {
  for (const part of parts) {
    modelRoot.remove(part.object);
    part.object.traverse(node => {
      if (node.isMesh) {
        node.geometry.dispose();
        node.material.dispose();
      }
    });
  }
  parts.length = 0;
  colorIndex = 0;
  selected = null;
  explodeSlider.value = 0;
  document.getElementById("explode-output").textContent = "0%";
  moveToggle.disabled = true;
  moveToggle.setAttribute("aria-pressed", "false");
  moveMode = false;
  controls.enabled = true;
  refreshPartsList();
  selectPart(null);
  setStatus("未加载模型");
}

function meshesForPick() {
  const list = [];
  for (const part of parts) {
    if (!part.object.visible) continue;
    part.object.traverse(node => { if (node.isMesh) list.push(node); });
  }
  return list;
}

function pick(event) {
  const rect = renderer.domElement.getBoundingClientRect();
  pointerNdc.set(
    ((event.clientX - rect.left) / rect.width) * 2 - 1,
    -((event.clientY - rect.top) / rect.height) * 2 + 1,
  );
  raycaster.setFromCamera(pointerNdc, camera);
  const hit = raycaster.intersectObjects(meshesForPick(), false)[0];
  return hit || null;
}

renderer.domElement.addEventListener("pointerdown", event => {
  if (!moveMode) return;
  const hit = pick(event);
  if (!hit) return;
  selectPart(hit.object.userData.partId);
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
  selectPart(hit ? hit.object.userData.partId : null);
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
  const distance = Math.max(size.x, size.y, size.z, 1) * 1.9;
  controls.target.copy(center);
  camera.position.copy(center).add(new THREE.Vector3(1, 0.8, 1).normalize().multiplyScalar(distance));
  camera.near = distance / 500;
  camera.far = distance * 60;
  camera.updateProjectionMatrix();
  controls.update();
  grid.position.set(center.x, box.min.y - size.length() * 0.02, center.z);
  grid.scale.setScalar(Math.max(size.x, size.y, size.z, 1) / 50);
}

function suffixOf(name) {
  return name.slice(name.lastIndexOf(".")).toLowerCase();
}

async function parseBuffer(name, buffer) {
  const suffix = suffixOf(name);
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
  if (!added) throw new Error(`${name} 中没有可用网格`);
  refreshPartsList();
  applyTransforms();
  return added;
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
      ? `浏览器禁止 file:// 页面按路径读取磁盘文件。按路径加载请：1) 在本项目目录运行 python3 serve.py；2) 打开它打印的本机地址；3) 再次粘贴路径 ${path}。也可直接用“打开文件”或拖拽载入该文件。`
      : "路径为空或无效。";
    loadState.hidden = false;
    loadState.textContent = message;
    setStatus("file:// 不支持路径加载；见覆盖提示，或改用“打开文件”。");
    return;
  }
  loadState.hidden = false;
  loadState.textContent = `正在读取 ${path}…`;
  try {
    const response = await fetch(url);
    if (!response.ok) {
      if (response.status === 404 && url.startsWith("/__fs__/")) {
        throw new Error("当前部署未提供本地文件路由；请改用打开文件、拖拽或完整 URL");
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
  document.getElementById("explode-output").textContent = `${explodeSlider.value}%`;
  applyTransforms();
});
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
document.getElementById("reset-all").addEventListener("click", () => {
  for (const part of parts) part.userOffset.set(0, 0, 0);
  explodeSlider.value = 0;
  applyTransforms();
  selectPart(selected?.id ?? null);
});
document.getElementById("clear-model").addEventListener("click", clearAllParts);
document.getElementById("fit-view").addEventListener("click", frameView);

function resize() {
  const width = viewport.clientWidth;
  const height = viewport.clientHeight;
  if (!width || !height) return;
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer.setSize(width, height, false);
}
new ResizeObserver(resize).observe(viewport);
resize();
renderer.setAnimationLoop(() => {
  controls.update();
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
  selected: () => selected?.id ?? null,
  explode: () => Number(explodeSlider.value),
  explodeTo: value => {
    explodeSlider.value = value;
    document.getElementById("explode-output").textContent = `${value}%`;
    applyTransforms();
  },
  clearAll: clearAllParts,
  setPartOpacity: (name, value) => {
    const part = parts.find(item => item.name === name || item.id === name);
    if (!part) return false;
    part.opacity = value;
    part.object.traverse(node => {
      if (!node.isMesh) return;
      node.material.opacity = value;
      node.material.transparent = value < 1;
      node.material.depthWrite = value >= 1;
    });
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
