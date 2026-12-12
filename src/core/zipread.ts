/**
 * zip 读取：中央目录、条目定位与按 method 解码。
 *
 * 放在 core 而不是 pack：模组采集只为了 boot.json 读一次包（`core/bootmeta.ts`），
 * 走不到上层；写端在 `pack/zip.ts`，读端只有这一份。
 *
 * 两条读法共用同一套字段解析：
 * - `listZipEntries` / `readZipEntry` 接收整份字节（打包、单测、boot.json 探测）；
 * - `openZip` 接收 `ZipSource`，只读尾部找中央目录、再按条目切片（恢复大包时不要求整份连续缓冲）。
 */

import { crc32 } from './crc32';
import { DecodeOutputLimit, tryInflateRawBounded } from './deflate';
import { CENTRAL_SIZE, EOCD_SIZE, LOCAL_SIZE } from './zipstruct';

/** 0 = STORE，8 = deflate，93 = zstd（本模组的 ZSTD 档） */
export type ZipMethod = 0 | 8 | 93;

/** 恢复时要逐个条目定位，解码器因此放在模块级，避免每次调用新建 */
const textDecoder = new TextDecoder();

export interface ZipListEntry {
  name: string;
  method: ZipMethod;
  /** 压缩后字节数 */
  comp: number;
  /** 原始字节数 */
  size: number;
  /** 未压缩数据的 CRC32；与清单里的指纹对照，不解压就能发现错配 */
  crc: number;
}

/** 中央目录里的一条：多一个本地头偏移，供按需切片用 */
interface CentralEntry extends ZipListEntry {
  localOffset: number;
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
/** 注释最长 65535，加 EOCD 本身；回溯不超过这个长度 */
const TAIL = 65535 + EOCD_SIZE + 20;

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/**
 * 中央目录结束记录在文件尾部，注释最多 65535 字节，所以只需回溯这么多。
 * 不无界回溯：几百 MB 的包会退化成逐字节扫描。
 *
 * 只匹配签名不够：注释里出现同样四个字节时，最后一次匹配会落在注释中间。
 * 用注释长度字段与文件尾对齐来排除这种假阳性。
 */
function findEocd(view: DataView): number {
  const floor = Math.max(0, view.byteLength - TAIL);
  for (let offset = view.byteLength - EOCD_SIZE; offset >= floor; offset--) {
    if (view.getUint32(offset, true) !== EOCD) continue;
    if (offset + EOCD_SIZE + view.getUint16(offset + 20, true) !== view.byteLength) continue;
    return offset;
  }
  return -1;
}

/** 中央目录或条目数超出 uint32/uint16 时，普通 EOCD 会写满字段，真实值在 zip64 记录里 */
function checkDirectory(view: DataView, at: number): void {
  if ((at >= 20 && view.getUint32(at - 20, true) === 0x07064b50)
    || view.getUint32(at + 12, true) === 0xffffffff || view.getUint32(at + 16, true) === 0xffffffff
    || [4, 6, 8, 10].some(offset => view.getUint16(at + offset, true) === 0xffff)) throw new Zip64Unsupported();
  if (view.getUint32(at + 4, true) || view.getUint16(at + 8, true) !== view.getUint16(at + 10, true)) {
    throw new ZipMultiVolumeUnsupported();
  }
}

/** 读到 zip64 归档时抛这个：本模组不实现 zip64，要给出明确原因而不是空包 */
export class Zip64Unsupported extends Error {
  constructor() {
    super('zip64 is not supported');
    this.name = 'Zip64Unsupported';
  }
}

export class ZipMultiVolumeUnsupported extends Error {
  constructor() {
    super('multi-volume ZIP is not supported');
    this.name = 'ZipMultiVolumeUnsupported';
  }
}

/** CP437 的高半区（0x80–0xFF）：没有 UTF-8 标志的条目名按它解码 */
const CP437_HIGH = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0';

function decodeName(bytes: Uint8Array, utf8: boolean): string {
  if (utf8) return textDecoder.decode(bytes);
  let out = '';
  for (const byte of bytes) out += byte < 0x80 ? String.fromCharCode(byte) : CP437_HIGH[byte - 0x80] ?? '';
  return out;
}

/** 从 `bytes[from]` 开始读 `count` 条中央目录记录 */
function parseCentral(bytes: Uint8Array, from: number, count: number): CentralEntry[] {
  const view = viewOf(bytes);
  const out: CentralEntry[] = [];
  const names = new Set<string>();
  let offset = from;
  for (let index = 0; index < count; index++) {
    if (offset + CENTRAL_SIZE > view.byteLength || view.getUint32(offset, true) !== CENTRAL) break;
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    if (offset + CENTRAL_SIZE + nameLength + extraLength + commentLength > view.byteLength) break;
    // 第 11 位是「名字按 UTF-8 编码」；没设时按 ZIP 规范的 CP437 解，而不是硬当 UTF-8
    const utf8 = (view.getUint16(offset + 8, true) & 0x0800) !== 0;
    const name = decodeName(bytes.subarray(offset + CENTRAL_SIZE, offset + CENTRAL_SIZE + nameLength), utf8);
    if (names.has(name)) return [];
    names.add(name);
    if ([20, 24, 42].some(field => view.getUint32(offset + field, true) === 0xffffffff)) throw new Zip64Unsupported();
    if (view.getUint16(offset + 34, true)) throw new ZipMultiVolumeUnsupported();
    out.push({
      name,
      method: view.getUint16(offset + 10, true) as ZipMethod,
      comp: view.getUint32(offset + 20, true),
      size: view.getUint32(offset + 24, true),
      crc: view.getUint32(offset + 16, true),
      localOffset: view.getUint32(offset + 42, true),
    });
    offset += CENTRAL_SIZE + nameLength + extraLength + commentLength;
  }
  return out.length === count ? out : [];
}

/**
 * 本地头里数据段的起点。
 *
 * 本地头的大小与名字可能与中央目录不同（改过名的包），一律按本地头自己那两个字段算。
 * `head` 是**以本地头开头**的视图，至少 30 字节。
 */
function dataStartOf(head: DataView): number {
  if (head.byteLength < LOCAL_SIZE || head.getUint32(0, true) !== LOCAL) return -1;
  return LOCAL_SIZE + head.getUint16(26, true) + head.getUint16(28, true);
}

/**
 * STORE 条目要复制一份再交出去。
 *
 * `subarray` 是**指向整个包**的视图：把这个视图写进 IndexedDB 时，结构化克隆按
 * 底层 ArrayBuffer 复制，一条 3 KB 的记录会把整个包（这里 246 MB）复制一遍。
 * 实测一个 1 639 条、137 个裸二进制的库要 69 s，全耗在这上面。
 * 复制是 memcpy，整包所有 STORE 条目加起来也只要几十毫秒。
 */
function detach(data: Uint8Array, owned: boolean): Uint8Array {
  return owned ? data : data.slice();
}

/**
 * 条目内容与中央目录登记的大小或 CRC 不符。
 *
 * 与「没有这个条目」分开：上层要报的是「这个文件坏了」，不是「包里缺文件」。
 */
export class ZipEntryCorrupt extends Error {
  constructor(readonly entryName: string) {
    super(`zip entry corrupted: ${entryName}`);
    this.name = 'ZipEntryCorrupt';
  }
}

/**
 * 解出来的字节是否与中央目录登记的一致。
 *
 * 中央目录与清单的对照只能发现「元数据被改过」：条目内容被换掉时，大小与 CRC 字段
 * 可以原样留着，只有解压后重算才能发现。所以每次真正读出一个条目都要过这一关。
 *
 * 长度不符同样算失败：CRC 只覆盖内容，截断的载荷可能碰巧哈希相同（空载荷的 CRC 为 0）。
 */
function verifiedBytes(entry: ZipListEntry, bytes: Uint8Array | null): bytes is Uint8Array {
  return bytes !== null && bytes.byteLength === entry.size && crc32(bytes) === entry.crc;
}

/** 只读中央目录：恢复时先看清包里有什么，再决定解哪几个条目 */
export function listZipEntries(bytes: Uint8Array): ZipListEntry[] {
  const view = viewOf(bytes);
  const eocd = findEocd(view);
  if (eocd < 0) return [];
  checkDirectory(view, eocd);
  const count = view.getUint16(eocd + 10, true);
  return parseCentral(bytes, view.getUint32(eocd + 16, true), count).map(
    ({ name, method, comp, size, crc }) => ({ name, method, comp, size, crc }),
  );
}

/** 按 method 解一段数据；ZSTD 只有上层认得，交给调用方注入 */
export type EntryDecoder = (data: Uint8Array, method: ZipMethod, size: number) => Promise<Uint8Array | null>;

/**
 * 只取一个条目：读中央目录定位到本地头，避免为了一个文件解整包。
 * 不给 `decode` 时只认 STORE 与 deflate；原生不可用时由 `tryInflateRawBounded` 退回 fflate。
 */
export async function readZipEntry(
  bytes: Uint8Array,
  name: string,
  decode?: EntryDecoder,
  maxSize = 0xfffffffe,
): Promise<Uint8Array | null> {
  const view = viewOf(bytes);
  const eocd = findEocd(view);
  if (eocd < 0) return null;
  checkDirectory(view, eocd);
  const count = view.getUint16(eocd + 10, true);
  const entry = parseCentral(bytes, view.getUint32(eocd + 16, true), count).find(item => item.name === name);
  if (!entry) return null;
  if (entry.size > maxSize || (entry.method === 0 && entry.comp !== entry.size)) return null;
  if (entry.localOffset + LOCAL_SIZE > view.byteLength) return null;
  const head = new DataView(bytes.buffer, bytes.byteOffset + entry.localOffset, LOCAL_SIZE);
  const start = dataStartOf(head);
  if (start < 0) return null;
  const from = entry.localOffset + start;
  if (from + entry.comp > bytes.byteLength) return null;
  const raw = bytes.subarray(from, from + entry.comp);
  const owned = entry.method === 0 ? detach(raw, false) : raw;
  const decoded = decode
    ? await decode(owned, entry.method, entry.size)
    : entry.method === 0
      ? owned
      : entry.method === 8
        ? await tryInflateRawBounded(owned, entry.size)
        : null;
  return verifiedBytes(entry, decoded) ? decoded : null;
}

/* ---------- 按需切片 ---------- */

/**
 * 包的字节来源。恢复一个大包时不该要求「整份连续缓冲」：243 MB 连续 + 206 MB 对象图
 * 同时压在一个 32 位 WebView 上，地址空间直接不够。
 */
export interface ZipSource {
  readonly size: number;
  /** 读回 `[start, end)`；返回的缓冲是否独立于源由 `owns` 说明 */
  read(start: number, end: number): Promise<Uint8Array>;
  /** 读回的分块是否已是新缓冲（Blob 切片就是），据此省去 STORE 条目的那次复制 */
  readonly owns: boolean;
}

export function bytesSource(bytes: Uint8Array): ZipSource {
  return {
    size: bytes.byteLength,
    read: async (start, end) => bytes.subarray(start, Math.min(end, bytes.byteLength)),
    owns: false,
  };
}

export function blobSource(blob: Blob): ZipSource {
  return {
    size: blob.size,
    read: async (start, end) => new Uint8Array(await blob.slice(start, Math.min(end, blob.size)).arrayBuffer()),
    owns: true,
  };
}

/**
 * 从现有来源里切一段出来当新来源。
 *
 * ModPack 容器把内层 zip 当成一个连续块原样存着，块表直接给出起点与长度；
 * 切出来的这一层继续走按需切片，容器包因此与普通 zip 一样只读用得到的部分。
 */
export function sliceSource(source: ZipSource, start: number, length: number): ZipSource {
  const end = start + length;
  return {
    size: length,
    read: async (from, to) => source.read(start + from, Math.min(start + to, end)),
    owns: source.owns,
  };
}

/** 目录和开包条目各有独立预算，取得更多字节之前先检查已知元数据。 */
export interface ZipDirectoryLimits {
  centralBytes: number;
  centralEntries: number;
}

export interface ZipEntryLimits {
  input: number;
  output: number;
}

export class ZipBudgetExceeded extends Error {
  constructor(readonly subject: string, readonly kind: string, readonly limit: number) {
    super(`${subject} exceeds ZIP resource budget (${kind}: ${limit})`);
    this.name = 'ZipBudgetExceeded';
  }
}

/** 打开后的包：条目表 + 按名取字节 */
export interface ZipIndex {
  entries: ZipListEntry[];
  get(name: string): ZipListEntry | undefined;
  read(name: string, decode?: EntryDecoder, limits?: ZipEntryLimits): Promise<Uint8Array | null>;
}

/**
 * 打开一个包：只读尾部找中央目录，条目按本地头切片。
 *
 * 一次 `read` 的代价取决于来源：Blob 是一次 `slice().arrayBuffer()`，字节源是 `subarray`。
 * 中央目录整段一次读回——它有几十到几百 KB，逐条读反而更慢。
 */
export async function openZip(source: ZipSource, limits?: ZipDirectoryLimits): Promise<ZipIndex> {
  const empty: ZipIndex = { entries: [], get: () => undefined, read: async () => null };
  if (source.size < EOCD_SIZE) return empty;

  const tailStart = Math.max(0, source.size - TAIL);
  const tail = await source.read(tailStart, source.size);
  const tailView = viewOf(tail);
  const rel = findEocd(tailView);
  if (rel < 0) return empty;
  checkDirectory(tailView, rel);
  const eocdAbs = tailStart + rel;
  const count = tailView.getUint16(rel + 10, true);
  const centralStart = tailView.getUint32(rel + 16, true);
  // 中央目录在 [centralStart, eocdAbs)；先检查实际读区间和声明长度，绝不先切一份大缓冲。
  const span = eocdAbs - centralStart;
  const declaredSpan = tailView.getUint32(rel + 12, true);
  if (span < 0) return empty;
  if (limits && Math.max(span, declaredSpan) > limits.centralBytes) {
    throw new ZipBudgetExceeded('ZIP', 'centralBytes', limits.centralBytes);
  }
  if (limits && count > limits.centralEntries) {
    throw new ZipBudgetExceeded('ZIP', 'centralEntries', limits.centralEntries);
  }
  if (count * CENTRAL_SIZE > span || declaredSpan > span) return empty;
  const centralBytes = centralStart >= tailStart
    ? tail.subarray(centralStart - tailStart, rel)
    : await source.read(centralStart, eocdAbs);
  if (centralBytes.byteLength !== span) return empty;
  const central = parseCentral(centralBytes, 0, count);
  if (central.length !== count) return empty;
  const byName = new Map(central.map(entry => [entry.name, entry]));
  /**
   * 已经验过的条目。来源在一份 `ZipIndex` 的生命周期内不变（字节缓冲或固定 Blob），
   * 所以同一个条目读第二次不必重算 CRC——整库分区在恢复时会被读两遍（骨架 + 写入）。
   */
  const verified = new Set<string>();

  return {
    entries: central.map(({ name, method, comp, size, crc }) => ({ name, method, comp, size, crc })),
    get: name => byName.get(name),
    async read(name, decode, limits) {
      const entry = byName.get(name);
      if (!entry) return null;
      if (limits && entry.size > limits.output) throw new ZipBudgetExceeded(name, 'declared', limits.output);
      if (limits && entry.comp > limits.input) throw new ZipBudgetExceeded(name, 'compressed', limits.input);
      if (entry.method === 0 && entry.comp !== entry.size) {
        if (limits && entry.comp > entry.size) throw new ZipBudgetExceeded(name, 'actual', entry.size);
        throw new ZipEntryCorrupt(name);
      }
      if (entry.localOffset + LOCAL_SIZE > centralStart) return null;
      // Blob 的尾部已经读入，命中时直接解析。交给解码器的字节仍须独立。
      const offset = entry.localOffset - tailStart;
      const head = source.owns && offset >= 0
        ? tail.subarray(offset, offset + LOCAL_SIZE)
        : await source.read(entry.localOffset, entry.localOffset + LOCAL_SIZE);
      const start = dataStartOf(viewOf(head));
      if (start < 0) return null;
      const from = entry.localOffset + start;
      if (from + entry.comp > centralStart) return null;
      const raw = source.owns && from >= tailStart
        ? tail.slice(from - tailStart, from - tailStart + entry.comp)
        : await source.read(from, from + entry.comp);
      if (raw.byteLength !== entry.comp) return null;
      const owned = entry.method === 0 ? detach(raw, source.owns) : raw;
      let decoded: Uint8Array | null;
      try {
        decoded = decode
          ? await decode(owned, entry.method, entry.size)
          : entry.method === 0
            ? owned
            : entry.method === 8
              ? await tryInflateRawBounded(owned, entry.size)
              : null;
      } catch (error) {
        if (error instanceof DecodeOutputLimit) throw new ZipBudgetExceeded(name, 'actual', error.limit);
        throw error;
      }
      // null = 解不开（没有对应解码器、压缩方法不认识）：那是「读不了」，不是「内容坏了」
      if (decoded === null) return null;
      if (limits && decoded.byteLength > entry.size) throw new ZipBudgetExceeded(name, 'actual', entry.size);
      if (decoded.byteLength !== entry.size || ((limits || !verified.has(name)) && crc32(decoded) !== entry.crc)) {
        throw new ZipEntryCorrupt(name);
      }
      verified.add(name);
      return decoded;
    },
  };
}
