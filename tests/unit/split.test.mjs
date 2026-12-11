import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { crc32 } from 'node:zlib';
import { zipSync } from 'fflate';
import { load, check, eq } from '../support/unit.mjs';

const { splitPackage, MAX_SPLIT_PARTS } = await load('core/split.ts', 'split');
const { openBundle } = await load('restore/bundle.ts', 'split-bundle');
const ordinaryError = await openBundle(zipSync({ 'readme.txt': Uint8Array.of(1) })).catch(error => error);
eq('普通 ZIP 缺清单时仍提示缺少清单', ordinaryError.id, 'bundleNoManifest');

const sevenZip = process.env.AB_7Z;

const payload = length => {
  const bytes = new Uint8Array(length);
  for (let index = 0; index < length; index++) bytes[index] = (index * 37 + 11) & 0xff;
  return bytes;
};

const readPart = async part => new Uint8Array(await part.blob.arrayBuffer());

const sha = bytes => createHash('sha256').update(bytes).digest('hex');

/** 用完整 7-Zip 解压，7zr 精简版不支持 zip */
function test7z(label, parts, expected) {
  test(label, { skip: !sevenZip && '设置 AB_7Z 后验证解压兼容性' }, async t => {
    const dir = await mkdtemp(path.join(tmpdir(), 'advbk-split-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const output = path.join(dir, 'out');
    for (const part of parts) await writeFile(path.join(dir, part.name), await readPart(part));
    const result = spawnSync(sevenZip, ['x', '-y', `-o${output}`, path.join(dir, parts.at(-1).name)], {
      encoding: 'utf8',
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(sha(await readFile(path.join(output, 'probe.zip'))), sha(expected));
  });
}

/* ---------- 普通分卷 ---------- */

{
  const data = payload(5000);
  const parts = splitPackage(new Blob([data]), 'probe.zip', crc32(data), 1024);
  eq('卷数', parts.length, 5);
  eq('命名顺序', parts.map(part => part.name), [
    'probe-split.z01', 'probe-split.z02', 'probe-split.z03', 'probe-split.z04', 'probe-split.zip',
  ]);
  check('前四卷都是整卷', parts.slice(0, -1).every(part => part.blob.size === 1024), parts.map(part => part.blob.size).join(','));
  check('最后一卷是余量', parts.at(-1).blob.size > 0 && parts.at(-1).blob.size <= 1024, String(parts.at(-1).blob.size));

  const last = await readPart(parts.at(-1));
  for (const source of [last, new Blob([last]), new File([parts[0].blob], parts[0].name)]) {
    const error = await openBundle(source).catch(error => error);
    eq('导入分卷提示先解压末卷', error.id, 'bundleSplitZip');
  }
  const view = new DataView(last.buffer, last.byteOffset, last.byteLength);
  const eocdAt = last.length - 22;
  eq('EOCD 签名', view.getUint32(eocdAt, true), 0x06054b50);
  eq('卷号写在最后一卷', view.getUint16(eocdAt + 4, true), parts.length - 1);
  eq('中央目录所在卷', view.getUint16(eocdAt + 6, true), parts.length - 1);
  eq('本卷条目数', view.getUint16(eocdAt + 8, true), 1);
  eq('总条目数', view.getUint16(eocdAt + 10, true), 1);
  eq('中央目录大小', view.getUint32(eocdAt + 12, true), 46 + 'probe.zip'.length);
  const centralAt = view.getUint32(eocdAt + 16, true);
  eq('中央目录偏移以末卷为基准', centralAt, 30 + 'probe.zip'.length + data.length - 1024 * (parts.length - 1));
  eq('末卷偏移指向中央目录', view.getUint32(centralAt, true), 0x02014b50);
  eq('条目起始卷为第一卷', view.getUint16(centralAt + 34, true), 0);
  eq('条目本地头偏移为零', view.getUint32(centralAt + 42, true), 0);

  test7z('7-Zip 能解出原始包', parts, data);
}

/* ---------- 末卷必须容纳完整中央目录与 EOCD ---------- */

{
  const data = payload(5);
  const parts = splitPackage(new Blob([data]), 'probe.zip', crc32(data), 100);
  eq('小卷时中央目录仍完全落在末卷', parts.length, 2);
  const last = await readPart(parts.at(-1));
  const view = new DataView(last.buffer, last.byteOffset, last.byteLength);
  const eocdAt = last.length - 22;
  const centralAt = view.getUint32(eocdAt + 16, true);
  eq('小卷末卷 EOCD 位于末尾', view.getUint32(eocdAt, true), 0x06054b50);
  eq('小卷中央目录在末卷起点', centralAt, 0);
  eq('小卷中央目录完整位于末卷', last.length - centralAt, 46 + 'probe.zip'.length + 22);
  eq('小卷末卷记录指向目录', view.getUint32(centralAt, true), 0x02014b50);
  test7z('7-Zip 能读取目录集中末卷', parts, data);

  let tooSmall = null;
  try { splitPackage(new Blob([data]), 'probe.zip', crc32(data), 76); } catch (error) { tooSmall = error; }
  check('末卷无法容纳目录时拒绝分卷', tooSmall?.id === 'splitPartSize', JSON.stringify(tooSmall?.params));
}

/* ---------- 正好整除 ---------- */

{
  // 固定开销 = 本地头 30 + 名 9 + 中央目录 46 + 名 9 + EOCD 22 = 116
  const data = payload(396);
  const parts = splitPackage(new Blob([data]), 'probe.zip', crc32(data), 256);
  eq('整除时两卷', parts.length, 2);
  eq('两卷都写满', parts.map(part => part.blob.size), [256, 256]);
  test7z('整除时 7-Zip 仍能解出', parts, data);
}

/* ---------- 小于一卷 ---------- */

{
  const data = payload(100);
  const parts = splitPackage(new Blob([data]), 'probe.zip', crc32(data), 1024);
  eq('小于一卷时只有一卷', parts.length, 1);
  eq('单卷仍叫 -split.zip', parts[0].name, 'probe-split.zip');
  check('单卷大小等于整包', parts[0].blob.size === 30 + 9 + 100 + 46 + 9 + 22, String(parts[0].blob.size));
}

/* ---------- 固定时间与原版字节兼容 ---------- */

const NativeDate = Date;
function splitAt(time, data, entryName, partSize) {
  globalThis.Date = class extends NativeDate {
    constructor(...args) {
      super(...(args.length ? args : [time.getTime()]));
    }
  };
  try {
    return splitPackage(new Blob([data]), entryName, crc32(data), partSize);
  } finally {
    globalThis.Date = NativeDate;
  }
}

{
  const data = payload(4900);
  const time = new Date(2026, 0, 2, 3, 4, 7);
  for (const [partSize, expected] of [
    [1024, '7f62d214c5a42bc9872bac3aaad48ddafd2b97aa1493d56b8c1e11f91c6c7e8e'],
    [8192, '42762a73fe6ce4c44a7812bfe88a69a1e34554ecc776859cb4dae833d819fb45'],
  ]) {
    const parts = splitAt(time, data, '目录/probe.zip', partSize);
    const bytes = new Uint8Array(await new Blob(parts.map(part => part.blob)).arrayBuffer());
    // 摘要来自整理前的分卷写端，包含末卷号与卷内目录偏移。
    eq(`${partSize} 卷大小与原版字节兼容`, sha(bytes), expected);
  }
}

for (const [label, time, expectedTime, expectedDate] of [
  ['非法日期', new Date(NaN), 0x0000, 0x0021],
  ['早于 DOS 下限', new Date(1979, 11, 31, 23, 59, 59), 0x0000, 0x0021],
  ['DOS 下限', new Date(1980, 0, 1), 0x0000, 0x0021],
  ['正常本地时间', new Date(2026, 0, 2, 3, 4, 7), 0x1883, 0x5c22],
  ['DOS 上限', new Date(2107, 11, 31, 23, 59, 59), 0xbf7d, 0xff9f],
  ['晚于 DOS 上限', new Date(2400, 1, 29), 0xbf7d, 0xff9f],
]) {
  const parts = splitAt(time, payload(5000), 'probe.zip', 1024);
  const first = await readPart(parts[0]);
  const last = await readPart(parts.at(-1));
  const localView = new DataView(first.buffer, first.byteOffset, first.byteLength);
  const lastView = new DataView(last.buffer, last.byteOffset, last.byteLength);
  const centralAt = lastView.getUint32(last.length - 6, true);
  eq(`${label}分卷本地头时间`, [localView.getUint16(10, true), localView.getUint16(12, true)], [expectedTime, expectedDate]);
  eq(`${label}分卷中央目录时间`, [lastView.getUint16(centralAt + 12, true), lastView.getUint16(centralAt + 14, true)], [expectedTime, expectedDate]);
}

/* ---------- 边界 ---------- */

{
  let error = null;
  try {
    splitPackage(new Blob([payload(7000)]), 'probe.zip', 0, 64);
  } catch (caught) {
    error = caught;
  }
  check('卷数超过上限时报错', error?.id === 'splitTooManyParts', JSON.stringify(error?.params));
  eq('上限是 99', MAX_SPLIT_PARTS, 99);

  let sizeError = null;
  try {
    splitPackage(new Blob([payload(1)]), 'probe.zip', 0, 0);
  } catch (caught) {
    sizeError = caught;
  }
  check('卷大小为 0 时报错', sizeError?.id === 'splitPartSize', JSON.stringify(sizeError?.params));
}
