import * as THREE from "three";
import { STLLoader } from "../vendor/loaders/STLLoader.js";
import { OBJLoader } from "../vendor/loaders/OBJLoader.js";
import { GLTFLoader } from "../vendor/loaders/GLTFLoader.js";
import { gunzip, inflateZlib, unzipEntries } from "./zip_io.js";

const stlLoader = new STLLoader();
const objLoader = new OBJLoader();
const gltfLoader = new GLTFLoader();

// ---------------- OBJ + MTL Companion Support ----------------

function parseMtlText(text) {
  const mats = new Map();
  let cur = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    const cmd = parts[0].toLowerCase();
    if (cmd === "newmtl") {
      cur = { name: parts.slice(1).join(" "), kd: [0.8, 0.8, 0.8], opacity: 1, mapKd: null };
      mats.set(cur.name, cur);
    } else if (!cur) {
      continue;
    } else if (cmd === "kd" && parts.length >= 4) {
      cur.kd = [parseFloat(parts[1]) || 0, parseFloat(parts[2]) || 0, parseFloat(parts[3]) || 0];
    } else if (cmd === "d" && parts.length >= 2) {
      cur.opacity = Math.max(0, Math.min(1, parseFloat(parts[1]) || 1));
    } else if (cmd === "tr" && parts.length >= 2) {
      cur.opacity = Math.max(0, Math.min(1, 1 - (parseFloat(parts[1]) || 0)));
    } else if (cmd === "map_kd" && parts.length >= 2) {
      cur.mapKd = parts[parts.length - 1];
    }
  }
  return mats;
}

export async function parseObjWithMtl(buffer, resolveCompanion, imageCompanions = []) {
  const text = new TextDecoder().decode(buffer);
  const group = objLoader.parse(text);
  const mtlMatch = text.match(/^\s*mtllib\s+(.+)$/im);
  if (!mtlMatch || !resolveCompanion) return group;

  const mtlName = mtlMatch[1].trim().split(/\s+/)[0];
  const mtlBuf = await resolveCompanion(mtlName);
  if (!mtlBuf) return group;
  const mtlMap = parseMtlText(new TextDecoder().decode(mtlBuf));

  const texCache = new Map();
  const textureWarnings = [];
  async function loadTex(fileRef) {
    if (!fileRef) return null;
    if (texCache.has(fileRef)) return texCache.get(fileRef);
    let imgBuf = await resolveCompanion(fileRef);
    let pickedName = null;
    if (!imgBuf && imageCompanions.length) {
      // MTL 里写的贴图名和实际文件不一致时的回退：同名词干前缀 → 唯一贴图
      const stem = fileRef.split(/[\\/]/).pop().replace(/\.[^.]+$/, "").toLowerCase();
      const pool = imageCompanions.map(name => ({ name, base: name.split(/[\\/]/).pop().toLowerCase() }));
      const matches = pool.filter(item => {
        const baseStem = item.base.replace(/\.[^.]+$/, "");
        return baseStem === stem || baseStem.startsWith(`${stem}_`) || baseStem.startsWith(`${stem}-`);
      });
      const picked = matches[0] || (pool.length === 1 ? pool[0] : null);
      if (picked) {
        imgBuf = await resolveCompanion(picked.name);
        if (imgBuf) {
          pickedName = picked.name;
          textureWarnings.push(`材质引用的 ${fileRef} 不存在，已改用 ${picked.name}`);
        }
      }
    }
    if (!imgBuf) {
      textureWarnings.push(`材质引用的贴图 ${fileRef} 未找到`);
      return null;
    }
    const blob = new Blob([imgBuf]);
    const bmp = await createImageBitmap(blob);
    // OBJ 的 v=0 在图片底部，而 ImageBitmap 直接上传不会翻转，这里先在 canvas 里翻转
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
    tex.needsUpdate = true;
    tex.userData.fileName = pickedName || fileRef;
    texCache.set(fileRef, tex);
    return tex;
  }

  const meshes = [];
  group.traverse(n => { if (n.isMesh) meshes.push(n); });
  for (const mesh of meshes) {
    const srcMats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const nextMats = [];
    for (const sm of srcMats) {
      const spec = sm?.name ? mtlMap.get(sm.name) : null;
      if (spec) {
        const map = await loadTex(spec.mapKd);
        const mat = new THREE.MeshStandardMaterial({
          color: map ? 0xffffff : new THREE.Color(spec.kd[0], spec.kd[1], spec.kd[2]),
          map: map || null,
          opacity: spec.opacity,
          transparent: spec.opacity < 1,
          metalness: 0.08,
          roughness: 0.6,
          side: THREE.DoubleSide,
        });
        mat.userData.hasOriginalMaterial = true;
        mat.userData.textureName = map ? map.userData.fileName : null;
        nextMats.push(mat);
      } else {
        nextMats.push(sm);
      }
    }
    mesh.material = Array.isArray(mesh.material) ? nextMats : nextMats[0];
    mesh.userData.hasOriginalMaterial = true;
  }
  if (textureWarnings.length) group.userData.textureWarnings = [...new Set(textureWarnings)];
  return group;
}

// ---------------- 3MF Loader (ZIP + 3D/3dmodel.model XML) ----------------

function parse3mfMatrix(str) {
  if (!str) return new THREE.Matrix4();
  const n = str.trim().split(/\s+/).map(Number);
  if (n.length !== 12 || n.some(v => !Number.isFinite(v))) return new THREE.Matrix4();
  // 3MF stores affine 4x3 in row-major-of-columns: m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32
  return new THREE.Matrix4().set(
    n[0], n[3], n[6], n[9],
    n[1], n[4], n[7], n[10],
    n[2], n[5], n[8], n[11],
    0, 0, 0, 1,
  );
}

function parseHexColor(str) {
  if (!str || !str.startsWith("#")) return null;
  const hex = str.slice(1, 7);
  if (hex.length !== 6) return null;
  return new THREE.Color(`#${hex}`);
}

export async function parse3mfFile(buffer) {
  const entries = await unzipEntries(buffer);
  let modelBytes = entries.get("3D/3dmodel.model");
  if (!modelBytes) {
    for (const [k, v] of entries) {
      if (k.toLowerCase().endsWith(".model")) { modelBytes = v; break; }
    }
  }
  if (!modelBytes) throw new Error(".3mf 文件中未找到 3D 模型 XML");
  const xml = new TextDecoder("utf-8").decode(modelBytes);
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.querySelector("parsererror")) throw new Error(".3mf XML 解析失败");

  const baseMats = new Map();
  doc.querySelectorAll("basematerials").forEach(bm => {
    const id = bm.getAttribute("id");
    const list = [];
    bm.querySelectorAll("base").forEach(b => {
      list.push(parseHexColor(b.getAttribute("displaycolor")) || new THREE.Color(0x94a3b8));
    });
    baseMats.set(id, list);
  });

  const objects = new Map();
  doc.querySelectorAll("resources > object").forEach(obj => {
    const id = obj.getAttribute("id");
    const name = obj.getAttribute("name") || `object-${id}`;
    const pid = obj.getAttribute("pid");
    const pindex = parseInt(obj.getAttribute("pindex") || "0", 10);
    const defaultCol = (pid && baseMats.get(pid)?.[pindex]) || null;

    const meshEl = obj.querySelector(":scope > mesh");
    if (meshEl) {
      const verts = [];
      meshEl.querySelectorAll(":scope > vertices > vertex").forEach(v => {
        verts.push(
          parseFloat(v.getAttribute("x") || "0"),
          parseFloat(v.getAttribute("y") || "0"),
          parseFloat(v.getAttribute("z") || "0"),
        );
      });
      const posArr = [];
      const colArr = [];
      let hasPerTriColor = false;
      meshEl.querySelectorAll(":scope > triangles > triangle").forEach(tri => {
        const i1 = parseInt(tri.getAttribute("v1"), 10) * 3;
        const i2 = parseInt(tri.getAttribute("v2"), 10) * 3;
        const i3 = parseInt(tri.getAttribute("v3"), 10) * 3;
        posArr.push(
          verts[i1], verts[i1 + 1], verts[i1 + 2],
          verts[i2], verts[i2 + 1], verts[i2 + 2],
          verts[i3], verts[i3 + 1], verts[i3 + 2],
        );
        const tPid = tri.getAttribute("pid") || pid;
        const tP1 = parseInt(tri.getAttribute("p1") ?? String(pindex), 10);
        const col = (tPid && baseMats.get(tPid)?.[tP1]) || defaultCol;
        if (col) {
          hasPerTriColor = true;
          for (let k = 0; k < 3; k++) colArr.push(col.r, col.g, col.b);
        } else {
          for (let k = 0; k < 3; k++) colArr.push(0.75, 0.78, 0.82);
        }
      });
      const geom = new THREE.BufferGeometry();
      geom.setAttribute("position", new THREE.Float32BufferAttribute(posArr, 3));
      if (hasPerTriColor) geom.setAttribute("color", new THREE.Float32BufferAttribute(colArr, 3));
      geom.computeVertexNormals();
      objects.set(id, { type: "mesh", name, geom, color: defaultCol, hasVertexColors: hasPerTriColor });
    } else {
      const comps = [];
      obj.querySelectorAll(":scope > components > component").forEach(c => {
        comps.push({
          objectId: c.getAttribute("objectid"),
          matrix: parse3mfMatrix(c.getAttribute("transform")),
        });
      });
      objects.set(id, { type: "components", name, comps });
    }
  });

  function instantiate(id, matrix, outGroup, labelPrefix) {
    const item = objects.get(id);
    if (!item) return;
    if (item.type === "mesh") {
      const mat = new THREE.MeshStandardMaterial({
        color: item.hasVertexColors ? 0xffffff : (item.color || 0x8ea4b0),
        vertexColors: item.hasVertexColors,
        metalness: 0.1,
        roughness: 0.55,
        side: THREE.DoubleSide,
      });
      mat.userData.hasOriginalMaterial = !!(item.color || item.hasVertexColors);
      const mesh = new THREE.Mesh(item.geom.clone(), mat);
      mesh.name = labelPrefix || item.name;
      mesh.applyMatrix4(matrix);
      mesh.userData.hasOriginalMaterial = mat.userData.hasOriginalMaterial;
      outGroup.add(mesh);
    } else {
      for (const comp of item.comps) {
        const nextMat = new THREE.Matrix4().multiplyMatrices(matrix, comp.matrix);
        instantiate(comp.objectId, nextMat, outGroup, item.name);
      }
    }
  }

  const root = new THREE.Group();
  const buildItems = doc.querySelectorAll("build > item");
  if (buildItems.length > 0) {
    buildItems.forEach((bi, idx) => {
      instantiate(bi.getAttribute("objectid"), parse3mfMatrix(bi.getAttribute("transform")), root, `item-${idx + 1}`);
    });
  } else {
    for (const [id, item] of objects) {
      if (item.type === "mesh") instantiate(id, new THREE.Matrix4(), root, item.name);
    }
  }
  return root;
}

// ---------------- FBX Loader (Binary FBX 7.x + ASCII FBX) ----------------

async function readFbxProperty(dv, bytes, posObj, decoder) {
  const code = String.fromCharCode(bytes[posObj.pos++]);
  switch (code) {
    case "Y": { const v = dv.getInt16(posObj.pos, true); posObj.pos += 2; return v; }
    case "C": { const v = bytes[posObj.pos++] !== 0; return v; }
    case "I": { const v = dv.getInt32(posObj.pos, true); posObj.pos += 4; return v; }
    case "F": { const v = dv.getFloat32(posObj.pos, true); posObj.pos += 4; return v; }
    case "D": { const v = dv.getFloat64(posObj.pos, true); posObj.pos += 8; return v; }
    case "L": { const v = Number(dv.getBigInt64(posObj.pos, true)); posObj.pos += 8; return v; }
    case "S":
    case "R": {
      const len = dv.getUint32(posObj.pos, true); posObj.pos += 4;
      const slice = bytes.subarray(posObj.pos, posObj.pos + len);
      posObj.pos += len;
      return code === "S" ? decoder.decode(slice) : slice;
    }
    case "f": case "d": case "i": case "l": case "b": case "c": {
      const arrayLen = dv.getUint32(posObj.pos, true);
      const encoding = dv.getUint32(posObj.pos + 4, true);
      const compLen = dv.getUint32(posObj.pos + 8, true);
      posObj.pos += 12;
      let raw = bytes.subarray(posObj.pos, posObj.pos + compLen);
      posObj.pos += compLen;
      if (encoding === 1) raw = await inflateZlib(raw);
      const adv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
      if (code === "d") {
        const out = new Float64Array(arrayLen);
        for (let i = 0; i < arrayLen; i++) out[i] = adv.getFloat64(i * 8, true);
        return out;
      }
      if (code === "f") {
        const out = new Float32Array(arrayLen);
        for (let i = 0; i < arrayLen; i++) out[i] = adv.getFloat32(i * 4, true);
        return out;
      }
      if (code === "i") {
        const out = new Int32Array(arrayLen);
        for (let i = 0; i < arrayLen; i++) out[i] = adv.getInt32(i * 4, true);
        return out;
      }
      if (code === "l") {
        const out = new Float64Array(arrayLen);
        for (let i = 0; i < arrayLen; i++) out[i] = Number(adv.getBigInt64(i * 8, true));
        return out;
      }
      return raw;
    }
    default:
      throw new Error(`未知 FBX 属性类型: ${code}`);
  }
}

async function parseFbxBinaryNode(dv, bytes, posObj, is64, decoder) {
  const endOffset = is64 ? Number(dv.getBigUint64(posObj.pos, true)) : dv.getUint32(posObj.pos, true);
  const numProps = is64 ? Number(dv.getBigUint64(posObj.pos + 8, true)) : dv.getUint32(posObj.pos + 4, true);
  const propListLen = is64 ? Number(dv.getBigUint64(posObj.pos + 16, true)) : dv.getUint32(posObj.pos + 8, true);
  const nameLen = bytes[posObj.pos + (is64 ? 24 : 12)];
  posObj.pos += is64 ? 25 : 13;
  if (endOffset === 0) return null;
  const name = decoder.decode(bytes.subarray(posObj.pos, posObj.pos + nameLen));
  posObj.pos += nameLen;
  const props = [];
  const propsEnd = posObj.pos + propListLen;
  for (let i = 0; i < numProps; i++) {
    props.push(await readFbxProperty(dv, bytes, posObj, decoder));
  }
  posObj.pos = propsEnd;
  const children = [];
  const sentinelSize = is64 ? 25 : 13;
  while (posObj.pos + sentinelSize <= endOffset) {
    const child = await parseFbxBinaryNode(dv, bytes, posObj, is64, decoder);
    if (!child) break;
    children.push(child);
  }
  posObj.pos = endOffset;
  return { name, props, children };
}

function triangulateFbxPolygons(vertices, indices, normals) {
  const outPos = [];
  const outNorm = normals ? [] : null;
  let polyStart = 0;
  for (let i = 0; i < indices.length; i++) {
    const rawIdx = indices[i];
    const isEnd = rawIdx < 0;
    const vi = isEnd ? (~rawIdx) : rawIdx;
    if (isEnd) {
      const polyLen = i - polyStart + 1;
      if (polyLen >= 3) {
        const i0 = indices[polyStart] < 0 ? ~indices[polyStart] : indices[polyStart];
        for (let k = 1; k < polyLen - 1; k++) {
          const i1 = indices[polyStart + k] < 0 ? ~indices[polyStart + k] : indices[polyStart + k];
          const idx2 = polyStart + k + 1;
          const i2 = indices[idx2] < 0 ? ~indices[idx2] : indices[idx2];
          outPos.push(
            vertices[i0 * 3], vertices[i0 * 3 + 1], vertices[i0 * 3 + 2],
            vertices[i1 * 3], vertices[i1 * 3 + 1], vertices[i1 * 3 + 2],
            vertices[i2 * 3], vertices[i2 * 3 + 1], vertices[i2 * 3 + 2],
          );
          if (outNorm && normals.length === vertices.length) {
            outNorm.push(
              normals[i0 * 3], normals[i0 * 3 + 1], normals[i0 * 3 + 2],
              normals[i1 * 3], normals[i1 * 3 + 1], normals[i1 * 3 + 2],
              normals[i2 * 3], normals[i2 * 3 + 1], normals[i2 * 3 + 2],
            );
          }
        }
      }
      polyStart = i + 1;
    }
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.Float32BufferAttribute(outPos, 3));
  if (outNorm && outNorm.length === outPos.length) {
    geom.setAttribute("normal", new THREE.Float32BufferAttribute(outNorm, 3));
  } else {
    geom.computeVertexNormals();
  }
  return geom;
}

export async function parseFbxFile(buffer) {
  const bytes = new Uint8Array(buffer);
  const magic = "Kaydara FBX Binary  ";
  const isBinary = bytes.length >= 27 && new TextDecoder("ascii").decode(bytes.subarray(0, 20)) === magic;
  const group = new THREE.Group();

  if (isBinary) {
    const dv = new DataView(buffer);
    const version = dv.getUint32(23, true);
    const is64 = version >= 7500;
    const posObj = { pos: 27 };
    const decoder = new TextDecoder("utf-8");
    const rootNodes = [];
    while (posObj.pos + (is64 ? 25 : 13) <= bytes.length) {
      const node = await parseFbxBinaryNode(dv, bytes, posObj, is64, decoder);
      if (!node) break;
      rootNodes.push(node);
    }
    const objectsNode = rootNodes.find(n => n.name === "Objects");
    const connsNode = rootNodes.find(n => n.name === "Connections");
    const models = new Map();
    const geoms = new Map();
    const materials = new Map();

    if (objectsNode) {
      for (const ch of objectsNode.children) {
        const id = ch.props[0];
        const rawName = String(ch.props[1] || "").split("\x00")[0];
        if (ch.name === "Geometry") {
          const vertsNode = ch.children.find(c => c.name === "Vertices");
          const idxNode = ch.children.find(c => c.name === "PolygonVertexIndex");
          if (vertsNode && idxNode) {
            const normNode = ch.children.find(c => c.name === "LayerElementNormal")?.children.find(c => c.name === "Normals");
            geoms.set(id, {
              name: rawName,
              geom: triangulateFbxPolygons(vertsNode.props[0], idxNode.props[0], normNode?.props[0] || null),
            });
          }
        } else if (ch.name === "Model") {
          const p70 = ch.children.find(c => c.name === "Properties70");
          const tr = [0, 0, 0], rot = [0, 0, 0], sc = [1, 1, 1];
          if (p70) {
            for (const p of p70.children) {
              const pname = p.props[0];
              if (pname === "Lcl Translation") { tr[0] = p.props[4]; tr[1] = p.props[5]; tr[2] = p.props[6]; }
              else if (pname === "Lcl Rotation") { rot[0] = p.props[4]; rot[1] = p.props[5]; rot[2] = p.props[6]; }
              else if (pname === "Lcl Scaling") { sc[0] = p.props[4]; sc[1] = p.props[5]; sc[2] = p.props[6]; }
            }
          }
          models.set(id, { name: rawName, tr, rot, sc });
        } else if (ch.name === "Material") {
          const p70 = ch.children.find(c => c.name === "Properties70");
          let col = new THREE.Color(0x8ea4b0);
          let hasCol = false;
          if (p70) {
            for (const p of p70.children) {
              if (p.props[0] === "DiffuseColor" || p.props[0] === "Diffuse") {
                col = new THREE.Color(p.props[4], p.props[5], p.props[6]);
                hasCol = true;
              }
            }
          }
          materials.set(id, { col, hasCol });
        }
      }
    }

    const modelToGeom = new Map();
    const modelToMat = new Map();
    if (connsNode) {
      for (const c of connsNode.children) {
        const src = c.props[1], dst = c.props[2];
        if (geoms.has(src) && models.has(dst)) modelToGeom.set(dst, src);
        if (materials.has(src) && models.has(dst)) modelToMat.set(dst, src);
      }
    }

    for (const [mId, gId] of modelToGeom) {
      const mInfo = models.get(mId);
      const gInfo = geoms.get(gId);
      const matInfo = modelToMat.has(mId) ? materials.get(modelToMat.get(mId)) : null;
      const mat = new THREE.MeshStandardMaterial({
        color: matInfo?.hasCol ? matInfo.col : 0x8ea4b0,
        metalness: 0.1, roughness: 0.55, side: THREE.DoubleSide,
      });
      mat.userData.hasOriginalMaterial = !!(matInfo?.hasCol);
      const mesh = new THREE.Mesh(gInfo.geom, mat);
      mesh.name = mInfo.name || gInfo.name || "fbx-mesh";
      mesh.position.set(mInfo.tr[0], mInfo.tr[1], mInfo.tr[2]);
      mesh.rotation.set(
        THREE.MathUtils.degToRad(mInfo.rot[0]),
        THREE.MathUtils.degToRad(mInfo.rot[1]),
        THREE.MathUtils.degToRad(mInfo.rot[2]),
      );
      mesh.scale.set(mInfo.sc[0], mInfo.sc[1], mInfo.sc[2]);
      mesh.userData.hasOriginalMaterial = mat.userData.hasOriginalMaterial;
      group.add(mesh);
    }
    if (group.children.length === 0) {
      for (const [, gInfo] of geoms) {
        const mesh = new THREE.Mesh(gInfo.geom, new THREE.MeshStandardMaterial({ color: 0x8ea4b0, side: THREE.DoubleSide }));
        mesh.name = gInfo.name || "fbx-mesh";
        group.add(mesh);
      }
    }
    return group;
  }

  // ASCII FBX minimal geometry parser
  const text = new TextDecoder("utf-8").decode(bytes);
  const geomBlocks = text.matchAll(/Geometry:\s*\d+\s*,\s*"Geometry::([^"]*)"[\s\S]*?Vertices:\s*\*\d+\s*\{\s*[a]:\s*([^}]+)\}[\s\S]*?PolygonVertexIndex:\s*\*\d+\s*\{\s*[a]:\s*([^}]+)\}/g);
  for (const m of geomBlocks) {
    const verts = m[2].split(",").map(s => parseFloat(s.trim()));
    const indices = m[3].split(",").map(s => parseInt(s.trim(), 10));
    const mesh = new THREE.Mesh(triangulateFbxPolygons(verts, indices, null));
    mesh.name = m[1] || "fbx-ascii";
    group.add(mesh);
  }
  if (!group.children.length) throw new Error("未能从 FBX 中解析出三角网格");
  return group;
}

// ---------------- URDF Kinematics & Assembly Loader ----------------

function rpyToQuaternion(roll, pitch, yaw) {
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), roll);
  q.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), pitch));
  q.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), yaw));
  return q;
}

function parseUrdfVec(str, fallback) {
  if (!str) return fallback.slice();
  const vals = str.trim().split(/\s+/).map(Number);
  return vals.length === 3 && vals.every(Number.isFinite) ? vals : fallback.slice();
}

export async function parseUrdfFile(buffer, resolveCompanion) {
  const text = new TextDecoder("utf-8").decode(buffer);
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.querySelector("parsererror")) throw new Error("URDF XML 解析失败");

  const links = {};
  doc.querySelectorAll("robot > link").forEach(el => {
    links[el.getAttribute("name")] = el;
  });
  const joints = [];
  doc.querySelectorAll("robot > joint").forEach(el => {
    const origin = el.querySelector(":scope > origin");
    const axisEl = el.querySelector(":scope > axis");
    const limitEl = el.querySelector(":scope > limit");
    const lo = limitEl?.getAttribute("lower");
    const hi = limitEl?.getAttribute("upper");
    joints.push({
      name: el.getAttribute("name"),
      type: el.getAttribute("type"),
      parent: el.querySelector(":scope > parent")?.getAttribute("link"),
      child: el.querySelector(":scope > child")?.getAttribute("link"),
      xyz: parseUrdfVec(origin?.getAttribute("xyz"), [0, 0, 0]),
      rpy: parseUrdfVec(origin?.getAttribute("rpy"), [0, 0, 0]),
      axis: parseUrdfVec(axisEl?.getAttribute("xyz"), [1, 0, 0]),
      lo: lo !== null && lo !== undefined && lo !== "" ? Number(lo) : -Math.PI,
      hi: hi !== null && hi !== undefined && hi !== "" ? Number(hi) : Math.PI,
    });
  });
  const childLinks = new Set(joints.map(j => j.child));
  const rootName = Object.keys(links).find(n => !childLinks.has(n));
  if (!rootName) throw new Error("URDF 找不到根 link");

  const root = new THREE.Group();
  // URDF uses +Z up; rotate -90 deg around X so robot stands upright in Three.js (+Y up)
  root.rotation.x = -Math.PI / 2;
  // URDF geometry and joint origins are metres; this viewer's measurement/offset units are mm.
  root.scale.setScalar(1000);
  const namedMaterials = new Map();
  doc.querySelectorAll('robot > material[name]').forEach(el => namedMaterials.set(el.getAttribute('name'), el));
  const jointControls = [];

  // 并行预取所有视觉网格，避免按关节链逐个等待资源读取。
  const meshBufferCache = new Map();
  if (resolveCompanion) {
    const meshRefs = new Set();
    doc.querySelectorAll('link visual mesh[filename]').forEach(el => {
      const filename = el.getAttribute('filename');
      if (filename) meshRefs.add(filename);
    });
    await Promise.all([...meshRefs].map(async filename => {
      try {
        const buffer = await resolveCompanion(filename);
        if (buffer) meshBufferCache.set(filename, buffer);
      } catch {
        // 缺失资源在加载阶段给出明确提示
      }
    }));
  }

  async function loadVisualMesh(visualEl, linkName) {
    const geomEl = visualEl.querySelector("geometry");
    if (!geomEl) return null;
    let meshObj = null;
    const meshRef = geomEl.querySelector("mesh");
    const boxEl = geomEl.querySelector("box");
    const cylEl = geomEl.querySelector("cylinder");
    const sphEl = geomEl.querySelector("sphere");

    if (meshRef) {
      const filename = meshRef.getAttribute("filename") || "";
      const meshBuf = meshBufferCache.get(filename)
        || (resolveCompanion ? await resolveCompanion(filename) : null);
      if (meshBuf) {
        const lower = filename.toLowerCase();
        if (lower.endsWith(".stl")) {
          const g = stlLoader.parse(meshBuf);
          g.computeVertexNormals();
          meshObj = new THREE.Mesh(g);
        } else if (lower.endsWith(".obj")) {
          meshObj = objLoader.parse(new TextDecoder().decode(meshBuf));
        } else if (lower.endsWith(".glb") || lower.endsWith(".gltf")) {
          const gltf = await gltfLoader.parseAsync(meshBuf, "");
          meshObj = gltf.scene;
        }
      }
      if (!meshObj) {
        throw new Error(`URDF 缺少或不支持网格资源 ${filename}；请用“打开文件夹”选择完整机器人资源目录`);
      }
      const sc = parseUrdfVec(meshRef.getAttribute("scale"), [1, 1, 1]);
      meshObj.scale.multiply(new THREE.Vector3(sc[0], sc[1], sc[2]));
    } else if (boxEl) {
      const sz = parseUrdfVec(boxEl.getAttribute("size"), [0.05, 0.05, 0.05]);
      meshObj = new THREE.Mesh(new THREE.BoxGeometry(sz[0], sz[1], sz[2]));
    } else if (cylEl) {
      const r = parseFloat(cylEl.getAttribute("radius") || "0.02");
      const l = parseFloat(cylEl.getAttribute("length") || "0.05");
      const g = new THREE.CylinderGeometry(r, r, l, 20);
      g.rotateX(Math.PI / 2);
      meshObj = new THREE.Mesh(g);
    } else if (sphEl) {
      const r = parseFloat(sphEl.getAttribute("radius") || "0.02");
      meshObj = new THREE.Mesh(new THREE.SphereGeometry(r, 16, 12));
    }
    if (!meshObj) return null;

    const materialEl = visualEl.querySelector(':scope > material');
    const rgbaEl = materialEl?.querySelector('color')
      || namedMaterials.get(materialEl?.getAttribute('name'))?.querySelector('color');
    const rgba = rgbaEl ? rgbaEl.getAttribute("rgba")?.trim().split(/\s+/).map(Number) : null;
    if (rgba && rgba.length >= 3 && rgba.every(Number.isFinite)) {
      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(rgba[0], rgba[1], rgba[2]),
        opacity: rgba[3] ?? 1,
        transparent: (rgba[3] ?? 1) < 1,
        metalness: 0.25, roughness: 0.5, side: THREE.DoubleSide,
      });
      mat.userData.hasOriginalMaterial = true;
      meshObj.traverse(n => { if (n.isMesh) { n.material = mat.clone(); n.userData.hasOriginalMaterial = true; } });
    }
    const vo = visualEl.querySelector(":scope > origin");
    const vpos = parseUrdfVec(vo?.getAttribute("xyz"), [0, 0, 0]);
    const vrpy = parseUrdfVec(vo?.getAttribute("rpy"), [0, 0, 0]);
    meshObj.position.set(vpos[0], vpos[1], vpos[2]);
    meshObj.quaternion.copy(rpyToQuaternion(vrpy[0], vrpy[1], vrpy[2]));
    meshObj.name = linkName;
    return meshObj;
  }

  async function buildLink(linkName, parentGroup) {
    const linkGroup = new THREE.Group();
    linkGroup.name = linkName;
    parentGroup.add(linkGroup);
    const linkEl = links[linkName];
    if (linkEl) {
      const visuals = linkEl.querySelectorAll(":scope > visual");
      for (const v of visuals) {
        const m = await loadVisualMesh(v, linkName);
        if (m) linkGroup.add(m);
      }
    }
    for (const j of joints.filter(item => item.parent === linkName)) {
      const originGroup = new THREE.Group();
      originGroup.position.set(j.xyz[0], j.xyz[1], j.xyz[2]);
      originGroup.quaternion.copy(rpyToQuaternion(j.rpy[0], j.rpy[1], j.rpy[2]));
      linkGroup.add(originGroup);

      const axisGroup = new THREE.Group();
      originGroup.add(axisGroup);
      if (j.type === "revolute" || j.type === "continuous" || j.type === "prismatic") {
        const axis = new THREE.Vector3().fromArray(j.axis).normalize();
        jointControls.push({
          name: j.name,
          type: j.type,
          node: axisGroup,
          axis,
          lo: Number.isFinite(j.lo) ? j.lo : -Math.PI,
          hi: Number.isFinite(j.hi) ? j.hi : Math.PI,
          value: 0,
        });
      }
      await buildLink(j.child, axisGroup);
    }
  }

  await buildLink(rootName, root);
  root.userData.urdfJoints = jointControls;
  return root;
}

// ---------------- OCCT WASM STEP / IGES / BREP Loader ----------------

let occtInstancePromise = null;

async function getOcctInstance() {
  if (!occtInstancePromise) {
    occtInstancePromise = (async () => {
      if (typeof window.occtimportjs !== "function") {
        await new Promise((resolve, reject) => {
          const s = document.createElement("script");
          s.src = "./vendor/occt/occt-import-js.js";
          s.onload = resolve;
          s.onerror = () => reject(new Error("无法加载 occt-import-js.js"));
          document.head.appendChild(s);
        });
      }
      const gzEl = document.getElementById("occt-wasm-gz-b64");
      if (gzEl && gzEl.textContent.trim().length > 0) {
        const bin = atob(gzEl.textContent.trim());
        const gz = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) gz[i] = bin.charCodeAt(i);
        const u8 = await gunzip(gz);
        return window.occtimportjs({ wasmBinary: u8 });
      }
      const b64El = document.getElementById("occt-wasm-b64");
      if (b64El && b64El.textContent.trim().length > 0) {
        const bin = atob(b64El.textContent.trim());
        const u8 = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        return window.occtimportjs({ wasmBinary: u8 });
      }
      return window.occtimportjs({
        locateFile: file => `./vendor/occt/${file}`,
      });
    })();
  }
  return occtInstancePromise;
}

export async function parseCadOcctFile(name, buffer) {
  const occt = await getOcctInstance();
  const u8 = new Uint8Array(buffer);
  const lower = name.toLowerCase();
  const params = {
    linearUnit: "millimeter",
    linearDeflectionType: "bounding_box_ratio",
    linearDeflection: 0.002,
    angularDeflection: 0.35,
  };
  let result;
  if (lower.endsWith(".step") || lower.endsWith(".stp")) {
    result = occt.ReadStepFile(u8, params);
  } else if (lower.endsWith(".igs") || lower.endsWith(".iges")) {
    result = occt.ReadIgesFile(u8, params);
  } else {
    result = occt.ReadBrepFile(u8, params);
  }
  if (!result || !result.success) {
    throw new Error(`CAD 解析失败: ${name}`);
  }
  const group = new THREE.Group();
  (result.meshes || []).forEach((m, idx) => {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.Float32BufferAttribute(m.attributes.position.array, 3));
    if (m.attributes.normal?.array) {
      geom.setAttribute("normal", new THREE.Float32BufferAttribute(m.attributes.normal.array, 3));
    } else {
      geom.computeVertexNormals();
    }
    if (m.index?.array) {
      geom.setIndex(Array.from(m.index.array));
    }
    const baseCol = m.color
      ? new THREE.Color(m.color[0], m.color[1], m.color[2])
      : new THREE.Color(0x8ea4b0);
    const mat = new THREE.MeshStandardMaterial({
      color: baseCol,
      metalness: 0.15,
      roughness: 0.5,
      side: THREE.DoubleSide,
    });
    mat.userData.hasOriginalMaterial = !!m.color;
    const mesh = new THREE.Mesh(geom, mat);
    mesh.name = m.name || `solid-${idx + 1}`;
    mesh.userData.hasOriginalMaterial = !!m.color;
    group.add(mesh);
  });
  if (!group.children.length) throw new Error(`${name} 未包含任何实体网格`);
  return group;
}

// ---------------- Binary GLTF 2.0 (.glb) Exporter ----------------

export function exportMeshPartsToGlb(parts) {
  const meshes = [];
  for (const part of parts) {
    if (!part.object.visible || part.isSplat) continue;
    part.object.updateWorldMatrix(true, true);
    part.object.traverse(node => {
      if (node.isMesh && node.geometry?.attributes?.position) {
        meshes.push({ node, part });
      }
    });
  }
  if (!meshes.length) throw new Error("没有可导出的可见三角网格");

  const bufferViews = [];
  const accessors = [];
  const gltfMeshes = [];
  const nodes = [];
  const materials = [];
  const chunks = [];
  let byteOffset = 0;

  const pushChunk = typedArray => {
    const raw = new Uint8Array(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
    const pad = (4 - (raw.byteLength % 4)) % 4;
    chunks.push(raw);
    if (pad > 0) chunks.push(new Uint8Array(pad));
    const viewIdx = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset, byteLength: raw.byteLength });
    byteOffset += raw.byteLength + pad;
    return viewIdx;
  };

  const vTmp = new THREE.Vector3();
  const nTmp = new THREE.Vector3();
  const nMat = new THREE.Matrix3();

  for (const { node, part } of meshes) {
    const geom = node.geometry;
    const pos = geom.attributes.position;
    const norm = geom.attributes.normal;
    const index = geom.index;
    nMat.getNormalMatrix(node.matrixWorld);

    const outPos = new Float32Array(pos.count * 3);
    const outNorm = norm ? new Float32Array(pos.count * 3) : null;
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < pos.count; i++) {
      vTmp.fromBufferAttribute(pos, i).applyMatrix4(node.matrixWorld);
      outPos[i * 3] = vTmp.x; outPos[i * 3 + 1] = vTmp.y; outPos[i * 3 + 2] = vTmp.z;
      if (vTmp.x < min[0]) min[0] = vTmp.x; if (vTmp.x > max[0]) max[0] = vTmp.x;
      if (vTmp.y < min[1]) min[1] = vTmp.y; if (vTmp.y > max[1]) max[1] = vTmp.y;
      if (vTmp.z < min[2]) min[2] = vTmp.z; if (vTmp.z > max[2]) max[2] = vTmp.z;
      if (outNorm) {
        nTmp.fromBufferAttribute(norm, i).applyMatrix3(nMat).normalize();
        outNorm[i * 3] = nTmp.x; outNorm[i * 3 + 1] = nTmp.y; outNorm[i * 3 + 2] = nTmp.z;
      }
    }

    const posView = pushChunk(outPos);
    const posAcc = accessors.length;
    accessors.push({
      bufferView: posView, componentType: 5126, count: pos.count, type: "VEC3", min, max,
    });

    const attributes = { POSITION: posAcc };
    if (outNorm) {
      const normView = pushChunk(outNorm);
      const normAcc = accessors.length;
      accessors.push({ bufferView: normView, componentType: 5126, count: pos.count, type: "VEC3" });
      attributes.NORMAL = normAcc;
    }

    const prim = { attributes, material: materials.length };
    if (index) {
      const idxArr = new Uint32Array(index.count);
      for (let i = 0; i < index.count; i++) idxArr[i] = index.getX(i);
      const idxView = pushChunk(idxArr);
      const idxAcc = accessors.length;
      accessors.push({ bufferView: idxView, componentType: 5125, count: index.count, type: "SCALAR" });
      prim.indices = idxAcc;
    }

    const m = Array.isArray(node.material) ? node.material[0] : node.material;
    const c = m?.color || new THREE.Color(part.color);
    materials.push({
      pbrMetallicRoughness: {
        baseColorFactor: [c.r, c.g, c.b, part.opacity],
        metallicFactor: 0.1,
        roughnessFactor: 0.55,
      },
      alphaMode: part.opacity < 1 ? "BLEND" : "OPAQUE",
      doubleSided: true,
    });

    const meshIdx = gltfMeshes.length;
    gltfMeshes.push({ name: node.name || part.name, primitives: [prim] });
    nodes.push({ name: node.name || part.name, mesh: meshIdx });
  }

  const gltfJson = {
    asset: { version: "2.0", generator: "Universal3DViewer" },
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes: gltfMeshes,
    materials,
    accessors,
    bufferViews,
    buffers: [{ byteLength: byteOffset }],
  };
  const jsonBytesRaw = new TextEncoder().encode(JSON.stringify(gltfJson));
  const jsonPad = (4 - (jsonBytesRaw.byteLength % 4)) % 4;
  const jsonChunkLen = jsonBytesRaw.byteLength + jsonPad;
  const totalLen = 12 + 8 + jsonChunkLen + 8 + byteOffset;

  const glb = new ArrayBuffer(totalLen);
  const dv = new DataView(glb);
  const u8 = new Uint8Array(glb);
  dv.setUint32(0, 0x46546c67, true); // "glTF"
  dv.setUint32(4, 2, true);
  dv.setUint32(8, totalLen, true);
  dv.setUint32(12, jsonChunkLen, true);
  dv.setUint32(16, 0x4e4f534a, true); // "JSON"
  u8.set(jsonBytesRaw, 20);
  for (let i = 0; i < jsonPad; i++) u8[20 + jsonBytesRaw.byteLength + i] = 0x20;
  const binHeaderOff = 20 + jsonChunkLen;
  dv.setUint32(binHeaderOff, byteOffset, true);
  dv.setUint32(binHeaderOff + 4, 0x004e4942, true); // "BIN\0"
  let writeOff = binHeaderOff + 8;
  for (const ch of chunks) {
    u8.set(ch, writeOff);
    writeOff += ch.byteLength;
  }
  return u8;
}
