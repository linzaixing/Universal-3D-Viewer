/** 网格导出：OBJ(+MTL, ZIP)、STL(binary)、PLY(binary)、glTF(单文件内嵌 buffer)。 */

import * as THREE from "three";
import { createZipStore } from "./zip_io.js";

function collectMeshes(parts) {
  const meshes = [];
  for (const part of parts) {
    if (part.isSplat || !part.object.visible) continue;
    part.object.updateWorldMatrix(true, true);
    part.object.traverse(node => {
      if (!node.isMesh || !node.geometry?.attributes?.position) return;
      if (part.isPointCloud && !node.userData.isPointCloudMesh) return;
      meshes.push({ node, part });
    });
  }
  if (!meshes.length) throw new Error("没有可导出的可见三角网格");
  return meshes;
}

function materialColor(node) {
  const raw = Array.isArray(node.material) ? node.material[0] : node.material;
  const color = raw?.color;
  if (!color) return [0.72, 0.75, 0.8];
  return [color.r, color.g, color.b];
}

function meshData(node) {
  const geom = node.geometry;
  const pos = geom.attributes.position;
  const norm = geom.attributes.normal;
  const index = geom.index;
  const nMat = new THREE.Matrix3().getNormalMatrix(node.matrixWorld);
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const positions = new Float32Array(pos.count * 3);
  const normals = norm ? new Float32Array(pos.count * 3) : null;
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(node.matrixWorld);
    positions[i * 3] = v.x;
    positions[i * 3 + 1] = v.y;
    positions[i * 3 + 2] = v.z;
    if (normals) {
      n.fromBufferAttribute(norm, i).applyMatrix3(nMat).normalize();
      normals[i * 3] = n.x;
      normals[i * 3 + 1] = n.y;
      normals[i * 3 + 2] = n.z;
    }
  }
  let indices = null;
  if (index) {
    indices = new Uint32Array(index.count);
    for (let i = 0; i < index.count; i++) indices[i] = index.getX(i);
  }
  return { positions, normals, indices, count: pos.count, color: materialColor(node) };
}

function triangleIndices(positions, indices) {
  if (indices) return indices;
  const implicit = new Uint32Array(positions.length / 3);
  for (let i = 0; i < implicit.length; i++) implicit[i] = i;
  return implicit;
}

export function exportObjZip(parts) {
  const meshes = collectMeshes(parts);
  const obj = ["# Universal 3D Viewer OBJ export", "mtllib model.mtl"];
  const mtl = ["# Universal 3D Viewer material library"];
  let vertexOffset = 1;
  meshes.forEach(({ node }, meshIndex) => {
    const data = meshData(node);
    const [r, g, b] = data.color;
    obj.push(`o mesh_${meshIndex + 1}`, `usemtl m${meshIndex + 1}`);
    for (let i = 0; i < data.count; i++) {
      obj.push(`v ${data.positions[i * 3].toFixed(6)} ${data.positions[i * 3 + 1].toFixed(6)} ${data.positions[i * 3 + 2].toFixed(6)}`);
    }
    if (data.normals) {
      for (let i = 0; i < data.count; i++) {
        obj.push(`vn ${data.normals[i * 3].toFixed(6)} ${data.normals[i * 3 + 1].toFixed(6)} ${data.normals[i * 3 + 2].toFixed(6)}`);
      }
    }
    const tris = triangleIndices(data.positions, data.indices);
    for (let t = 0; t < tris.length; t += 3) {
      const a = tris[t] + vertexOffset;
      const b2 = tris[t + 1] + vertexOffset;
      const c = tris[t + 2] + vertexOffset;
      obj.push(data.normals ? `f ${a}//${a} ${b2}//${b2} ${c}//${c}` : `f ${a} ${b2} ${c}`);
    }
    mtl.push(`newmtl m${meshIndex + 1}`, `Kd ${r.toFixed(4)} ${g.toFixed(4)} ${b.toFixed(4)}`, "Ka 0.2 0.2 0.2", "Ks 0 0 0", "illum 1", "");
    vertexOffset += data.count;
  });
  const encoder = new TextEncoder();
  return createZipStore([
    { name: "model.obj", data: encoder.encode(obj.join("\n")) },
    { name: "model.mtl", data: encoder.encode(mtl.join("\n")) },
  ]);
}

export function exportStlBinary(parts) {
  const meshes = collectMeshes(parts).map(({ node }) => meshData(node));
  let triangles = 0;
  for (const data of meshes) triangles += triangleIndices(data.positions, data.indices).length / 3;
  if (!triangles) throw new Error("没有可导出的三角面");
  const buffer = new ArrayBuffer(84 + triangles * 50);
  const view = new DataView(buffer);
  const header = new TextEncoder().encode("Universal 3D Viewer STL export");
  new Uint8Array(buffer, 0, 80).set(header.subarray(0, 80));
  view.setUint32(80, triangles, true);
  let offset = 84;
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const normal = new THREE.Vector3();
  for (const data of meshes) {
    const tris = triangleIndices(data.positions, data.indices);
    for (let t = 0; t < tris.length; t += 3) {
      const ia = tris[t] * 3;
      const ib = tris[t + 1] * 3;
      const ic = tris[t + 2] * 3;
      ab.set(
        data.positions[ib] - data.positions[ia],
        data.positions[ib + 1] - data.positions[ia + 1],
        data.positions[ib + 2] - data.positions[ia + 2],
      );
      ac.set(
        data.positions[ic] - data.positions[ia],
        data.positions[ic + 1] - data.positions[ia + 1],
        data.positions[ic + 2] - data.positions[ia + 2],
      );
      normal.crossVectors(ab, ac).normalize();
      view.setFloat32(offset, normal.x, true);
      view.setFloat32(offset + 4, normal.y, true);
      view.setFloat32(offset + 8, normal.z, true);
      offset += 12;
      for (const vertex of [ia, ib, ic]) {
        view.setFloat32(offset, data.positions[vertex], true);
        view.setFloat32(offset + 4, data.positions[vertex + 1], true);
        view.setFloat32(offset + 8, data.positions[vertex + 2], true);
        offset += 12;
      }
      view.setUint16(offset, 0, true);
      offset += 2;
    }
  }
  return new Uint8Array(buffer);
}

export function exportPlyMesh(parts) {
  const meshes = collectMeshes(parts).map(({ node }) => meshData(node));
  let vertexTotal = 0;
  let faceTotal = 0;
  for (const data of meshes) {
    vertexTotal += data.count;
    faceTotal += triangleIndices(data.positions, data.indices).length / 3;
  }
  const header = [
    "ply",
    "format binary_little_endian 1.0",
    "comment Universal 3D Viewer PLY export",
    `element vertex ${vertexTotal}`,
    "property float x", "property float y", "property float z",
    "property uchar red", "property uchar green", "property uchar blue",
    `element face ${faceTotal}`,
    "property list uchar uint vertex_indices",
    "end_header",
    "",
  ].join("\n");
  const headerBytes = new TextEncoder().encode(header);
  const vertexStride = 15;
  const faceStride = 13;
  const buffer = new ArrayBuffer(headerBytes.length + vertexTotal * vertexStride + faceTotal * faceStride);
  const bytes = new Uint8Array(buffer);
  bytes.set(headerBytes, 0);
  const view = new DataView(buffer);
  let offset = headerBytes.length;
  for (const data of meshes) {
    const [r, g, b] = data.color;
    const rc = Math.round(Math.min(1, Math.max(0, r)) * 255);
    const gc = Math.round(Math.min(1, Math.max(0, g)) * 255);
    const bc = Math.round(Math.min(1, Math.max(0, b)) * 255);
    for (let i = 0; i < data.count; i++) {
      view.setFloat32(offset, data.positions[i * 3], true);
      view.setFloat32(offset + 4, data.positions[i * 3 + 1], true);
      view.setFloat32(offset + 8, data.positions[i * 3 + 2], true);
      bytes[offset + 12] = rc;
      bytes[offset + 13] = gc;
      bytes[offset + 14] = bc;
      offset += vertexStride;
    }
  }
  let vertexBase = 0;
  for (const data of meshes) {
    const tris = triangleIndices(data.positions, data.indices);
    for (let t = 0; t < tris.length; t += 3) {
      bytes[offset] = 3;
      view.setUint32(offset + 1, tris[t] + vertexBase, true);
      view.setUint32(offset + 5, tris[t + 1] + vertexBase, true);
      view.setUint32(offset + 9, tris[t + 2] + vertexBase, true);
      offset += faceStride;
    }
    vertexBase += data.count;
  }
  return bytes;
}

function toBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function exportGltfJson(parts) {
  const meshes = collectMeshes(parts);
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
  meshes.forEach(({ node }, meshIndex) => {
    const data = meshData(node);
    const posView = pushChunk(data.positions);
    const posAcc = accessors.length;
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < data.count; i++) {
      for (let k = 0; k < 3; k++) {
        const value = data.positions[i * 3 + k];
        if (value < min[k]) min[k] = value;
        if (value > max[k]) max[k] = value;
      }
    }
    accessors.push({ bufferView: posView, componentType: 5126, count: data.count, type: "VEC3", min, max });
    const attributes = { POSITION: posAcc };
    if (data.normals) {
      const normView = pushChunk(data.normals);
      attributes.NORMAL = accessors.length;
      accessors.push({ bufferView: normView, componentType: 5126, count: data.count, type: "VEC3" });
    }
    const primitive = { attributes, material: materials.length };
    if (data.indices) {
      const idxView = pushChunk(data.indices);
      primitive.indices = accessors.length;
      accessors.push({ bufferView: idxView, componentType: 5125, count: data.indices.length, type: "SCALAR" });
    }
    gltfMeshes.push({ name: `mesh_${meshIndex + 1}`, primitives: [primitive] });
    nodes.push({ name: node.name || `node_${meshIndex + 1}`, mesh: meshIndex });
    const [r, g, b] = data.color;
    materials.push({
      name: `m${meshIndex + 1}`,
      pbrMetallicRoughness: { baseColorFactor: [r, g, b, 1], metallicFactor: 0.08, roughnessFactor: 0.62 },
      doubleSided: true,
    });
  });
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const buffer = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, cursor);
    cursor += chunk.length;
  }
  const json = {
    asset: { version: "2.0", generator: "Universal 3D Viewer" },
    scene: 0,
    scenes: [{ nodes: nodes.map((_, index) => index) }],
    nodes,
    meshes: gltfMeshes,
    materials,
    accessors,
    bufferViews,
    buffers: [{ byteLength: total, uri: `data:application/octet-stream;base64,${toBase64(buffer)}` }],
  };
  return new TextEncoder().encode(JSON.stringify(json));
}

// ---------------- 点云导出 ----------------

const clamp01 = value => Math.max(0, Math.min(1, value));

function collectPoints(parts) {
  const points = [];
  const v = new THREE.Vector3();
  for (const part of parts) {
    if (part.isSplat || !part.object.visible) continue;
    part.object.updateWorldMatrix(true, true);
    part.object.traverse(node => {
      const isPointNode = node.isPoints && !node.userData.isPointCloud;
      const isMeshNode = node.isMesh && !node.userData.isPointCloudMesh;
      if ((!isMeshNode && !isPointNode) || !node.geometry?.attributes?.position) return;
      const pos = node.geometry.attributes.position;
      const colorAttr = node.geometry.attributes.color;
      const base = materialColor(node);
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(node.matrixWorld);
        const r = colorAttr ? colorAttr.getX(i) : base[0];
        const g = colorAttr ? colorAttr.getY(i) : base[1];
        const b = colorAttr ? colorAttr.getZ(i) : base[2];
        points.push([v.x, v.y, v.z, r, g, b]);
      }
    });
  }
  if (!points.length) throw new Error("没有可导出的可见网格顶点");
  return points;
}

export function exportXyz(parts) {
  const points = collectPoints(parts);
  const lines = ["# x y z r g b", "# exported by Universal 3D Viewer"];
  for (const [x, y, z, r, g, b] of points) {
    lines.push(
      `${x.toFixed(6)} ${y.toFixed(6)} ${z.toFixed(6)} `
      + `${Math.round(clamp01(r) * 255)} ${Math.round(clamp01(g) * 255)} ${Math.round(clamp01(b) * 255)}`,
    );
  }
  return new TextEncoder().encode(lines.join("\n"));
}

export function exportPcdAscii(parts) {
  const points = collectPoints(parts);
  const header = [
    "# .PCD v0.7 - Point Cloud Data file format",
    "VERSION 0.7",
    "FIELDS x y z rgb",
    "SIZE 4 4 4 4",
    "TYPE F F F F",
    "COUNT 1 1 1 1",
    `WIDTH ${points.length}`,
    "HEIGHT 1",
    "VIEWPOINT 0 0 0 1 0 0 0",
    `POINTS ${points.length}`,
    "DATA ascii",
  ];
  const lines = header.slice();
  const bits = new Uint32Array(1);
  const asFloat = new Float32Array(bits.buffer);
  for (const [x, y, z, r, g, b] of points) {
    bits[0] = (Math.round(clamp01(r) * 255) << 16) | (Math.round(clamp01(g) * 255) << 8) | Math.round(clamp01(b) * 255);
    lines.push(`${x.toFixed(6)} ${y.toFixed(6)} ${z.toFixed(6)} ${asFloat[0]}`);
  }
  return new TextEncoder().encode(`${lines.join("\n")}\n`);
}

export function exportPlyPointCloud(parts) {
  const points = collectPoints(parts);
  const header = [
    "ply",
    "format binary_little_endian 1.0",
    "comment Universal 3D Viewer point cloud",
    `element vertex ${points.length}`,
    "property float x", "property float y", "property float z",
    "property uchar red", "property uchar green", "property uchar blue",
    "end_header",
    "",
  ].join("\n");
  const headerBytes = new TextEncoder().encode(header);
  const stride = 15;
  const buffer = new ArrayBuffer(headerBytes.length + points.length * stride);
  const bytes = new Uint8Array(buffer);
  bytes.set(headerBytes, 0);
  const view = new DataView(buffer);
  let offset = headerBytes.length;
  for (const [x, y, z, r, g, b] of points) {
    view.setFloat32(offset, x, true);
    view.setFloat32(offset + 4, y, true);
    view.setFloat32(offset + 8, z, true);
    bytes[offset + 12] = Math.round(clamp01(r) * 255);
    bytes[offset + 13] = Math.round(clamp01(g) * 255);
    bytes[offset + 14] = Math.round(clamp01(b) * 255);
    offset += stride;
  }
  return bytes;
}
