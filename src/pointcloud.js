/** 点云导入（XYZ / PCD / LAS / PTS / ASC）与体素邻接三角化网格重建。 */

import * as THREE from "three";

function parseNumbers(line) {
  return line.replace(/#.*$/, "").trim().split(/[\s,;]+/).filter(Boolean).map(Number);
}

function colorScale(values) {
  let max = 0;
  for (const v of values) if (Number.isFinite(v) && v > max) max = v;
  if (max > 255.5) return 1 / 65535;
  if (max > 1.5) return 1 / 255;
  return 1;
}

// ---------------- 文本点云：XYZ / PTS / ASC / TXT ----------------

function growFloat32(array, minLength) {
  let next = array;
  while (next.length < minLength) next = new Float32Array(next.length * 2);
  if (next !== array) next.set(array);
  return next;
}

function parseTextPointCloud(text) {
  const lines = text.split(/\r?\n/);
  let capacity = Math.max(256, Math.min(lines.length, 65536));
  let positions = new Float32Array(capacity * 3);
  let colors = null;
  let count = 0;
  let colorCount = 0;
  let declared = 0;
  let first = true;
  let hasColors = true;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//")) continue;
    const nums = trimmed.split(/[\s,;]+/).filter(Boolean).map(Number);
    if (nums.some(v => !Number.isFinite(v))) continue;
    if (first && nums.length === 1 && Number.isInteger(nums[0]) && nums[0] > 0) {
      declared = nums[0];
      first = false;
      continue;
    }
    first = false;
    if (nums.length < 3) continue;
    if (count === capacity) {
      capacity *= 2;
      positions = growFloat32(positions, capacity * 3);
      if (colors) colors = growFloat32(colors, capacity * 3);
    }
    positions[count * 3] = nums[0];
    positions[count * 3 + 1] = nums[1];
    positions[count * 3 + 2] = nums[2];
    if (hasColors) {
      let r, g, b;
      if (nums.length >= 6) {
        r = nums[nums.length - 3];
        g = nums[nums.length - 2];
        b = nums[nums.length - 1];
      } else if (nums.length === 4 || nums.length === 5) {
        r = g = b = nums[3];
      } else {
        hasColors = false;
      }
      if (hasColors) {
        if (!colors) colors = new Float32Array(capacity * 3);
        colors[colorCount * 3] = r;
        colors[colorCount * 3 + 1] = g;
        colors[colorCount * 3 + 2] = b;
        colorCount += 1;
      }
    }
    count += 1;
  }
  const total = declared > 0 ? Math.min(declared, count) : count;
  if (!total) throw new Error("XYZ 点云中没有有效坐标");
  const outPositions = positions.length === total * 3 ? positions : positions.slice(0, total * 3);
  let outColors = null;
  if (hasColors && colors && colorCount >= total) {
    const limit = Math.min(colorCount, total) * 3;
    let max = 0;
    for (let i = 0; i < limit; i++) if (colors[i] > max) max = colors[i];
    const scale = colorScale([max]);
    outColors = colors.length === total * 3 ? colors : colors.slice(0, total * 3);
    for (let i = 0; i < outColors.length; i++) {
      const value = outColors[i] * scale;
      outColors[i] = value < 0 ? 0 : value > 1 ? 1 : value;
    }
  }
  return { positions: outPositions, colors: outColors, count: total };
}

// ---------------- PCD：ascii / binary ----------------

function parsePcd(buffer) {
  const bytes = new Uint8Array(buffer);
  const decoder = new TextDecoder("ascii");
  let headerEnd = -1;
  let lineStart = 0;
  const limit = Math.min(bytes.length, 65536);
  const headerLines = [];
  for (let i = 0; i < limit; i++) {
    if (bytes[i] === 10) {
      headerLines.push(decoder.decode(bytes.subarray(lineStart, i)).replace(/\r$/, ""));
      if (headerLines[headerLines.length - 1].trim().toLowerCase() === "data ascii"
        || headerLines[headerLines.length - 1].trim().toLowerCase() === "data binary"
        || headerLines[headerLines.length - 1].trim().toLowerCase() === "data binary_compressed") {
        headerEnd = i + 1;
        break;
      }
      lineStart = i + 1;
    }
  }
  if (headerEnd < 0) throw new Error("PCD 头解析失败");
  const info = { count: 0, fields: [], sizes: [], types: [] };
  for (const line of headerLines) {
    const [key, ...rest] = line.trim().split(/\s+/);
    const upper = key.toUpperCase();
    if (upper === "FIELDS") info.fields = rest;
    else if (upper === "SIZE") info.sizes = rest.map(Number);
    else if (upper === "TYPE") info.types = rest;
    else if (upper === "COUNT") info.counts = rest.map(Number);
    else if (upper === "POINTS") info.count = Number(rest[0]);
    else if (upper === "DATA") info.data = rest[0].toLowerCase();
  }
  const counts = info.counts || info.fields.map(() => 1);
  const xi = info.fields.indexOf("x");
  const yi = info.fields.indexOf("y");
  const zi = info.fields.indexOf("z");
  if (xi < 0 || yi < 0 || zi < 0) throw new Error("PCD 缺少 x/y/z 字段");
  let rgbIndex = info.fields.findIndex(f => f === "rgb" || f === "rgba");
  const count = info.count || 0;
  if (!count) throw new Error("PCD 点数为 0");

  if (info.data === "binary_compressed") throw new Error("暂不支持 binary_compressed PCD，请另存为 ascii/binary");

  if (info.data === "binary") {
    const offsets = [];
    let stride = 0;
    for (let i = 0; i < info.fields.length; i++) {
      offsets.push(stride);
      stride += info.sizes[i] * counts[i];
    }
    const positions = new Float32Array(count * 3);
    let colors = rgbIndex >= 0 ? new Float32Array(count * 3) : null;
    const view = new DataView(buffer, headerEnd);
    const read = (offset, fieldIndex) => {
      const size = info.sizes[fieldIndex];
      const type = info.types[fieldIndex];
      if (type === "F") return size === 8 ? view.getFloat64(offset, true) : view.getFloat32(offset, true);
      if (type === "I") return size === 8 ? Number(view.getBigInt64(offset, true)) : view.getInt32(offset, true);
      return size === 8 ? Number(view.getBigUint64(offset, true)) : view.getUint32(offset, true);
    };
    for (let i = 0; i < count; i++) {
      const base = headerEnd + i * stride;
      positions[i * 3] = read(base + offsets[xi], xi);
      positions[i * 3 + 1] = read(base + offsets[yi], yi);
      positions[i * 3 + 2] = read(base + offsets[zi], zi);
      if (colors) {
        const off = base + offsets[rgbIndex];
        if (info.types[rgbIndex] === "F" && info.sizes[rgbIndex] === 4) {
          const packed = view.getFloat32(off, true);
          const u32 = new Uint32Array(new Float32Array([packed]).buffer);
          colors[i * 3] = ((u32[0] >> 16) & 255) / 255;
          colors[i * 3 + 1] = ((u32[0] >> 8) & 255) / 255;
          colors[i * 3 + 2] = (u32[0] & 255) / 255;
        } else {
          const value = read(off, rgbIndex);
          colors[i * 3] = ((value >> 16) & 255) / 255;
          colors[i * 3 + 1] = ((value >> 8) & 255) / 255;
          colors[i * 3 + 2] = (value & 255) / 255;
        }
      }
    }
    return { positions, colors, count };
  }

  // ascii：字段可能跨行，按 token 流消费
  const body = decoder.decode(bytes.subarray(headerEnd));
  const tokens = body.split(/[\s,;]+/).filter(Boolean);
  const tokensPerPoint = counts.reduce((a, b) => a + b, 0);
  const positions = new Float32Array(count * 3);
  let colors = rgbIndex >= 0 ? new Float32Array(count * 3) : null;
  const fieldOffsets = [];
  let acc = 0;
  for (let i = 0; i < counts.length; i++) {
    fieldOffsets.push(acc);
    acc += counts[i];
  }
  for (let i = 0; i < count; i++) {
    const base = i * tokensPerPoint;
    positions[i * 3] = Number(tokens[base + fieldOffsets[xi]]);
    positions[i * 3 + 1] = Number(tokens[base + fieldOffsets[yi]]);
    positions[i * 3 + 2] = Number(tokens[base + fieldOffsets[zi]]);
    if (colors) {
      const value = Number(tokens[base + fieldOffsets[rgbIndex]]);
      const buf = new ArrayBuffer(4);
      const dv = new DataView(buf);
      if (info.types[rgbIndex] === "F") dv.setFloat32(0, value, true);
      else dv.setUint32(0, value, true);
      const u32 = new Uint32Array(buf);
      colors[i * 3] = ((u32[0] >> 16) & 255) / 255;
      colors[i * 3 + 1] = ((u32[0] >> 8) & 255) / 255;
      colors[i * 3 + 2] = (u32[0] & 255) / 255;
    }
  }
  return { positions, colors, count };
}

// ---------------- LAS 1.0–1.4（未压缩） ----------------

function parseLas(buffer) {
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== 0x4653414c) throw new Error("不是有效的 LAS 文件");
  const versionMinor = view.getUint8(25);
  const pointOffset = view.getUint32(96, true);
  const formatByte = view.getUint8(104);
  const pointFormat = formatByte & 0x3f;
  const recordLength = view.getUint16(105, true);
  let count = view.getUint32(107, true);
  if (versionMinor >= 4 && count === 0) {
    count = Number(view.getBigUint64(247, true));
  }
  if ((formatByte & 0x80) !== 0) throw new Error("LAZ 压缩点云暂不支持，请转为 LAS 或 PLY");
  if (!count) throw new Error("LAS 点数为 0");
  const sx = view.getFloat64(131, true);
  const sy = view.getFloat64(139, true);
  const sz = view.getFloat64(147, true);
  const ox = view.getFloat64(155, true);
  const oy = view.getFloat64(163, true);
  const oz = view.getFloat64(171, true);
  const colorOffset = [2, 3, 5].includes(pointFormat) ? 20 : ([7, 8, 10].includes(pointFormat) ? 30 : -1);
  const positions = new Float32Array(count * 3);
  const colors = colorOffset >= 0 ? new Float32Array(count * 3) : null;
  for (let i = 0; i < count; i++) {
    const base = pointOffset + i * recordLength;
    positions[i * 3] = view.getInt32(base, true) * sx + ox;
    positions[i * 3 + 1] = view.getInt32(base + 4, true) * sy + oy;
    positions[i * 3 + 2] = view.getInt32(base + 8, true) * sz + oz;
    if (colors) {
      const r = view.getUint16(base + colorOffset, true) / 65535;
      const g = view.getUint16(base + colorOffset + 2, true) / 65535;
      const b = view.getUint16(base + colorOffset + 4, true) / 65535;
      colors[i * 3] = r;
      colors[i * 3 + 1] = g;
      colors[i * 3 + 2] = b;
    }
  }
  return { positions, colors, count };
}

export function parsePointCloudBuffer(name, buffer) {
  const suffix = name.slice(name.lastIndexOf(".")).toLowerCase();
  if (suffix === ".pcd") return parsePcd(buffer);
  if (suffix === ".las") return parseLas(buffer);
  const text = new TextDecoder("utf-8", { fatal: false }).decode(buffer);
  return parseTextPointCloud(text);
}

// ---------------- 网格重建（体素邻接三角化） ----------------

function estimateSpacing(positions, count) {
  const sample = Math.min(count, 400);
  const step = Math.max(1, Math.floor(count / sample));
  const pts = [];
  for (let i = 0; i < count && pts.length < sample; i += step) {
    pts.push([positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]]);
  }
  if (pts.length < 2) return 0;
  const dists = [];
  for (let i = 0; i < pts.length; i++) {
    let best = Infinity;
    for (let j = 0; j < pts.length; j++) {
      if (i === j) continue;
      const dx = pts[i][0] - pts[j][0];
      const dy = pts[i][1] - pts[j][1];
      const dz = pts[i][2] - pts[j][2];
      const d = dx * dx + dy * dy + dz * dz;
      if (d > 0 && d < best) best = d;
    }
    if (Number.isFinite(best)) dists.push(Math.sqrt(best));
  }
  if (!dists.length) return 0;
  dists.sort((a, b) => a - b);
  return dists[Math.floor(dists.length / 2)];
}

export function buildPointMesh(positions, count, maxPoints = 120000, maxTriangles = 450000) {
  if (count < 4 || count > maxPoints) return null;
  const spacing = estimateSpacing(positions, count);
  if (!spacing || !Number.isFinite(spacing)) return null;
  const cell = spacing * 1.7;
  const maxEdge = spacing * 2.8;
  const neighborLimit = 8;
  // 32 位空间哈希代替字符串键；哈希碰撞只会多出候选点，由距离测试过滤。
  const cellKey = (x, y, z) => (
    Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)
  ) | 0;
  const grid = new Map();
  for (let i = 0; i < count; i++) {
    const key = cellKey(
      Math.floor(positions[i * 3] / cell),
      Math.floor(positions[i * 3 + 1] / cell),
      Math.floor(positions[i * 3 + 2] / cell),
    );
    const bucket = grid.get(key);
    if (bucket) bucket.push(i);
    else grid.set(key, [i]);
  }
  const maxEdge2 = maxEdge * maxEdge;
  const pairEdge2 = (maxEdge * 1.35) ** 2;
  const indices = new Uint32Array(maxTriangles * 3);
  const nbrIdx = new Int32Array(neighborLimit);
  const nbrDist = new Float64Array(neighborLimit);
  let indexCount = 0;
  let limitReached = false;
  for (let i = 0; i < count && !limitReached; i++) {
    const px = positions[i * 3];
    const py = positions[i * 3 + 1];
    const pz = positions[i * 3 + 2];
    const kx = Math.floor(px / cell);
    const ky = Math.floor(py / cell);
    const kz = Math.floor(pz / cell);
    let nbrCount = 0;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const bucket = grid.get(cellKey(kx + dx, ky + dy, kz + dz));
          if (!bucket) continue;
          for (let bi = 0; bi < bucket.length; bi++) {
            const j = bucket[bi];
            if (j === i) continue;
            const ax = positions[j * 3] - px;
            const ay = positions[j * 3 + 1] - py;
            const az = positions[j * 3 + 2] - pz;
            const d2 = ax * ax + ay * ay + az * az;
            if (!(d2 > 0) || d2 > maxEdge2) continue;
            if (nbrCount < neighborLimit) {
              let pos = nbrCount;
              while (pos > 0 && nbrDist[pos - 1] > d2) {
                nbrDist[pos] = nbrDist[pos - 1];
                nbrIdx[pos] = nbrIdx[pos - 1];
                pos -= 1;
              }
              nbrDist[pos] = d2;
              nbrIdx[pos] = j;
              nbrCount += 1;
            } else if (d2 < nbrDist[neighborLimit - 1]) {
              let pos = neighborLimit - 1;
              while (pos > 0 && nbrDist[pos - 1] > d2) {
                nbrDist[pos] = nbrDist[pos - 1];
                nbrIdx[pos] = nbrIdx[pos - 1];
                pos -= 1;
              }
              nbrDist[pos] = d2;
              nbrIdx[pos] = j;
            }
          }
        }
      }
    }
    if (nbrCount < 2) continue;
    for (let a = 0; a < nbrCount && !limitReached; a++) {
      const j = nbrIdx[a];
      for (let b = a + 1; b < nbrCount; b++) {
        const k = nbrIdx[b];
        if (i > j || i > k) continue;
        const dx = positions[j * 3] - positions[k * 3];
        const dy = positions[j * 3 + 1] - positions[k * 3 + 1];
        const dz = positions[j * 3 + 2] - positions[k * 3 + 2];
        if (dx * dx + dy * dy + dz * dz > pairEdge2) continue;
        // 跳过退化三角形
        const ux = positions[j * 3] - px;
        const uy = positions[j * 3 + 1] - py;
        const uz = positions[j * 3 + 2] - pz;
        const vx = positions[k * 3] - px;
        const vy = positions[k * 3 + 1] - py;
        const vz = positions[k * 3 + 2] - pz;
        const cx = uy * vz - uz * vy;
        const cy = uz * vx - ux * vz;
        const cz = ux * vy - uy * vx;
        if (cx * cx + cy * cy + cz * cz < 1e-12) continue;
        indices[indexCount] = i;
        indices[indexCount + 1] = j;
        indices[indexCount + 2] = k;
        indexCount += 3;
        if (indexCount >= indices.length) { limitReached = true; break; }
      }
    }
  }
  if (indexCount < 3) return null;
  return {
    indices: indexCount === indices.length ? indices : indices.slice(0, indexCount),
    triangles: indexCount / 3,
    spacing,
  };
}

export function pointCloudGroup(parsed) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(parsed.positions, 3));
  if (parsed.colors) geometry.setAttribute("color", new THREE.BufferAttribute(parsed.colors, 3));
  geometry.computeBoundingBox();
  const material = new THREE.PointsMaterial({
    size: 1,
    sizeAttenuation: true,
    vertexColors: !!parsed.colors,
    color: 0x808080,
  });
  const points = new THREE.Points(geometry, material);
  points.userData.isPointCloudPart = true;
  const group = new THREE.Group();
  group.add(points);
  group.userData.isPointCloudPart = true;
  return group;
}
