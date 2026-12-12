// 压缩档与嗅探：只测纯逻辑，不碰游戏
import { load, check, eq } from '../support/unit.mjs';

const { looksCompressed, encodeEntry, decodeEntry, deflateRaw } = await load('pack/codec.ts', 'codec');
const { inflateRaw } = await load('core/deflate.ts', 'codec-deflate');

const encoder = new TextEncoder();
const bytesOf = (text) => encoder.encode(text);
const text = bytesOf('backup '.repeat(1024));

check('zip 魔数命中', looksCompressed(Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x00])));
check('空 zip 魔数命中', looksCompressed(Uint8Array.from([0x50, 0x4b, 0x05, 0x06, 0x00])));
check('png 魔数命中', looksCompressed(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d])));
check('gzip 魔数命中', looksCompressed(Uint8Array.from([0x1f, 0x8b, 0x08, 0x00])));
check('zstd 魔数命中', looksCompressed(Uint8Array.from([0x28, 0xb5, 0x2f, 0xfd, 0x00])));
check('gif 魔数命中', looksCompressed(Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00])));
check('xz 魔数命中', looksCompressed(Uint8Array.from([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00, 0x00])));
check('7z 魔数命中', looksCompressed(Uint8Array.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0x00])));
check('webp 魔数命中', looksCompressed(bytesOf('RIFF\0\0\0\0WEBPVP8 ')));
check('mp4 魔数命中', looksCompressed(bytesOf('\0\0\0\x18ftypmp42')));
check('纯文本不命中', !looksCompressed(text));
check('短到读不出魔数不命中', !looksCompressed(Uint8Array.from([0x50])));
check('空数组不命中', !looksCompressed(new Uint8Array(0)));

const stored = await encodeEntry(text, { compression: 'none', skipCompressed: true });
eq('无压缩档用 STORE', stored.method, 0);
eq('无压缩档字节不变', stored.data.length, text.length);

const packed = await encodeEntry(text, { compression: 'standard', skipCompressed: false });
eq('标准档用 deflate', packed.method, 8);
check('标准档确实变小', packed.data.length < text.length, `${packed.data.length} / ${text.length}`);
eq('标准档能解回原文', [...(await inflateRaw(packed.data))], [...text]);
eq('直接 deflate 往返一致', [...(await inflateRaw(await deflateRaw(text)))], [...text]);

const large = bytesOf('backup '.repeat(480000));
const marks = [];
const decodedLarge = await inflateRaw(await deflateRaw(large), bytes => marks.push(bytes));
check('解压报告多个实际字节进度', marks.length > 1 && marks.every((bytes, index) => index === 0 || bytes > marks[index - 1]));
eq('解压进度的末次字节数等于输出', marks.at(-1), large.length);
check('报告进度不改变解压字节', Buffer.from(decodedLarge).equals(Buffer.from(large)));


const fakePng = new Uint8Array(8192);
fakePng.set([0x89, 0x50, 0x4e, 0x47]);
eq('嗅探命中不再压', (await encodeEntry(fakePng, { compression: 'standard', skipCompressed: true })).method, 0);
eq('关掉跳过时仍然压', (await encodeEntry(fakePng, { compression: 'standard', skipCompressed: false })).method, 8);

eq('小文件不试压', (await encodeEntry(bytesOf('tiny'), { compression: 'standard', skipCompressed: true })).method, 0);

// 采样压不动：随机字节 deflate 后只会更大
const noise = new Uint8Array(8192);
let seed = 0x2f6e2b1;
for (let index = 0; index < noise.length; index++) {
  seed = (seed * 1103515245 + 12345) >>> 0;
  noise[index] = seed >>> 24;
}
eq('压不动就存原样', (await encodeEntry(noise, { compression: 'standard', skipCompressed: true })).method, 0);

// ZSTD 档：method 93，wasm 首次用到才实例化
const zstd = await encodeEntry(text, { compression: 'zstd', skipCompressed: false });
eq('ZSTD 档用 method 93', zstd.method, 93);
check('ZSTD 档确实变小', zstd.data.length < text.length, `${zstd.data.length} / ${text.length}`);
check('ZSTD 比 deflate 更小', zstd.data.length <= packed.data.length, `${zstd.data.length} / ${packed.data.length}`);
eq('ZSTD 能解回原文', [...(await decodeEntry(zstd.data, 93))], [...text]);
eq('ZSTD 档也跳过已压缩', (await encodeEntry(fakePng, { compression: 'zstd', skipCompressed: true })).method, 0);

// 统一解码入口：按 method 分派，读端不必知道压的是什么
eq('解码 STORE', [...(await decodeEntry(text, 0))], [...text]);
eq('解码 deflate', [...(await decodeEntry(packed.data, 8))], [...text]);
eq('未知方法返回 null', await decodeEntry(text, 12), null);

/* ---------- 流式压缩：分区边序列化边压 ---------- */
const { encodeStream } = await load('pack/codec.ts', 'codecstream');
const { crc32 } = await load('pack/zip.ts', 'zipcrc');

const source = [bytesOf('{"a":'), bytesOf('"中文".repeat'), bytesOf('}'), new Uint8Array(0)];
const joined = new Uint8Array(source.reduce((sum, chunk) => sum + chunk.length, 0));
{
  let at = 0;
  for (const chunk of source) {
    joined.set(chunk, at);
    at += chunk.length;
  }
}

/** 分块载荷拼回一条，供解压与比对 */
const flat = parts => {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

const streamed = await encodeStream(async sink => {
  for (const chunk of source) await sink.write(chunk);
}, { compression: 'standard' });
eq('流式压缩用 deflate', streamed.method, 8);
eq('流式压缩记下未压缩长度', streamed.size, joined.length);
// zip 本地头的 CRC 按未压缩数据算，流式路径必须自己累出来
eq('流式压缩记下未压缩 CRC', streamed.crc, crc32(joined));
// 压缩结果按块交出：写端逐块写进 zip，不再先拼成一条等长缓冲
check('流式压缩交出分块', Array.isArray(streamed.parts) && streamed.parts.length > 0);
eq('流式压缩能解回原文', [...(await inflateRaw(flat(streamed.parts)))], [...joined]);

const fed = [];
await encodeStream(async sink => {
  for (const chunk of source) {
    if (chunk.length > 0) await sink.write(chunk);
  }
}, { compression: 'standard' }, bytes => fed.push(bytes));
eq('进度按累计字节上报', fed, [source[0].length, source[0].length + source[1].length, source[0].length + source[1].length + source[2].length]);

const storedStream = await encodeStream(async sink => {
  for (const chunk of source) await sink.write(chunk);
}, { compression: 'none' });
eq('无压缩档用 STORE', storedStream.method, 0);
eq('无压缩档字节不变', [...flat(storedStream.parts)], [...joined]);
eq('无压缩档 CRC 照算', storedStream.crc, crc32(joined));

// 生产者抛错必须让整步失败，而不是留下一个永远等不到数据的压缩流
let streamFailed = false;
try {
  await encodeStream(async sink => {
    await sink.write(source[0]);
    throw new Error('produce failed');
  }, { compression: 'standard' });
} catch (error) {
  streamFailed = error.message === 'produce failed';
}
check('生产者抛错时整步失败', streamFailed);

const emptyStream = await encodeStream(async () => {}, { compression: 'standard' });
eq('空输入也能压', emptyStream.size, 0);
eq('空输入的 deflate 输出可解', (await inflateRaw(flat(emptyStream.parts))).length, 0);
eq('空输入 CRC 为 0', emptyStream.crc, 0);

// 有 CompressionStream 但不支持 raw 时，仅构造失败可回退到 fflate。
{
  const original = globalThis.CompressionStream;
  globalThis.CompressionStream = class { constructor() { throw new TypeError('raw unsupported'); } };
  try {
    const fallback = await deflateRaw(text);
    eq('raw 构造失败时单条压缩回退可往返', [...(await inflateRaw(fallback))], [...text]);
    const streamFallback = await encodeStream(async sink => {
      await sink.write(bytesOf('compat '));
      await sink.write(bytesOf('fallback'));
    }, { compression: 'standard' });
    eq('raw 构造失败时流式压缩回退', [...(await inflateRaw(flat(streamFallback.parts)))], [...bytesOf('compat fallback')]);
    eq('流式回退仍返回 deflate method', streamFallback.method, 8);
  } finally {
    if (original === undefined) delete globalThis.CompressionStream;
    else globalThis.CompressionStream = original;
  }
}

// 原生流已经创建或生产者已经开始后，失败必须传播，不能重跑生产者。
{
  const original = globalThis.CompressionStream;
  const fault = new Error('raw transform failed');
  globalThis.CompressionStream = class {
    constructor() { return new TransformStream({ transform() { throw fault; } }); }
  };
  try {
    let singleError;
    try { await deflateRaw(text); } catch (error) { singleError = error; }
    check('单条压缩原生流运行失败不回退', singleError === fault);
    let runs = 0;
    let streamError;
    try {
      await encodeStream(async sink => { runs++; await sink.write(text); }, { compression: 'standard' });
    } catch (error) { streamError = error; }
    check('流式压缩运行失败传播且生产者不重跑', streamError === fault && runs === 1);
  } finally {
    if (original === undefined) delete globalThis.CompressionStream;
    else globalThis.CompressionStream = original;
  }
}

/* ---------- 模组两趟读取：第二趟必须核对第一趟的指纹 ---------- */

const { planMods, assertModUnchanged } = await load('pack/mods.ts', 'pack-mods');

// 两趟之间模组被改过（另一个标签页更新、用户刚拖进新版）：包能写出来却通不过自己的校验，
// 必须在导出阶段报错。长度相同也要拦住——只看长度挡不住等长替换。
const first = bytesOf('PK\u0003\u0004 first version');
const second = bytesOf('PK\u0003\u0004 secnd version');
const reader = {
  read: async name => (name === 'probe.mod.zip' ? { idb: first } : null),
};
const planned = await planMods(['probe.mod.zip'], reader, async () => new Map());
eq('第一趟交出一条计划', planned.plans.length, 1);
eq('计划记下第一趟的指纹', planned.plans[0].sha256, planned.items[0].sha256);

async function errorOfMod(bytes) {
  try {
    await assertModUnchanged(planned.plans[0], bytes);
    return null;
  } catch (error) {
    return error;
  }
}

eq('同一份字节通过', await errorOfMod(first), null);
const changed = await errorOfMod(second);
check('等长但内容变了会被拒', changed !== null);
eq('报错用可翻译的词条', changed?.id, 'modChangedDuringExport');
eq('报错带上存储名', changed?.params, ['probe.mod.zip']);
check('长度变了也会被拒', (await errorOfMod(bytesOf('short'))) !== null);

const assert = await import('node:assert/strict');
await assert.rejects(decodeEntry(packed.data, 8, 1), { name: 'DecodeOutputLimit' });
await assert.rejects(decodeEntry(zstd.data, 93, 1), { name: 'DecodeOutputLimit' });
for (let n = 5; n < 18; n++) {
  const frame = new Uint8Array(n);
  frame.set([0x28, 0xb5, 0x2f, 0xfd, 0xc3]);
  await assert.rejects(decodeEntry(frame, 93, 128), /invalid ZSTD frame/);
}
const { patternIssue } = await load('core/mapping/pattern.ts', 'mapping-budget');
for (const pattern of ['((a+))+b', '((?:a+))+b', '(a|aa)+b', 'a+a+b']) {
  assert.equal(patternIssue(pattern), 'patternNested');
}
assert.equal(patternIssue(/^\(a[+*]+\)$/.source), null);
