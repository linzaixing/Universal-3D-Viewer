/** Browser-native gzip / deflate-raw / zlib decompression + ZIP reader (zero external deps). */

async function streamDecompress(format, bytes) {
  if (typeof DecompressionStream === "undefined") {
    throw new Error(`当前浏览器不支持原生 ${format} 解压`);
  }
  const ds = new DecompressionStream(format);
  const writer = ds.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const ab = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(ab);
}

export async function gunzip(bytes) {
  return streamDecompress("gzip", bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
}

export async function inflateRaw(bytes) {
  return streamDecompress("deflate-raw", bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
}

export async function inflateZlib(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  try {
    return await streamDecompress("deflate", u8);
  } catch {
    // Strip 2-byte zlib header + 4-byte adler32 trailer if browser only implements deflate-raw
    if (u8.length > 6) {
      return streamDecompress("deflate-raw", u8.subarray(2, u8.length - 4));
    }
    throw new Error("Zlib 解压失败");
  }
}

export async function unzipEntries(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder("utf-8");

  // Locate End of Central Directory (PK\x05\x06) scanning backwards from tail
  let eocd = -1;
  const minPos = Math.max(0, bytes.length - 65558);
  for (let i = bytes.length - 22; i >= minPos; i--) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
      eocd = i;
      break;
    }
  }
  const files = new Map();
  if (eocd >= 0) {
    const totalEntries = dv.getUint16(eocd + 10, true);
    let cdOffset = dv.getUint32(eocd + 16, true);
    for (let i = 0; i < totalEntries && cdOffset + 46 <= bytes.length; i++) {
      if (dv.getUint32(cdOffset, true) !== 0x02014b50) break;
      const method = dv.getUint16(cdOffset + 10, true);
      const compSize = dv.getUint32(cdOffset + 20, true);
      const nameLen = dv.getUint16(cdOffset + 28, true);
      const extraLen = dv.getUint16(cdOffset + 30, true);
      const commentLen = dv.getUint16(cdOffset + 32, true);
      const localHeaderOff = dv.getUint32(cdOffset + 42, true);
      const name = decoder.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
      cdOffset += 46 + nameLen + extraLen + commentLen;
      if (name.endsWith("/") || localHeaderOff + 30 > bytes.length) continue;
      if (dv.getUint32(localHeaderOff, true) !== 0x04034b50) continue;
      const lNameLen = dv.getUint16(localHeaderOff + 26, true);
      const lExtraLen = dv.getUint16(localHeaderOff + 28, true);
      const dataStart = localHeaderOff + 30 + lNameLen + lExtraLen;
      const slice = bytes.subarray(dataStart, dataStart + compSize);
      if (method === 0) files.set(name, slice);
      else if (method === 8) files.set(name, await inflateRaw(slice));
      else throw new Error(`ZIP 不支持的压缩方式 (${method}): ${name}`);
    }
    return files;
  }

  // Fallback local header walk when EOCD is absent
  let pos = 0;
  while (pos + 30 <= bytes.length && dv.getUint32(pos, true) === 0x04034b50) {
    const method = dv.getUint16(pos + 8, true);
    const compSize = dv.getUint32(pos + 18, true);
    const nameLen = dv.getUint16(pos + 26, true);
    const extraLen = dv.getUint16(pos + 28, true);
    const name = decoder.decode(bytes.subarray(pos + 30, pos + 30 + nameLen));
    const dataStart = pos + 30 + nameLen + extraLen;
    const slice = bytes.subarray(dataStart, dataStart + compSize);
    if (!name.endsWith("/")) {
      if (method === 0) files.set(name, slice);
      else if (method === 8) files.set(name, await inflateRaw(slice));
    }
    pos = dataStart + compSize;
  }
  return files;
}
