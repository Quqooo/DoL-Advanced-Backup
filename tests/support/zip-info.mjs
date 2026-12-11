import { inflateRawSync } from 'node:zlib';

/** 只读本地文件头：核对压缩方式、CRC 与体积足够了 */
export function listEntries(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = [];
  let offset = 0;
  while (offset + 30 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
    const method = view.getUint16(offset + 8, true);
    const crc = view.getUint32(offset + 14, true);
    const comp = view.getUint32(offset + 18, true);
    const size = view.getUint32(offset + 22, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(offset + 30, offset + 30 + nameLen));
    // 数据区起点：读单个条目时按它切字节，不必整包解压
    out.push({ name, method, crc, comp, size, offset: offset + 30 + nameLen + extraLen });
    offset += 30 + nameLen + extraLen + comp;
  }
  return out;
}

/** 按 `listEntries` 给的偏移取一个条目：只解这一个，不碰整包 */
export function readEntry(bytes, entry) {
  const raw = bytes.subarray(entry.offset, entry.offset + entry.comp);
  return entry.method === 8 ? inflateRawSync(raw) : raw;
}
