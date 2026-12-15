import * as THREE from "three";
import { gunzip, unzipEntries } from "./zip_io.js";

export const SH_C0 = 0.28209479177387814;

const PLY_TYPE_INFO = {
  char: { size: 1, read: (dv, o) => dv.getInt8(o) },
  int8: { size: 1, read: (dv, o) => dv.getInt8(o) },
  uchar: { size: 1, read: (dv, o) => dv.getUint8(o) },
  uint8: { size: 1, read: (dv, o) => dv.getUint8(o) },
  short: { size: 2, read: (dv, o, le) => dv.getInt16(o, le) },
  int16: { size: 2, read: (dv, o, le) => dv.getInt16(o, le) },
  ushort: { size: 2, read: (dv, o, le) => dv.getUint16(o, le) },
  uint16: { size: 2, read: (dv, o, le) => dv.getUint16(o, le) },
  int: { size: 4, read: (dv, o, le) => dv.getInt32(o, le) },
  int32: { size: 4, read: (dv, o, le) => dv.getInt32(o, le) },
  uint: { size: 4, read: (dv, o, le) => dv.getUint32(o, le) },
  uint32: { size: 4, read: (dv, o, le) => dv.getUint32(o, le) },
  float: { size: 4, read: (dv, o, le) => dv.getFloat32(o, le) },
  float32: { size: 4, read: (dv, o, le) => dv.getFloat32(o, le) },
  double: { size: 8, read: (dv, o, le) => dv.getFloat64(o, le) },
  float64: { size: 8, read: (dv, o, le) => dv.getFloat64(o, le) },
};

function float16ToFloat32(h) {
  const s = (h & 0x8000) >> 15;
  const e = (h & 0x7c00) >> 10;
  const f = h & 0x03ff;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 31) return f ? NaN : (s ? -Infinity : Infinity);
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}

export function parsePlyHeader(buffer) {
  const bytes = new Uint8Array(buffer);
  let endHeaderIdx = -1;
  let lineStart = 0;
  const decoder = new TextDecoder("ascii");
  const limit = Math.min(bytes.length, 65536);
  for (let i = 0; i < limit; i++) {
    if (bytes[i] === 10) {
      const line = decoder.decode(bytes.subarray(lineStart, i)).trim();
      if (line === "end_header") { endHeaderIdx = i + 1; break; }
      lineStart = i + 1;
    }
  }
  if (endHeaderIdx < 0) return null;
  const headerText = decoder.decode(bytes.subarray(0, endHeaderIdx));
  const lines = headerText.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (lines[0] !== "ply") return null;
  let format = "ascii";
  let vertexCount = 0;
  let fov = 65;
  let initialNear = null;
  let initialW2c = null;
  const props = [];
  let inVertex = false;
  let faceCount = 0;
  let isOpenPano = false;
  for (const line of lines) {
    const w = line.split(/\s+/);
    if (w[0] === "format") format = w[1];
    else if (w[0] === "comment" && w[1] === "openpano_fov") { fov = parseFloat(w[2]) || 65; isOpenPano = true; }
    else if (w[0] === "comment" && w[1] === "openpano_near") { initialNear = parseFloat(w[2]); isOpenPano = true; }
    else if (w[0] === "comment" && w[1] === "openpano_w2c" && w.length === 14) {
      isOpenPano = true;
      initialW2c = new Float32Array(12);
      for (let i = 0; i < 12; i++) initialW2c[i] = parseFloat(w[i + 2]);
    } else if (w[0] === "element") {
      inVertex = w[1] === "vertex";
      if (inVertex) vertexCount = parseInt(w[2], 10);
      else if (w[1] === "face") faceCount = parseInt(w[2], 10) || 0;
    } else if (w[0] === "property" && inVertex && w[1] !== "list") {
      props.push({ type: w[1], name: w[w.length - 1] });
    }
  }
  const propNames = props.map(p => p.name);
  const need = ["x", "y", "z", "f_dc_0", "f_dc_1", "f_dc_2", "opacity",
    "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"];
  const isGaussian = vertexCount > 0 && need.every(n => propNames.includes(n));
  return { endHeaderIdx, format, vertexCount, fov, initialNear, initialW2c, props, propNames, isGaussian, hasFaces: faceCount > 0, isOpenPano };
}

export function parseGaussianPly(buffer, header) {
  const { endHeaderIdx, format, vertexCount, props, propNames } = header;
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

  if (format === "binary_little_endian" || format === "binary_big_endian") {
    const le = format === "binary_little_endian";
    const dv = new DataView(buffer, endHeaderIdx);
    const offsets = [];
    let rowBytes = 0;
    for (const p of props) {
      const info = PLY_TYPE_INFO[p.type];
      if (!info) throw new Error(`不支持的 PLY 属性类型: ${p.type}`);
      offsets.push({ offset: rowBytes, read: info.read, type: p.type });
      rowBytes += info.size;
    }
    const readVal = (rowOff, propIndex, isColorOrRot = false) => {
      const meta = offsets[propIndex];
      const v = meta.read(dv, rowOff + meta.offset, le);
      if ((meta.type === "uchar" || meta.type === "uint8") && isColorOrRot) {
        return v / 255.0;
      }
      return v;
    };
    for (let i = 0; i < vertexCount; i++) {
      const rowOff = i * rowBytes;
      for (let k = 0; k < 14; k++) {
        const pi = idx[k];
        const meta = offsets[pi];
        let val = readVal(rowOff, pi, false);
        if (meta.type === "uchar" || meta.type === "uint8") {
          if (k >= 3 && k <= 5) val = (val / 255.0 - 0.5) / SH_C0;
          else if (k === 6) {
            const a = Math.max(1e-4, Math.min(1 - 1e-4, val / 255.0));
            val = Math.log(a / (1 - a));
          } else if (k >= 10) val = (val - 128.0) / 128.0;
        }
        data[i * 14 + k] = val;
      }
      if (shRest) {
        for (let k = 0; k < restCount; k++) {
          const pi = restIdx[k];
          const meta = offsets[pi];
          let val = meta.read(dv, rowOff + meta.offset, le);
          if (meta.type === "uchar" || meta.type === "uint8") val = (val - 128.0) / 128.0;
          shRest[i * restCount + k] = val;
        }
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
    data, shRest, shDegree, count: vertexCount,
    fov: header.fov, initialNear: header.initialNear, initialW2c: header.initialW2c,
    shConvention: header.isOpenPano ? 0 : 1,
  };
}

export function parseSplatFile(buffer) {
  const rowBytes = 32;
  const count = Math.floor(buffer.byteLength / rowBytes);
  if (count <= 0) throw new Error(".splat 文件为空或格式无效");
  const dv = new DataView(buffer);
  const data = new Float32Array(count * 14);
  for (let i = 0; i < count; i++) {
    const o = i * rowBytes;
    const d = i * 14;
    data[d] = dv.getFloat32(o, true);
    data[d + 1] = dv.getFloat32(o + 4, true);
    data[d + 2] = dv.getFloat32(o + 8, true);
    data[d + 7] = Math.log(Math.max(1e-7, dv.getFloat32(o + 12, true)));
    data[d + 8] = Math.log(Math.max(1e-7, dv.getFloat32(o + 16, true)));
    data[d + 9] = Math.log(Math.max(1e-7, dv.getFloat32(o + 20, true)));
    data[d + 3] = (dv.getUint8(o + 24) / 255 - 0.5) / SH_C0;
    data[d + 4] = (dv.getUint8(o + 25) / 255 - 0.5) / SH_C0;
    data[d + 5] = (dv.getUint8(o + 26) / 255 - 0.5) / SH_C0;
    const a = Math.max(1e-4, Math.min(1 - 1e-4, dv.getUint8(o + 27) / 255));
    data[d + 6] = Math.log(a / (1 - a));
    data[d + 10] = (dv.getUint8(o + 28) - 128) / 128;
    data[d + 11] = (dv.getUint8(o + 29) - 128) / 128;
    data[d + 12] = (dv.getUint8(o + 30) - 128) / 128;
    data[d + 13] = (dv.getUint8(o + 31) - 128) / 128;
  }
  return { data, shRest: null, shDegree: 0, count, fov: 65, initialNear: null, initialW2c: null };
}

export async function parseSpzFile(buffer) {
  let raw = new Uint8Array(buffer);
  if (raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b) {
    raw = await gunzip(raw);
  }
  if (raw.length < 16) throw new Error(".spz 文件头不完整");
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const magic = dv.getUint32(0, true);
  if (magic !== 0x5053474e) throw new Error("无效的 .spz 文件魔数");
  const version = dv.getUint32(4, true);
  if (version < 1 || version > 3) throw new Error(`不支持的 .spz 版本: ${version}`);
  const count = dv.getUint32(8, true);
  const shDegree = Math.min(3, dv.getUint8(12));
  const fractionalBits = dv.getUint8(13) || 12;
  const scalePos = 1.0 / (1 << fractionalBits);

  let off = 16;
  const data = new Float32Array(count * 14);
  if (version === 1) {
    for (let i = 0; i < count; i++) {
      data[i * 14] = float16ToFloat32(dv.getUint16(off, true));
      data[i * 14 + 1] = float16ToFloat32(dv.getUint16(off + 2, true));
      data[i * 14 + 2] = float16ToFloat32(dv.getUint16(off + 4, true));
      off += 6;
    }
  } else {
    for (let i = 0; i < count; i++) {
      for (let k = 0; k < 3; k++) {
        let v = raw[off] | (raw[off + 1] << 8) | (raw[off + 2] << 16);
        if (v & 0x800000) v |= ~0xffffff;
        data[i * 14 + k] = v * scalePos;
        off += 3;
      }
    }
  }
  // Alphas
  for (let i = 0; i < count; i++) {
    const a = Math.max(1e-4, Math.min(1 - 1e-4, raw[off++] / 255));
    data[i * 14 + 6] = Math.log(a / (1 - a));
  }
  // Colors (SH0 stored with Niantic colorScale = 0.15)
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < 3; k++) {
      data[i * 14 + 3 + k] = (raw[off++] / 255 - 0.5) / 0.15;
    }
  }
  // Scales (raw / 16 - 10)
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < 3; k++) {
      data[i * 14 + 7 + k] = raw[off++] / 16.0 - 10.0;
    }
  }
  // Rotations
  if (version <= 2) {
    for (let i = 0; i < count; i++) {
      const qx = raw[off++] / 127.5 - 1.0;
      const qy = raw[off++] / 127.5 - 1.0;
      const qz = raw[off++] / 127.5 - 1.0;
      const qw = Math.sqrt(Math.max(0, 1.0 - qx * qx - qy * qy - qz * qz));
      data[i * 14 + 10] = qw;
      data[i * 14 + 11] = qx;
      data[i * 14 + 12] = qy;
      data[i * 14 + 13] = qz;
    }
  } else {
    const invSqrt2 = Math.SQRT1_2;
    for (let i = 0; i < count; i++) {
      const comp = dv.getUint32(off, true);
      off += 4;
      const largest = comp & 3;
      let restSum = 0;
      const q = [0, 0, 0, 0];
      let cShift = comp >>> 2;
      for (let j = 3; j >= 0; j--) {
        if (j === largest) continue;
        const mag = cShift & 511;
        const neg = (cShift >>> 9) & 1;
        cShift >>>= 10;
        const val = invSqrt2 * (mag / 511.0) * (neg ? -1 : 1);
        q[j] = val;
        restSum += val * val;
      }
      q[largest] = Math.sqrt(Math.max(0, 1.0 - restSum));
      // SPZ v3 order is (x, y, z, w) -> convert to WXYZ
      data[i * 14 + 10] = q[3];
      data[i * 14 + 11] = q[0];
      data[i * 14 + 12] = q[1];
      data[i * 14 + 13] = q[2];
    }
  }
  // SH rest (interleaved per coeff [R, G, B]) -> channel-major [R_1..k, G_1..k, B_1..k]
  const restPerCh = (shDegree + 1) * (shDegree + 1) - 1;
  let shRest = null;
  if (restPerCh > 0 && off + count * restPerCh * 3 <= raw.length) {
    shRest = new Float32Array(count * restPerCh * 3);
    for (let i = 0; i < count; i++) {
      const dstBase = i * restPerCh * 3;
      for (let c = 0; c < restPerCh; c++) {
        for (let ch = 0; ch < 3; ch++) {
          shRest[dstBase + ch * restPerCh + c] = (raw[off++] - 128) / 128.0;
        }
      }
    }
  }
  return { data, shRest, shDegree: shRest ? shDegree : 0, count, fov: 65, initialNear: null, initialW2c: null };
}

export function parseKsplatFile(buffer) {
  if (buffer.byteLength < 4096) throw new Error(".ksplat 文件头无效");
  const dv = new DataView(buffer);
  const maxSections = dv.getUint32(4, true);
  const totalSplats = dv.getUint32(16, true);
  const compressionMode = dv.getUint16(20, true);
  const bytesPerCenter = compressionMode === 0 ? 12 : (compressionMode === 1 ? 6 : 6);
  const bytesPerScale = compressionMode === 0 ? 12 : 6;
  const bytesPerRot = compressionMode === 0 ? 16 : 8;
  const bytesPerColor = 4;
  const shComponents = [0, 9, 24, 45];
  const shDegree = Math.min(3, dv.getUint8(22));
  const shFloats = shComponents[shDegree] || 0;
  const bytesPerSplatBase = bytesPerCenter + bytesPerScale + bytesPerRot + bytesPerColor + (compressionMode === 0 ? shFloats * 4 : shFloats * 2);

  const data = new Float32Array(totalSplats * 14);
  const shRest = shFloats > 0 ? new Float32Array(totalSplats * shFloats) : null;
  let secHeaderOff = 4096;
  let dataOff = 4096 + maxSections * 1024;
  let outIdx = 0;

  for (let s = 0; s < maxSections && outIdx < totalSplats; s++) {
    const secCount = dv.getUint32(secHeaderOff, true);
    const bucketSize = dv.getUint32(secHeaderOff + 8, true) || 256;
    const bucketCount = dv.getUint32(secHeaderOff + 12, true);
    const compScaleRange = dv.getFloat32(secHeaderOff + 24, true) || 1.0;
    const bucketsMetaBytes = dv.getUint32(secHeaderOff + 40, true);
    const secBytes = dv.getUint32(secHeaderOff + 44, true);
    secHeaderOff += 1024;
    if (secCount === 0) continue;

    const bucketCentersOff = dataOff;
    const splatBaseOff = dataOff + bucketsMetaBytes;
    const stride = bytesPerSplatBase;

    for (let i = 0; i < secCount && outIdx < totalSplats; i++) {
      const o = splatBaseOff + i * stride;
      const d = outIdx * 14;
      if (o + stride > buffer.byteLength) break;
      if (compressionMode === 0) {
        data[d] = dv.getFloat32(o, true);
        data[d + 1] = dv.getFloat32(o + 4, true);
        data[d + 2] = dv.getFloat32(o + 8, true);
        data[d + 7] = Math.log(Math.max(1e-7, dv.getFloat32(o + 12, true)));
        data[d + 8] = Math.log(Math.max(1e-7, dv.getFloat32(o + 16, true)));
        data[d + 9] = Math.log(Math.max(1e-7, dv.getFloat32(o + 20, true)));
        data[d + 10] = dv.getFloat32(o + 24, true);
        data[d + 11] = dv.getFloat32(o + 28, true);
        data[d + 12] = dv.getFloat32(o + 32, true);
        data[d + 13] = dv.getFloat32(o + 36, true);
        data[d + 3] = (dv.getUint8(o + 40) / 255 - 0.5) / SH_C0;
        data[d + 4] = (dv.getUint8(o + 41) / 255 - 0.5) / SH_C0;
        data[d + 5] = (dv.getUint8(o + 42) / 255 - 0.5) / SH_C0;
        const a = Math.max(1e-4, Math.min(1 - 1e-4, dv.getUint8(o + 43) / 255));
        data[d + 6] = Math.log(a / (1 - a));
        if (shRest) {
          for (let k = 0; k < shFloats; k++) shRest[outIdx * shFloats + k] = dv.getFloat32(o + 44 + k * 4, true);
        }
      } else {
        const bIdx = Math.min(bucketCount - 1, Math.floor(i / bucketSize));
        const bcOff = bucketCentersOff + bIdx * 12;
        const bx = bucketCount > 0 ? dv.getFloat32(bcOff, true) : 0;
        const by = bucketCount > 0 ? dv.getFloat32(bcOff + 4, true) : 0;
        const bz = bucketCount > 0 ? dv.getFloat32(bcOff + 8, true) : 0;
        const qScale = compScaleRange / 32767.0;
        data[d] = bx + dv.getInt16(o, true) * qScale;
        data[d + 1] = by + dv.getInt16(o + 2, true) * qScale;
        data[d + 2] = bz + dv.getInt16(o + 4, true) * qScale;
        data[d + 7] = Math.log(Math.max(1e-7, float16ToFloat32(dv.getUint16(o + 6, true))));
        data[d + 8] = Math.log(Math.max(1e-7, float16ToFloat32(dv.getUint16(o + 8, true))));
        data[d + 9] = Math.log(Math.max(1e-7, float16ToFloat32(dv.getUint16(o + 10, true))));
        data[d + 10] = float16ToFloat32(dv.getUint16(o + 12, true));
        data[d + 11] = float16ToFloat32(dv.getUint16(o + 14, true));
        data[d + 12] = float16ToFloat32(dv.getUint16(o + 16, true));
        data[d + 13] = float16ToFloat32(dv.getUint16(o + 18, true));
        data[d + 3] = (dv.getUint8(o + 20) / 255 - 0.5) / SH_C0;
        data[d + 4] = (dv.getUint8(o + 21) / 255 - 0.5) / SH_C0;
        data[d + 5] = (dv.getUint8(o + 22) / 255 - 0.5) / SH_C0;
        const a = Math.max(1e-4, Math.min(1 - 1e-4, dv.getUint8(o + 23) / 255));
        data[d + 6] = Math.log(a / (1 - a));
        if (shRest) {
          for (let k = 0; k < shFloats; k++) shRest[outIdx * shFloats + k] = float16ToFloat32(dv.getUint16(o + 24 + k * 2, true));
        }
      }
      outIdx++;
    }
    dataOff += bucketsMetaBytes + secBytes;
  }
  return {
    data: outIdx === totalSplats ? data : data.subarray(0, outIdx * 14),
    shRest: shRest && outIdx < totalSplats ? shRest.subarray(0, outIdx * shFloats) : shRest,
    shDegree: shRest ? shDegree : 0,
    count: outIdx,
    fov: 65, initialNear: null, initialW2c: null,
  };
}

let _imgDecodeGl = null;
function getImageDecodeGl() {
  if (_imgDecodeGl !== null) return _imgDecodeGl;
  try {
    const c = document.createElement("canvas");
    c.width = 1;
    c.height = 1;
    const gl = c.getContext("webgl2", { premultipliedAlpha: false }) || c.getContext("webgl", { premultipliedAlpha: false });
    if (gl) {
      const fb = gl.createFramebuffer();
      const tex = gl.createTexture();
      _imgDecodeGl = { gl, fb, tex };
      return _imgDecodeGl;
    }
  } catch {
    // Fallback to 2D canvas below
  }
  _imgDecodeGl = false;
  return false;
}

async function decodeImageBytes(bytes) {
  let type = "image/png";
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    type = "image/webp";
  } else if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    type = "image/jpeg";
  }
  const blob = new Blob([bytes], { type });
  let bmp;
  try {
    bmp = await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
  } catch {
    bmp = await createImageBitmap(blob);
  }
  const w = bmp.width;
  const h = bmp.height;
  const dec = getImageDecodeGl();
  if (dec) {
    const { gl, fb, tex } = dec;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const out = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    bmp.close();
    return { data: out, width: w, height: h };
  }
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  return { data: ctx.getImageData(0, 0, w, h).data, width: w, height: h };
}

export async function parseSogFile(buffer) {
  const entries = await unzipEntries(buffer);
  let metaBytes = entries.get("meta.json");
  let prefix = "";
  if (!metaBytes) {
    for (const [k, v] of entries) {
      if (k === "meta.json" || k.endsWith("/meta.json")) {
        metaBytes = v;
        prefix = k.slice(0, k.length - "meta.json".length);
        break;
      }
    }
  }
  if (!metaBytes) throw new Error(".sog 文件缺少 meta.json");
  const meta = JSON.parse(new TextDecoder("utf-8").decode(metaBytes));
  const count = meta.count || (meta.means?.shape?.[0]) || 0;
  if (count <= 0) throw new Error(".sog 高斯数量无效");

  const getTex = async name => {
    const b = entries.get(name) || entries.get(`${prefix}${name}`);
    if (!b) throw new Error(`.sog 缺少纹理 ${name}`);
    return decodeImageBytes(b);
  };
  const meansL = (await getTex(meta.means.files[0])).data;
  const meansU = (await getTex(meta.means.files[1])).data;
  const quats = (await getTex(meta.quats.files[0])).data;
  const scales = (await getTex(meta.scales.files[0])).data;
  const sh0 = (await getTex(meta.sh0.files[0])).data;

  const mins = meta.means.mins || [-1, -1, -1];
  const maxs = meta.means.maxs || [1, 1, 1];
  const scaleCode = meta.scales.codebook;
  const scaleMins = meta.scales.mins;
  const scaleMaxs = meta.scales.maxs;
  const sh0Code = meta.sh0.codebook;
  const sh0Mins = meta.sh0.mins;
  const sh0Maxs = meta.sh0.maxs;
  const unlog = v => Math.sign(v) * (Math.exp(Math.abs(v)) - 1);

  const data = new Float32Array(count * 14);
  const invSqrt2 = Math.SQRT1_2;
  for (let i = 0; i < count; i++) {
    const p = i * 4;
    const d = i * 14;
    for (let k = 0; k < 3; k++) {
      const u16 = meansL[p + k] | (meansU[p + k] << 8);
      const t = u16 / 65535.0;
      data[d + k] = unlog(mins[k] + t * (maxs[k] - mins[k]));
    }
    if (scaleCode) {
      data[d + 7] = scaleCode[scales[p]];
      data[d + 8] = scaleCode[scales[p + 1]];
      data[d + 9] = scaleCode[scales[p + 2]];
    } else if (scaleMins && scaleMaxs) {
      for (let k = 0; k < 3; k++) {
        data[d + 7 + k] = scaleMins[k] + (scales[p + k] / 255) * (scaleMaxs[k] - scaleMins[k]);
      }
    } else {
      for (let k = 0; k < 3; k++) data[d + 7 + k] = -5.0 + (scales[p + k] / 255) * 6.0;
    }
    const mode = Math.max(0, Math.min(3, quats[p + 3] - 252));
    const c0 = (quats[p] / 255 - 0.5) * 2.0 * invSqrt2;
    const c1 = (quats[p + 1] / 255 - 0.5) * 2.0 * invSqrt2;
    const c2 = (quats[p + 2] / 255 - 0.5) * 2.0 * invSqrt2;
    const cw = Math.sqrt(Math.max(0, 1.0 - c0 * c0 - c1 * c1 - c2 * c2));
    const q = [0, 0, 0, 0];
    if (mode === 0) { q[0] = cw; q[1] = c0; q[2] = c1; q[3] = c2; }
    else if (mode === 1) { q[0] = c0; q[1] = cw; q[2] = c1; q[3] = c2; }
    else if (mode === 2) { q[0] = c0; q[1] = c1; q[2] = cw; q[3] = c2; }
    else { q[0] = c0; q[1] = c1; q[2] = c2; q[3] = cw; }
    data[d + 10] = q[0]; data[d + 11] = q[1]; data[d + 12] = q[2]; data[d + 13] = q[3];

    if (sh0Code) {
      data[d + 3] = sh0Code[sh0[p]];
      data[d + 4] = sh0Code[sh0[p + 1]];
      data[d + 5] = sh0Code[sh0[p + 2]];
    } else if (sh0Mins && sh0Maxs) {
      for (let k = 0; k < 3; k++) {
        data[d + 3 + k] = sh0Mins[k] + (sh0[p + k] / 255) * (sh0Maxs[k] - sh0Mins[k]);
      }
    } else {
      data[d + 3] = (sh0[p] / 255 - 0.5) / SH_C0;
      data[d + 4] = (sh0[p + 1] / 255 - 0.5) / SH_C0;
      data[d + 5] = (sh0[p + 2] / 255 - 0.5) / SH_C0;
    }
    if (!sh0Code && sh0Mins?.length >= 4 && sh0Maxs?.length >= 4) {
      data[d + 6] = sh0Mins[3] + (sh0[p + 3] / 255) * (sh0Maxs[3] - sh0Mins[3]);
    } else {
      const a = Math.max(1e-4, Math.min(1 - 1e-4, sh0[p + 3] / 255));
      data[d + 6] = Math.log(a / (1 - a));
    }
  }

  let shDegree = 0;
  let shRest = null;
  if (meta.shN?.files?.length >= 2 && meta.shN.codebook) {
    try {
      const centroidsTex = await getTex(meta.shN.files[0]);
      const labels = (await getTex(meta.shN.files[1])).data;
      const centroids = centroidsTex.data;
      // SOG v2 frequently omits meta.shN.bands and encodes it via centroids width = 64 * coeffsPerCh
      const widthCoeffs = Math.floor(centroidsTex.width / 64);
      const inferredBands = { 3: 1, 8: 2, 15: 3, 24: 4 }[widthCoeffs] || 0;
      const bands = Math.min(4, (meta.shN.bands | 0) || inferredBands);
      if (bands >= 1) {
        const coeffsPerCh = (bands + 1) * (bands + 1) - 1;
        const shNCode = meta.shN.codebook;
        shDegree = bands;
        shRest = new Float32Array(count * coeffsPerCh * 3);
        for (let i = 0; i < count; i++) {
          const lp = i * 4;
          const cIdx = labels[lp] | (labels[lp + 1] << 8);
          const cBase = cIdx * coeffsPerCh * 4;
          if (cBase + coeffsPerCh * 4 > centroids.length) continue;
          const dstBase = i * coeffsPerCh * 3;
          for (let k = 0; k < coeffsPerCh; k++) {
            const cp = cBase + k * 4;
            shRest[dstBase + k] = shNCode[centroids[cp]] ?? 0;
            shRest[dstBase + coeffsPerCh + k] = shNCode[centroids[cp + 1]] ?? 0;
            shRest[dstBase + coeffsPerCh * 2 + k] = shNCode[centroids[cp + 2]] ?? 0;
          }
        }
      }
    } catch {
      shDegree = 0;
      shRest = null;
    }
  }
  return { data, shRest, shDegree, count, fov: 65, initialNear: null, initialW2c: null, shConvention: 1 };
}

export function encodeGaussianPly(part) {
  const parsed = part.splatParsed || part.object?.userData?.parsedSplat;
  if (!parsed) throw new Error("缺少 3DGS 原始数据");
  const activeDeg = part.shDegree || 0;
  const maxDeg = part.maxShDegree || 0;
  const n = parsed.count;
  const restPerCh = (activeDeg + 1) * (activeDeg + 1) - 1;
  const maxRestPerCh = (maxDeg + 1) * (maxDeg + 1) - 1;
  const restNames = [];
  for (let i = 0; i < restPerCh * 3; i++) restNames.push(`property float f_rest_${i}\n`);
  const header = (
    "ply\nformat binary_little_endian 1.0\n"
    + `element vertex ${n}\n`
    + "property float x\nproperty float y\nproperty float z\n"
    + "property float f_dc_0\nproperty float f_dc_1\nproperty float f_dc_2\n"
    + restNames.join("")
    + "property float opacity\n"
    + "property float scale_0\nproperty float scale_1\nproperty float scale_2\n"
    + "property float rot_0\nproperty float rot_1\nproperty float rot_2\nproperty float rot_3\n"
    + "end_header\n"
  );
  const enc = new TextEncoder().encode(header);
  const floatsPerRow = 14 + restPerCh * 3;
  const body = new ArrayBuffer(n * floatsPerRow * 4);
  const dv = new DataView(body);
  const offset = part.object.position;
  for (let i = 0; i < n; i++) {
    const s = i * 14;
    let o = i * floatsPerRow * 4;
    // Account for the Z-up proxy rotation when writing back OpenCV coordinates + user offset
    dv.setFloat32(o, parsed.data[s] + offset.x, true); o += 4;
    dv.setFloat32(o, parsed.data[s + 1] - offset.z, true); o += 4;
    dv.setFloat32(o, parsed.data[s + 2] + offset.y, true); o += 4;
    dv.setFloat32(o, parsed.data[s + 3], true); o += 4;
    dv.setFloat32(o, parsed.data[s + 4], true); o += 4;
    dv.setFloat32(o, parsed.data[s + 5], true); o += 4;
    if (restPerCh > 0 && parsed.shRest) {
      const srcBase = i * maxRestPerCh * 3;
      for (let ch = 0; ch < 3; ch++) {
        for (let k = 0; k < restPerCh; k++) {
          dv.setFloat32(o, parsed.shRest[srcBase + ch * maxRestPerCh + k], true);
          o += 4;
        }
      }
    }
    for (let k = 6; k < 14; k++) {
      dv.setFloat32(o, parsed.data[s + k], true);
      o += 4;
    }
  }
  const out = new Uint8Array(enc.length + body.byteLength);
  out.set(enc, 0);
  out.set(new Uint8Array(body), enc.length);
  return out;
}

// ---------------- FP16 & Quaternion Packing Helpers ----------------

const _packFbuf = new ArrayBuffer(4);
const _packF32 = new Float32Array(_packFbuf);
const _packU32 = new Uint32Array(_packFbuf);

function floatToBits(v) {
  _packF32[0] = v;
  return _packU32[0];
}

function floatToHalf(val) {
  _packF32[0] = val;
  const x = _packU32[0];
  const sign = (x >>> 16) & 0x8000;
  let exp = ((x >>> 23) & 0xff) - 112;
  let mant = x & 0x7fffff;
  if (exp <= 0) {
    if (exp < -10) return sign;
    mant = (mant | 0x800000) >>> (1 - exp);
    return sign | ((mant + 0x1000) >>> 13);
  }
  if (exp >= 31) {
    if ((x & 0x7fffffff) > 0x7f800000) return sign | 0x7e00;
    return sign | 0x7bff;
  }
  const rounded = mant + 0x1000;
  if (rounded >= 0x800000) {
    exp += 1;
    if (exp >= 31) return sign | 0x7bff;
    return sign | (exp << 10);
  }
  return sign | (exp << 10) | (rounded >>> 13);
}

function packHalf2(a, b) {
  return (floatToHalf(a) | (floatToHalf(b) << 16)) >>> 0;
}

function packQuat32(qw, qx, qy, qz) {
  const n = Math.hypot(qw, qx, qy, qz) || 1;
  const q = [qw / n, qx / n, qy / n, qz / n];
  let maxIdx = 0;
  let maxAbs = Math.abs(q[0]);
  for (let i = 1; i < 4; i++) {
    const a = Math.abs(q[i]);
    if (a > maxAbs) { maxAbs = a; maxIdx = i; }
  }
  const sign = q[maxIdx] < 0 ? -1 : 1;
  let packed = maxIdx;
  let shift = 2;
  for (let i = 0; i < 4; i++) {
    if (i === maxIdx) continue;
    const scaled = Math.max(-1, Math.min(1, q[i] * sign * Math.SQRT2));
    const q10 = Math.round(scaled * 511) & 0x3ff;
    packed |= q10 << shift;
    shift += 10;
  }
  return packed >>> 0;
}

// ---------------- SH Pipeline Descriptor & GLSL3 Shaders ----------------

export function describeShPipeline(degree, count) {
  const restPerCh = (degree + 1) * (degree + 1) - 1;
  const texelsPerSplat = degree > 0 ? Math.ceil((restPerCh * 3) / 8) : 0;
  const bytesPerSplat = texelsPerSplat * 16;
  const shMiB = (count * bytesPerSplat) / 1048576;
  const labels = {
    0: "SH0 漫反射管线（无高阶纹理与视线求值）",
    1: "SH1 线性视角管线（3 项线性基函数 · FP16 压缩）",
    2: "SH2 二阶视角管线（8 项方向基函数 · FP16 压缩）",
    3: "SH3 三阶视角管线（15 项方向基函数 · FP16 压缩）",
    4: "SH4 完整球谐管线（24 项高阶反射 · FP16 压缩）",
  };
  return {
    degree, restPerCh, texelsPerSplat, bytesPerSplat, shMiB,
    summary: `${labels[degree] || `SH${degree}`} · ${texelsPerSplat} texels/点 (${bytesPerSplat} B/点, 共 ${shMiB.toFixed(1)} MiB)`,
  };
}

function buildSplatVertexShader(degree) {
  const hasSh = degree > 0;
  const restPerCh = (degree + 1) * (degree + 1) - 1;
  const texelsPerSplat = hasSh ? Math.ceil((restPerCh * 3) / 8) : 0;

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
    const comp = ["x", "y", "z", "w"];
    const totalPairs = Math.ceil((restPerCh * 3) / 2);
    const texFetchLines = [];
    for (let t = 0; t < texelsPerSplat; t++) {
      texFetchLines.push(`  int ti${t} = base + ${t};\n  uvec4 ut${t} = texelFetch(uShData, ivec2(ti${t} % uShWidth, ti${t} / uShWidth), 0);`);
      for (let p = 0; p < 4 && t * 4 + p < totalPairs; p++) {
        texFetchLines.push(`  vec2 h${t * 4 + p} = unpackHalf2x16(ut${t}.${comp[p]});`);
      }
    }
    const accumLines = [];
    for (let k = 0; k < restPerCh; k++) {
      const fR = k;
      const fG = restPerCh + k;
      const fB = restPerCh * 2 + k;
      accumLines.push(
        `  acc += vec3(h${fR >> 1}.${(fR & 1) === 0 ? "x" : "y"}, h${fG >> 1}.${(fG & 1) === 0 ? "x" : "y"}, h${fB >> 1}.${(fB & 1) === 0 ? "x" : "y"}) * b[${k}];`
      );
    }
    shBlock = `
uniform highp usampler2D uShData;
uniform int uShWidth;
uniform int uShConvention; // 0 = e3nn (PanSplat), 1 = standard 3DGS (COLMAP)
uniform vec3 uCamPosWorld;
vec3 evalSh(int splatIdx, vec3 dirRaw) {
  vec3 dir = uShConvention == 1 ? vec3(-dirRaw.y, dirRaw.z, -dirRaw.x) : dirRaw;
  int base = splatIdx * ${texelsPerSplat};
  float x = dir.x, y = dir.y, z = dir.z;
  ${degree >= 2 ? "float xx = x * x, yy = y * y, zz = z * z;" : ""}
  float b[${restPerCh}];
  b[0] = 0.488602512 * x;
  b[1] = 0.488602512 * y;
  b[2] = 0.488602512 * z;${deg2}${deg3}${deg4}
${texFetchLines.join("\n")}
  vec3 acc = vec3(0.0);
${accumLines.join("\n")}
  return acc;
}`;
  }

  return `precision highp float;
in vec2 aCorner;
in float aIndex;
uniform highp usampler2D uData;
uniform int uDataWidth;
uniform vec4 uW[3];
uniform mat4 uProj;
uniform vec2 uRes;
uniform float uFocal, uNear;
uniform int uOrtho;
uniform vec3 uClipMin, uClipMax;
uniform int uClipActive;
uniform vec3 uOffset;
uniform float uOpacity;
uniform int uAnimMode; // 0=none, 1=wave, 2=gather, 3=stagger
uniform float uMorph;
uniform vec3 uModelCenter;
uniform float uModelSpan;
out vec2 vLocal;
flat out vec4 vColor;
flat out float vPointMix;
bool finite1(float x) { return !isnan(x) && !isinf(x); }
void rejectSplat() { gl_Position = vec4(2., 2., 0., 1.); vLocal = vec2(0.); vColor = vec4(0.); vPointMix = 0.; }
mat3 decodeCov(uint qword, vec3 logScale) {
  uint largest = qword & 3u;
  int s0 = int((qword >> 2u) & 0x3ffu); if (s0 >= 512) s0 -= 1024;
  int s1 = int((qword >> 12u) & 0x3ffu); if (s1 >= 512) s1 -= 1024;
  int s2 = int((qword >> 22u) & 0x3ffu); if (s2 >= 512) s2 -= 1024;
  float v0 = float(s0) * (0.70710678118 / 511.0);
  float v1 = float(s1) * (0.70710678118 / 511.0);
  float v2 = float(s2) * (0.70710678118 / 511.0);
  float vw = sqrt(max(0.0, 1.0 - v0 * v0 - v1 * v1 - v2 * v2));
  float q0 = largest == 0u ? vw : v0;
  float q1 = largest == 1u ? vw : (largest == 0u ? v0 : v1);
  float q2 = largest == 2u ? vw : (largest <= 1u ? v1 : v2);
  float q3 = largest == 3u ? vw : v2;
  float r00 = 1.0 - 2.0 * (q2 * q2 + q3 * q3), r01 = 2.0 * (q1 * q2 - q0 * q3), r02 = 2.0 * (q1 * q3 + q0 * q2);
  float r10 = -(2.0 * (q1 * q2 + q0 * q3)), r11 = -(1.0 - 2.0 * (q1 * q1 + q3 * q3)), r12 = -(2.0 * (q2 * q3 - q0 * q1));
  float r20 = -(2.0 * (q1 * q3 - q0 * q2)), r21 = -(2.0 * (q2 * q3 + q0 * q1)), r22 = -(1.0 - 2.0 * (q1 * q1 + q2 * q2));
  vec3 sc = exp(2.0 * clamp(logScale, vec3(-20.0), vec3(10.0)));
  return mat3(
    r00 * r00 * sc.x + r01 * r01 * sc.y + r02 * r02 * sc.z,
    r00 * r10 * sc.x + r01 * r11 * sc.y + r02 * r12 * sc.z,
    r00 * r20 * sc.x + r01 * r21 * sc.y + r02 * r22 * sc.z,
    r00 * r10 * sc.x + r01 * r11 * sc.y + r02 * r12 * sc.z,
    r10 * r10 * sc.x + r11 * r11 * sc.y + r12 * r12 * sc.z,
    r10 * r20 * sc.x + r11 * r21 * sc.y + r12 * r22 * sc.z,
    r00 * r20 * sc.x + r01 * r21 * sc.y + r02 * r22 * sc.z,
    r10 * r20 * sc.x + r11 * r21 * sc.y + r12 * r22 * sc.z,
    r20 * r20 * sc.x + r21 * r21 * sc.y + r22 * r22 * sc.z
  );
}${shBlock}
void main() {
  int idx = int(aIndex + 0.5);
  int base = idx * 2;
  ivec2 uv = ivec2(base % uDataWidth, base / uDataWidth);
  uvec4 t0 = texelFetch(uData, uv, 0);
  uvec4 t1 = texelFetch(uData, uv + ivec2(1, 0), 0);
  vec3 aPos = uintBitsToFloat(t0.xyz) + uOffset;
  if (uClipActive == 1 && (any(lessThan(aPos, uClipMin)) || any(greaterThan(aPos, uClipMax)))) {
    rejectSplat(); return;
  }
  vec2 lsXY = unpackHalf2x16(t1.x);
  vec2 lsZr = unpackHalf2x16(t1.y);
  vec2 dcGB = unpackHalf2x16(t1.z);
  vec2 alSh = unpackHalf2x16(t1.w);
  vec4 aColor = vec4(lsZr.y, dcGB.x, dcGB.y, alSh.x);

  float animK = 1.0;
  float animAlpha = 1.0;
  float pointMix = 0.0;
  float waveGlow = 0.0;
  float pointRadius = 2.4;
  if (uAnimMode > 0 && uMorph < 0.999) {
    float h = fract(sin(float(idx) * 12.9898 + 78.233) * 43758.5453);
    if (uAnimMode == 1) {
      float normH = clamp((aPos.z - (uModelCenter.z + uOffset.z - uModelSpan * 0.45)) / max(1e-4, uModelSpan * 0.9), 0.0, 1.0);
      float waveHead = uMorph * 1.35 - 0.15;
      animK = 1.0 - smoothstep(waveHead - 0.16, waveHead + 0.04, normH);
      float wd = (normH - waveHead) / 0.055;
      waveGlow = exp(-wd * wd) * (1.0 - step(0.995, uMorph));
      pointMix = 1.0 - animK;
      pointRadius = 0.85;
    } else if (uAnimMode == 2) {
      vec3 hDir = normalize(vec3(fract(h * 13.7) - 0.5, fract(h * 29.3) - 0.5, fract(h * 53.1) - 0.5) + vec3(1e-4));
      animK = smoothstep(h * 0.42, 0.56 + h * 0.44, uMorph);
      float rem = max(0.0, 1.0 - animK);
      float moveEase = 1.0 - rem * rem * sqrt(rem);
      aPos += hDir * (uModelSpan * 0.18 * (1.0 - moveEase));
      pointMix = 1.0 - animK;
      pointRadius = 0.75;
    } else if (uAnimMode == 3) {
      float isScaffold = step(h, 0.12);
      float ks = smoothstep(h * 0.72, h * 0.72 + 0.28, uMorph);
      animAlpha = max(isScaffold, ks);
      if (animAlpha < 0.01) { rejectSplat(); return; }
      animK = smoothstep(0.2, 1.0, ks);
      pointMix = 1.0 - animK;
      pointRadius = 0.8;
    }
  }

  vec4 p = vec4(aPos, 1.0);
  vec3 t = vec3(dot(uW[0], p), dot(uW[1], p), dot(uW[2], p));
  if (!finite1(t.z) || t.z <= uNear || aColor.a * animAlpha < 1.0 / 255.0) { rejectSplat(); return; }
  vec4 clipCenter = uProj * vec4(t.x, -t.y, -t.z, 1.0);
  if (clipCenter.w <= 0.0 || abs(clipCenter.z) > clipCenter.w) { rejectSplat(); return; }
  float ndcZ = clipCenter.z / clipCenter.w;

  vec2 center;
  vec3 jx;
  vec3 jy;
  if (uOrtho == 1) {
    center = 0.5 * uRes + uFocal * t.xy;
    jx = uFocal * uW[0].xyz;
    jy = uFocal * uW[1].xyz;
  } else {
    center = 0.5 * uRes + uFocal * t.xy / t.z;
    vec2 limit = 1.3 * 0.5 * uRes / uFocal;
    vec2 ratio = clamp(t.xy / t.z, -limit, limit);
    jx = (uFocal / t.z) * (uW[0].xyz - ratio.x * uW[2].xyz);
    jy = (uFocal / t.z) * (uW[1].xyz - ratio.y * uW[2].xyz);
  }
  mat3 sigma = decodeCov(t0.w, vec3(lsXY.x, lsXY.y, lsZr.x));
  float a = dot(jx, sigma * jx) + 0.3;
  float b = dot(jx, sigma * jy);
  float c = dot(jy, sigma * jy) + 0.3;
  if (!finite1(a) || !finite1(b) || !finite1(c) || a <= 0.0 || c <= 0.0) { rejectSplat(); return; }
  aColor.a *= animAlpha;
  if (aColor.a < 1.0 / 255.0) { rejectSplat(); return; }

  float s = max(max(a, c), abs(b));
  float an = a / s, bn = b / s, cn = c / s;
  float ln = 0.5 * (an + cn + length(vec2(an - cn, 2.0 * bn)));
  float l1 = max(0.3, s * ln);
  float l2 = max(0.3, s * max(0.0, an * cn - bn * bn) / ln);
  vec2 e = abs(bn) > 1e-6 ? normalize(vec2(bn, ln - an)) : (an >= cn ? vec2(1.0, 0.0) : vec2(0.0, 1.0));
  vec2 axis1 = e * sqrt(l1);
  vec2 axis2 = vec2(-e.y, e.x) * sqrt(l2);
  if (pointMix > 0.001) {
    axis1 = mix(axis1, vec2(pointRadius, 0.0), pointMix);
    axis2 = mix(axis2, vec2(0.0, pointRadius), pointMix);
  }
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
  vPointMix = pointMix;
  ${hasSh ? "if (alSh.y > 0.5) { vec3 dirW = normalize(aPos - uCamPosWorld); aColor.rgb += evalSh(idx, vec3(dirW.x, -dirW.z, dirW.y)) * animK; }" : ""}
  aColor.rgb = max(vec3(0.0), aColor.rgb) + vec3(0.12, 0.72, 0.72) * waveGlow;
  vColor = vec4(clamp(aColor.rgb, 0.0, 1.0), aColor.a * uOpacity);
  vec2 pixel = center + axis1 * vLocal.x + axis2 * vLocal.y;
  gl_Position = vec4(2.0 * pixel.x / uRes.x - 1.0, 1.0 - 2.0 * pixel.y / uRes.y, ndcZ, 1.0);
}`;
}

const SPLAT_FS = `precision highp float;
in vec2 vLocal;
flat in vec4 vColor;
flat in float vPointMix;
out vec4 outColor;
void main() {
  float r2 = dot(vLocal, vLocal);
  if (r2 > 9.0) discard;
  float decay = mix(-0.5 * r2, -1.35 * r2, vPointMix);
  float alpha = min(0.99, vColor.a * exp(decay));
  if (alpha < 1.0 / 255.0) discard;
  outColor = vec4(vColor.rgb * alpha, alpha);
}`;

// ---------------- Web Worker + Main-Thread Radix Sorter (16-bit fast + 32-bit exact) ----------------

const SORT_WORKER_CODE = `
let xyz = null;
let order = null, scratch = null, keys = null, bins = new Int32Array(256);
const fbuf = new ArrayBuffer(4);
const f32 = new Float32Array(fbuf);
const u32 = new Uint32Array(fbuf);

self.onmessage = e => {
  const msg = e.data;
  if (msg.type === 'data') {
    xyz = new Float32Array(msg.xyz);
    const n = xyz.length / 3;
    order = new Uint32Array(n);
    scratch = new Uint32Array(n);
    keys = new Uint32Array(n);
    return;
  }
  if (msg.type === 'sort' && xyz) {
    const { w8, w9, w10, w11, near, bits, gen } = msg;
    const use16 = bits === 16;
    const n = xyz.length / 3;
    let count = 0;
    for (let i = 0; i < n; i++) {
      const b = i * 3;
      const z = w8 * xyz[b] + w9 * xyz[b + 1] + w10 * xyz[b + 2] + w11;
      if (!Number.isFinite(z) || z <= near) continue;
      f32[0] = z;
      const k = (~u32[0]) >>> 0;
      keys[i] = use16 ? (k >>> 16) : k;
      order[count++] = i;
    }
    let src = order, dst = scratch;
    const maxShift = use16 ? 16 : 32;
    for (let shift = 0; shift < maxShift; shift += 8) {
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
    const out = new Float32Array(count);
    for (let i = 0; i < count; i++) out[i] = src[i];
    self.postMessage({ gen, bits: use16 ? 16 : 32, out }, [out.buffer]);
  }
};
`;

function syncSortXyz(xyz, n, w8, w9, w10, w11, near, bits, buf) {
  if (!buf.order || buf.order.length < n) {
    buf.order = new Uint32Array(n);
    buf.scratch = new Uint32Array(n);
    buf.keys = new Uint32Array(n);
    buf.bins = new Int32Array(256);
    buf.fbuf = new ArrayBuffer(4);
    buf.f32 = new Float32Array(buf.fbuf);
    buf.u32 = new Uint32Array(buf.fbuf);
  }
  const use16 = bits === 16;
  const { order, scratch, keys, bins, f32, u32 } = buf;
  let count = 0;
  for (let i = 0; i < n; i++) {
    const b = i * 3;
    const z = w8 * xyz[b] + w9 * xyz[b + 1] + w10 * xyz[b + 2] + w11;
    if (!Number.isFinite(z) || z <= near) continue;
    f32[0] = z;
    const k = (~u32[0]) >>> 0;
    keys[i] = use16 ? (k >>> 16) : k;
    order[count++] = i;
  }
  let src = order, dst = scratch;
  const maxShift = use16 ? 16 : 32;
  for (let shift = 0; shift < maxShift; shift += 8) {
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
  if (!buf.floats || buf.floats.length < n) buf.floats = new Float32Array(n);
  for (let i = 0; i < count; i++) buf.floats[i] = src[i];
  return count;
}

// ---------------- Unified Global Multi-3DGS Compositor ----------------

export class GlobalSplatCompositor {
  constructor(scene, renderer, onNeedRender) {
    this.scene = scene;
    this.renderer = renderer;
    this.onNeedRender = onNeedRender;
    this.entries = []; // { part, parsed, object }
    this.shConvention = 1; // 0 = e3nn (PanSplat), 1 = standard 3DGS (COLMAP)
    this.clipActive = false;
    this.clipMin = new THREE.Vector3(-1e6, -1e6, -1e6);
    this.clipMax = new THREE.Vector3(1e6, 1e6, 1e6);

    // Entrance animation state: "gather" (default), "wave", "stagger", "none"
    this.animMode = "gather";
    this.animDurationMs = 4500;
    this.animPhase = "idle"; // "idle" | "pending" | "warmup" | "active"
    this.animWarmup = 0;
    this.animProgress = 1.0;
    this.animLastMs = 0;
    this.animMorph = 1.0;
    this.modelCenter = new THREE.Vector3();
    this.modelSpan = 2.0;

    this.mesh = null;
    this.geom = null;
    this.mat = null;
    this.dataTex = null;
    this.shTex = null;
    this.indexAttr = null;
    this.worldXyz = null;
    this.totalCount = 0;
    this.activeDegree = 0;
    this.structureDirty = false;
    this.sortBuf = {};
    this.lastW2c = new Float32Array(12);
    this.lastSortBits = 32;
    this.lastSortAt = 0;
    this.hasSorted = false;
    this.singleEntry = null;
    this.singleBasePosition = new THREE.Vector3();
    this.drawSize = new THREE.Vector2();
    this.workerGen = 0;
    this.workerBusy = false;
    this.pendingSort = null;
    this.stats = {
      rebuilds: 0, sorts: 0, syncSorts: 0,
      rebuildMsTotal: 0, lastRebuildMs: 0, syncSortMsTotal: 0,
    };
    this.worker = null;
    try {
      const blob = new Blob([SORT_WORKER_CODE], { type: "application/javascript" });
      this.worker = new Worker(URL.createObjectURL(blob));
      this.worker.onmessage = e => {
        this.workerBusy = false;
        if (e.data.gen === this.workerGen && this.indexAttr && this.geom) {
          const out = e.data.out instanceof Float32Array ? e.data.out : new Float32Array(e.data.out);
          if (out.length <= this.indexAttr.array.length) {
            this.indexAttr.array.set(out);
            this.geom.instanceCount = out.length;
            this.indexAttr.needsUpdate = true;
            this.lastSortBits = e.data.bits || 32;
            this.onNeedRender();
          }
        }
        if (this.pendingSort && this.pendingSort.gen === this.workerGen) {
          const next = this.pendingSort;
          this.pendingSort = null;
          this.workerBusy = true;
          this.lastSortAt = performance.now();
          this.worker.postMessage({ type: "sort", ...next });
        }
      };
    } catch {
      this.worker = null;
    }
  }

  _animModeInt() {
    if (this.animMode === "wave") return 1;
    if (this.animMode === "gather") return 2;
    if (this.animMode === "stagger") return 3;
    return 0;
  }

  setAnimMode(mode) {
    this.animMode = ["wave", "gather", "stagger", "none"].includes(mode) ? mode : "gather";
    if (this.animMode === "none") {
      this.finishAnimation();
    } else if (this.entries.length > 0) {
      this.startAnimation();
    }
  }

  startAnimation() {
    const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    if (this.animMode === "none" || reduced) {
      this.animPhase = "idle";
      this.animWarmup = 0;
      this.animProgress = 1.0;
      this.animMorph = 1.0;
    } else {
      // Wait for GPU texture upload, shader compile, and initial presentation frames before ticking
      this.animPhase = "pending";
      this.animWarmup = 3;
      this.animProgress = 0.0;
      this.animLastMs = 0;
      this.animMorph = 0.0;
    }
    this.onNeedRender();
  }

  finishAnimation() {
    this.animPhase = "idle";
    this.animWarmup = 0;
    this.animProgress = 1.0;
    this.animMorph = 1.0;
    this.onNeedRender();
  }

  isAnimating() {
    return this.animPhase !== "idle" && this.animMorph < 1.0 && this.totalCount > 0;
  }

  createProxyGroup(parsed) {
    const { data, count } = parsed;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < count; i++) {
      const b = i * 14;
      const px = data[b], py = data[b + 1], pz = data[b + 2];
      const rad = Math.min(2.0, 3 * Math.exp(Math.max(data[b + 7], data[b + 8], data[b + 9])));
      if (px - rad < minX) minX = px - rad; if (px + rad > maxX) maxX = px + rad;
      if (py - rad < minY) minY = py - rad; if (py + rad > maxY) maxY = py + rad;
      if (pz - rad < minZ) minZ = pz - rad; if (pz + rad > maxZ) maxZ = pz + rad;
    }
    // Invisible bounding proxy mesh in modelRoot so Three.js Box3, Explode, and Move Mode work uniformly
    const proxyGeom = new THREE.BufferGeometry();
    proxyGeom.setAttribute("position", new THREE.BufferAttribute(new Float32Array([minX, minY, minZ, maxX, maxY, maxZ]), 3));
    proxyGeom.boundingBox = new THREE.Box3(new THREE.Vector3(minX, minY, minZ), new THREE.Vector3(maxX, maxY, maxZ));
    proxyGeom.boundingSphere = new THREE.Sphere();
    proxyGeom.boundingBox.getBoundingSphere(proxyGeom.boundingSphere);
    const proxyMat = new THREE.MeshBasicMaterial({ visible: false });
    const proxyMesh = new THREE.Mesh(proxyGeom, proxyMat);
    // 与合成器一致的 Z-up 映射：(x, y, z) → (x, z, -y)
    proxyMesh.rotation.x = -Math.PI / 2;
    proxyMesh.userData.isGaussianSplat = true;
    proxyMesh.userData.splatCount = count;
    proxyMesh.userData.maxShDegree = parsed.shDegree;
    proxyMesh.userData.shDegree = parsed.shDegree;

    const wrapper = new THREE.Group();
    wrapper.add(proxyMesh);
    wrapper.userData.isGaussianSplat = true;
    wrapper.userData.splatCount = count;
    wrapper.userData.maxShDegree = parsed.shDegree;
    wrapper.userData.shDegree = parsed.shDegree;
    wrapper.userData.initialW2c = parsed.initialW2c;
    wrapper.userData.initialFov = parsed.fov;
    wrapper.userData.parsedSplat = parsed;
    return wrapper;
  }

  syncParts(parts, selectedPart) {
    this.entries = parts.filter(p => p.isSplat).map(p => ({
      part: p,
      parsed: p.object.userData.parsedSplat,
      selected: p === selectedPart,
    }));
    this.structureDirty = true;
    this.hasSorted = false;
  }

  markDirty() {
    this.structureDirty = true;
    this.hasSorted = false;
  }

  // Single-part transforms and opacity are applied with uniforms, so pointer events
  // do not trigger a full GPU texture rebuild. Multiple visible parts still need one.
  markTransformDirty() {
    if (this._visibleEntryCount() > 1) {
      this.structureDirty = true;
      this.hasSorted = false;
    }
  }

  markOpacityDirty() {
    if (this._visibleEntryCount() > 1) this.structureDirty = true;
  }

  _visibleEntryCount() {
    let count = 0;
    for (const entry of this.entries) if (entry.part.object.visible) count += 1;
    return count;
  }

  _rebuildGpuBuffer() {
    const rebuildStart = performance.now();
    const finishRebuild = () => {
      this.stats.lastRebuildMs = performance.now() - rebuildStart;
      this.stats.rebuildMsTotal += this.stats.lastRebuildMs;
    };
    this.structureDirty = false;
    this.stats.rebuilds += 1;
    this.workerGen += 1;
    this.pendingSort = null;
    this.lastSortBits = 0;
    const visibleEntries = this.entries.filter(e => e.part.object.visible);
    if (!visibleEntries.length) {
      if (this.mesh) this.mesh.visible = false;
      this.totalCount = 0;
      this.singleEntry = null;
      finishRebuild();
      return;
    }
    const singleEntry = visibleEntries.length === 1 ? visibleEntries[0] : null;

    let total = 0;
    let maxDeg = 0;
    for (const e of visibleEntries) {
      total += e.parsed.count;
      maxDeg = Math.max(maxDeg, e.part.shDegree || 0);
    }

    const maxTex = Math.min(8192, this.renderer.capabilities.maxTextureSize || 2048);
    const texW = Math.max(2, Math.floor(Math.min(maxTex, total * 2) / 2) * 2);
    const texH = Math.ceil((total * 2) / texW);
    const texels = new Uint32Array(texW * texH * 4);
    const xyz = new Float32Array(total * 3);

    const restPerCh = (maxDeg + 1) * (maxDeg + 1) - 1;
    const texelsPerSplat = maxDeg > 0 ? Math.ceil((restPerCh * 3) / 8) : 0;
    const shW = maxDeg > 0 ? maxTex : 1;
    const shH = maxDeg > 0 ? Math.ceil((total * texelsPerSplat) / shW) : 1;
    const shBuf = maxDeg > 0 ? new Uint32Array(shW * shH * 4) : new Uint32Array(4);
    const tmpSh = maxDeg > 0 ? new Float32Array(texelsPerSplat * 8) : null;

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let cursor = 0;
    for (const entry of visibleEntries) {
      const { part, parsed } = entry;
      const { data, shRest, count, shDegree: partMaxDeg } = parsed;
      const partDeg = part.shDegree || 0;
      const partMaxRest = (partMaxDeg + 1) * (partMaxDeg + 1) - 1;
      const partActiveRest = (partDeg + 1) * (partDeg + 1) - 1;
      part.object.updateWorldMatrix(true, true);
      const offset = part.object.position;
      const opScale = part.opacity;
      const hasShFlag = partDeg > 0 && shRest ? 1.0 : 0.0;

      for (let i = 0; i < count; i++) {
        const b = i * 14;
        const gIdx = cursor + i;
        const d = gIdx * 8;
        // 3DGS 原始坐标 → Z-up 世界：display = (x, z, -y)
        const wx = data[b] + offset.x;
        const wy = data[b + 2] + offset.y;
        const wz = -data[b + 1] + offset.z;
        xyz[gIdx * 3] = wx;
        xyz[gIdx * 3 + 1] = wy;
        xyz[gIdx * 3 + 2] = wz;
        if (wx < minX) minX = wx; if (wx > maxX) maxX = wx;
        if (wy < minY) minY = wy; if (wy > maxY) maxY = wy;
        if (wz < minZ) minZ = wz; if (wz > maxZ) maxZ = wz;

        texels[d] = floatToBits(wx);
        texels[d + 1] = floatToBits(wy);
        texels[d + 2] = floatToBits(wz);
        // 着色器 decodeCov 内置了 R_x(180°) 的旧坐标映射翻转；Z-up 位置映射换成了
        // M = R_x(-90°) 后，四元数需要左乘 D·M = R_x(90°) 才能让椭球朝向与位置一致，
        // 否则各向异性高斯的旋转错乱，画面会发糊。
        {
          const rq = Math.SQRT1_2;
          const qw0 = data[b + 10], qx0 = data[b + 11], qy0 = data[b + 12], qz0 = data[b + 13];
          texels[d + 3] = packQuat32(
            rq * (qw0 - qx0),
            rq * (qw0 + qx0),
            rq * (qy0 - qz0),
            rq * (qy0 + qz0),
          );
        }
        texels[d + 4] = packHalf2(data[b + 7], data[b + 8]);
        texels[d + 5] = packHalf2(data[b + 9], 0.5 + SH_C0 * data[b + 3]);
        texels[d + 6] = packHalf2(0.5 + SH_C0 * data[b + 4], 0.5 + SH_C0 * data[b + 5]);
        texels[d + 7] = packHalf2((1 / (1 + Math.exp(-data[b + 6]))) * (singleEntry ? 1 : opScale), hasShFlag);

        if (hasShFlag > 0.5) {
          tmpSh.fill(0);
          const srcBase = i * partMaxRest * 3;
          for (let ch = 0; ch < 3; ch++) {
            const chSrc = srcBase + ch * partMaxRest;
            const chDst = ch * restPerCh;
            for (let k = 0; k < partActiveRest; k++) {
              tmpSh[chDst + k] = shRest[chSrc + k];
            }
          }
          const dstU32 = gIdx * texelsPerSplat * 4;
          for (let p = 0; p < texelsPerSplat * 4; p++) {
            shBuf[dstU32 + p] = packHalf2(tmpSh[p * 2], tmpSh[p * 2 + 1]);
          }
        }
      }
      cursor += count;
    }

    if (Number.isFinite(minX)) {
      this.modelCenter.set((minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5);
      this.modelSpan = Math.max(0.1, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ));
    }

    this.singleEntry = singleEntry;
    if (singleEntry) this.singleBasePosition.copy(singleEntry.part.object.position);

    if (this.dataTex) this.dataTex.dispose();
    this.dataTex = new THREE.DataTexture(texels, texW, texH, THREE.RGBAIntegerFormat, THREE.UnsignedIntType);
    this.dataTex.internalFormat = "RGBA32UI";
    this.dataTex.minFilter = THREE.NearestFilter;
    this.dataTex.magFilter = THREE.NearestFilter;
    this.dataTex.generateMipmaps = false;
    this.dataTex.needsUpdate = true;

    if (this.shTex) this.shTex.dispose();
    this.shTex = new THREE.DataTexture(shBuf, shW, shH, THREE.RGBAIntegerFormat, THREE.UnsignedIntType);
    this.shTex.internalFormat = "RGBA32UI";
    this.shTex.minFilter = THREE.NearestFilter;
    this.shTex.magFilter = THREE.NearestFilter;
    this.shTex.generateMipmaps = false;
    this.shTex.needsUpdate = true;

    const orderFloats = new Float32Array(total);
    for (let i = 0; i < total; i++) orderFloats[i] = i;

    if (!this.geom) {
      this.geom = new THREE.InstancedBufferGeometry();
      this.geom.setAttribute("aCorner", new THREE.BufferAttribute(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), 2));
      this.geom.setIndex([0, 1, 2, 2, 1, 3]);
    }
    this.indexAttr = new THREE.InstancedBufferAttribute(orderFloats, 1);
    this.indexAttr.setUsage(THREE.DynamicDrawUsage);
    this.geom.setAttribute("aIndex", this.indexAttr);
    this.geom.instanceCount = total;

    if (!this.mat || this.activeDegree !== maxDeg) {
      if (this.mat) this.mat.dispose();
      const uniforms = {
        uData: { value: this.dataTex },
        uDataWidth: { value: texW },
        uW: { value: [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()] },
        uProj: { value: new THREE.Matrix4() },
        uRes: { value: new THREE.Vector2(800, 600) },
        uFocal: { value: 600 },
        uNear: { value: 0.01 },
        uOrtho: { value: 0 },
        uClipActive: { value: this.clipActive ? 1 : 0 },
        uClipMin: { value: this.clipMin.clone() },
        uClipMax: { value: this.clipMax.clone() },
        uOffset: { value: new THREE.Vector3() },
        uOpacity: { value: 1 },
        uAnimMode: { value: this._animModeInt() },
        uMorph: { value: this.animMorph },
        uModelCenter: { value: this.modelCenter.clone() },
        uModelSpan: { value: this.modelSpan },
      };
      if (maxDeg > 0) {
        uniforms.uShData = { value: this.shTex };
        uniforms.uShWidth = { value: shW };
        uniforms.uShConvention = { value: this.shConvention };
        uniforms.uCamPosWorld = { value: new THREE.Vector3() };
      }
      this.mat = new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3,
        vertexShader: buildSplatVertexShader(maxDeg),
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
      this.activeDegree = maxDeg;
    } else {
      this.mat.uniforms.uData.value = this.dataTex;
      this.mat.uniforms.uDataWidth.value = texW;
      this.mat.uniforms.uModelCenter.value.copy(this.modelCenter);
      this.mat.uniforms.uModelSpan.value = this.modelSpan;
      if (this.mat.uniforms.uShData) {
        this.mat.uniforms.uShData.value = this.shTex;
        this.mat.uniforms.uShWidth.value = shW;
        if (this.mat.uniforms.uShConvention) this.mat.uniforms.uShConvention.value = this.shConvention;
      }
    }

    if (!this.mesh) {
      this.mesh = new THREE.Mesh(this.geom, this.mat);
      this.mesh.frustumCulled = false;
      this.mesh.renderOrder = 10;
      this.scene.add(this.mesh);
    } else {
      this.mesh.material = this.mat;
    }
    this.mesh.visible = true;
    this.worldXyz = xyz;
    this.totalCount = total;
    if (this.worker) {
      const copy = new Float32Array(xyz);
      this.worker.postMessage({ type: "data", xyz: copy.buffer }, [copy.buffer]);
    }
    finishRebuild();
  }

  prepareFrame(cam, isInteracting = false) {
    if (this.structureDirty) this._rebuildGpuBuffer();
    if (!this.mesh || !this.mesh.visible || this.totalCount === 0) return;

    if (this.animPhase === "pending") {
      this.animMorph = 0.0;
      this.animProgress = 0.0;
      this.animPhase = "warmup";
    } else if (this.animPhase === "warmup") {
      this.animMorph = 0.0;
      this.animProgress = 0.0;
      if (--this.animWarmup <= 0) {
        this.animLastMs = performance.now();
        this.animPhase = "active";
      }
    } else if (this.animPhase === "active" && this.animMorph < 1.0) {
      const nowAnim = performance.now();
      const dt = Math.min(120, Math.max(0, nowAnim - (this.animLastMs || nowAnim)));
      this.animLastMs = nowAnim;
      this.animProgress = Math.min(1.0, this.animProgress + dt / this.animDurationMs);
      this.animMorph = this.animProgress;
      if (this.animProgress >= 1.0) {
        this.animMorph = 1.0;
        this.animPhase = "idle";
      }
    }

    cam.updateMatrixWorld();
    const e = cam.matrixWorldInverse.elements;
    const w2c = [
      e[0], e[4], e[8], e[12],
      -e[1], -e[5], -e[9], -e[13],
      -e[2], -e[6], -e[10], -e[14],
    ];
    let changed = !this.hasSorted;
    if (!changed) {
      for (let i = 0; i < 12; i++) {
        if (Math.abs(w2c[i] - this.lastW2c[i]) > 1e-5) { changed = true; break; }
      }
    }

    // Never drop splats during interaction: use fast 2-pass 16-bit distance sort + 16ms throttle
    // for >100k splat scenes while orbiting, then run a full 32-bit exact sort once settled.
    const desiredBits = (isInteracting && this.totalCount > 100000) ? 16 : 32;
    const needSettleExact = !isInteracting && this.lastSortBits !== 32;
    const now = performance.now();
    const throttled = isInteracting && this.hasSorted && (now - this.lastSortAt < 45);

    if ((changed || needSettleExact) && !throttled) {
      this.lastW2c.set(w2c);
      const nearClip = Math.max(1e-4, cam.near);
      if (!this.hasSorted || !this.worker || this.totalCount <= 35000) {
        this.hasSorted = true;
        this.lastSortBits = 32;
        this.lastSortAt = now;
        this.stats.syncSorts += 1;
        const sortStart = performance.now();
        const visibleCount = syncSortXyz(
          this.worldXyz, this.totalCount,
          w2c[8], w2c[9], w2c[10], w2c[11], nearClip, 32, this.sortBuf,
        );
        this.stats.syncSortMsTotal += performance.now() - sortStart;
        this.indexAttr.array.set(this.sortBuf.floats.subarray(0, visibleCount));
        this.geom.instanceCount = visibleCount;
        this.indexAttr.needsUpdate = true;
      } else {
        const job = {
          w8: w2c[8], w9: w2c[9], w10: w2c[10], w11: w2c[11],
          near: nearClip, bits: desiredBits, gen: this.workerGen,
        };
        if (this.workerBusy) {
          this.pendingSort = job;
        } else {
          this.workerBusy = true;
          this.lastSortAt = now;
          this.stats.sorts += 1;
          this.worker.postMessage({ type: "sort", ...job });
        }
      }
    }

    const drawSize = this.drawSize;
    this.renderer.getDrawingBufferSize(drawSize);
    this.mat.uniforms.uRes.value.copy(drawSize);
    this.mat.uniforms.uProj.value.copy(cam.projectionMatrix);
    this.mat.uniforms.uOrtho.value = cam.isOrthographicCamera ? 1 : 0;
    this.mat.uniforms.uFocal.value = cam.isOrthographicCamera
      ? drawSize.y / Math.max(1e-4, (cam.top - cam.bottom) / cam.zoom)
      : drawSize.y * 0.5 / Math.tan(THREE.MathUtils.degToRad(cam.fov) * 0.5);
    this.mat.uniforms.uNear.value = Math.max(1e-4, cam.near);
    this.mat.uniforms.uW.value[0].set(w2c[0], w2c[1], w2c[2], w2c[3]);
    this.mat.uniforms.uW.value[1].set(w2c[4], w2c[5], w2c[6], w2c[7]);
    this.mat.uniforms.uW.value[2].set(w2c[8], w2c[9], w2c[10], w2c[11]);
    this.mat.uniforms.uClipActive.value = this.clipActive ? 1 : 0;
    this.mat.uniforms.uClipMin.value.copy(this.clipMin);
    this.mat.uniforms.uClipMax.value.copy(this.clipMax);
    if (this.singleEntry) {
      const position = this.singleEntry.part.object.position;
      this.mat.uniforms.uOffset.value.set(
        position.x - this.singleBasePosition.x,
        position.y - this.singleBasePosition.y,
        position.z - this.singleBasePosition.z,
      );
      this.mat.uniforms.uOpacity.value = this.singleEntry.part.opacity;
    } else {
      this.mat.uniforms.uOffset.value.set(0, 0, 0);
      this.mat.uniforms.uOpacity.value = 1;
    }
    this.mat.uniforms.uAnimMode.value = this._animModeInt();
    this.mat.uniforms.uMorph.value = this.animMorph;
    this.mat.uniforms.uModelCenter.value.copy(this.modelCenter);
    this.mat.uniforms.uModelSpan.value = this.modelSpan;
    if (this.mat.uniforms.uCamPosWorld) {
      this.mat.uniforms.uCamPosWorld.value.copy(cam.position);
      this.mat.uniforms.uShConvention.value = this.shConvention;
    }
  }
}
