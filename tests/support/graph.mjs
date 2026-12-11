// 图编解码测试的往返脚手架：编码 → JSON → 解码，解码器只拿得到 JSON 与数据块表

/** 打包块按块交出，解码器要一条连续缓冲 */
function flatten(parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export function makeRoundTrip(encodeValue, createDecoder, BlobTable) {
  return async function roundTrip(value) {
    const blobs = new BlobTable();
    const encoded = await encodeValue(value, blobs, 'probe');
    const text = JSON.stringify(encoded);
    const table = new Map(blobs.list().map(item => [item.blob.file, item.bytes]));
    const packed = await blobs.packed();
    if (packed) table.set(packed.file, flatten(packed.parts));
    const parsed = JSON.parse(text);
    let decoded;
    try {
      decoded = createDecoder(2, file => table.get(file) ?? null).decode(parsed);
    } catch (error) {
      // 解码失败时把编码结果挂在异常上：fuzz 要能看到触发失败的那份 JSON
      error.text = text;
      throw error;
    }
    return { encoded: parsed, text, blobs, decoded };
  };
}

/** 固定种子随机数：fuzz 失败要能复现 */
export function seeded(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}
