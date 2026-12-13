import { isSaveSlot, lsAddr, parseAddr, schemeOf, ssAddr } from './address';
import { isRecord } from './guards';
import type { ModDependency } from './mod-dependencies';

export const MANIFEST_APP = 'AdvancedBackup';

/**
 * 包格式号。
 *
 * 写 3、读 1..3：v1 包里的值编码是有损的旧写法，必须继续能读；更新版本的包一律拒绝。
 * 旧模组（dol-data-sync）的包 `format` 也是 1，靠 `app` 挡掉。
 *
 * v3 把整库从单条 `idb.json` 拆成每个库一条 `idb/<库名>.json`：恢复时按需读一个库，
 * 勾掉整库或只恢复存档时不再解压上百 MB；导出也逐库压缩进包。
 */
export const FORMAT_WRITE = 3;
export const FORMAT_MIN_READ = 1;

export interface ManifestOptions {
  compression: 'standard' | 'none' | 'zstd';
  skipCompressed: boolean;
  /** 包里内嵌了恢复脚本（包本身可以当模组加载） */
  selfRestore?: boolean;
  /**
   * 导出时跳过了无法无损编码的条目。包因此不完整：`skipped` 里的地址在恢复时
   * 既不写入，也不得当作「本机多余」删掉。
   */
  partial?: boolean;
  /** 被跳过的地址；只有 `partial` 为真时才有意义 */
  skipped?: string[];
}

export interface ManifestSection {
  /** `keys` / `saves` / `idb` / `mods`；整库每个库一条，`id` 都相同 */
  id: string;
  file: string;
  /**
   * 条目数：整库的一个库算一条（与 v2 把库数记在 `entries` 上一致），
   * 存档是槽数 + 详情 + 旧式存档，其余是各自的条数。
   */
  entries: number;
  bytes: number;
  /** 未压缩数据的 CRC32（8 位小写十六进制）：与中央目录对照，不解压就能验完整性 */
  crc32: string;
  /** 存档分区：实际写入的槽数；老包没有这个字段，索引只能按上界校验 */
  slots?: number;
  /** v2 及更早：整库只有一条分区，这里是实际写入的库数 */
  dbs?: number;
  /** v3 起：这一条分区是哪个库（`file` 是 `idb/<库名>.json`） */
  db?: string;
  /** 整库分区：这个库的记录条数（`entries` 按一个库算一条，行上显示的是这个数） */
  records?: number;
}

export interface ManifestModItem {
  /** boot.json 的 name；缺失时用文件名 */
  name: string;
  version?: string;
  alias?: string[];
  dependenceInfo?: ModDependency[];
  /** boot.json 的 nickName；行上第二行要显示它，与导出页一致 */
  nick?: { cn?: string; en?: string };
  /** 包内路径 `mods/<文件名>` */
  file: string;
  /** 导出时在 ModLoader 里的键（文件名）；恢复按它写回，顺序列表才对得上 */
  stored?: string;
  sha256: string;
  bytes: number;
  /** 未压缩数据的 CRC32：与中央目录对照，不解压模组包就能发现错配 */
  crc32: string;
  origin?: 'localstorage' | 'indexdb' | 'remote' | 'local';
  shadow?: string;
}

export interface ManifestMods {
  items: ManifestModItem[];
}

export interface ManifestBlob {
  /**
   * 内容标识。普通数据块是文件内容的 SHA-256；打包块（`data/images.bin`）是按顺序拼接
   * 各块 SHA-256 后再取一次 SHA-256——真算整段哈希要先有一条与整块等长的缓冲。
   * 恢复侧只用 `bytes` 与 zip CRC 校验，这个值不参与校验。
   */
  sha256: string;
  file: string;
  bytes: number;
  /** 未压缩数据的 CRC32；可选，导出时顺带记上就多一层不解压的校验 */
  crc32?: string;
}

/**
 * 建树用的条目索引：四个分区 JSON 的「目录」，随 manifest 一起进包。
 *
 * 恢复页只解压 manifest 与 mods.json 就能把树种出来，不必等整库那类
 * 上百 MB 的分区解完。索引只放树上要显示的东西：名字、槽号、时间、字节数。
 * 结构变化由 `format` 统一标识，索引本身不带版本号。
 */
export interface IndexKey {
  /** 键地址：`ls:` / `ss:`；旧包里还可能出现 `ck:` */
  a: string;
  /** 键值编码后的字节数 */
  b: number;
}

export interface IndexSave {
  slot: number;
  title?: string;
  /** details.date 解析出的毫秒时间戳，树行第二行要显示 */
  date?: number;
  id?: number;
  /**
   * details.metadata.saveName；只在有名字时写。
   *
   * 这是后加的可选字段：旧版本读到它不认识，按原有字段照样建树与恢复，
   * 所以包格式号不变（升号会让旧版本直接拒收）。
   */
  name?: string;
  /** 存档写入时的游戏版本。 */
  game?: string;
  /** 该存档带 delta 段 */
  delta?: boolean;
  b: number;
}

export interface IndexDb {
  name: string;
  /** 这个库编码后的字节数（v3 是 `idb/<库名>.json` 的未压缩长度） */
  b: number;
}

export interface ManifestIndex {
  keys: IndexKey[];
  saves: IndexSave[];
  /** 旧式存档（localStorage 里那对）是否存在 */
  legacy: boolean;
  /** 旧式存档组内可识别的最高游戏版本。 */
  legacyGame?: string;
  dbs: IndexDb[];
}

export interface Manifest {
  app: string;
  format: number;
  createdAt: string;
  game: string;
  mod: string;
  options: ManifestOptions;
  sections: ManifestSection[];
  mods: ManifestMods;
  blobs: ManifestBlob[];
  /** 建树用的条目目录；缺了就是坏包，没有旧结构可兼容 */
  index: ManifestIndex;
}

export type ManifestError = 'app' | 'format' | 'newer' | 'shape';

/** 分区条目总数：导出回执与快照索引都按这一种算法报数 */
export function entriesOf(manifest: Pick<Manifest, 'sections'>): number {
  return manifest.sections.reduce((sum, section) => sum + section.entries, 0);
}

/**
 * 每个库的分区文件。
 *
 * v3 起一个库一条 `idb/<库名>.json`，库名与文件的对应只在清单里；
 * v1/v2 是单条 `idb.json`（按库切片读），这里返回空表。
 */
export function dbFilesOf(manifest: Pick<Manifest, 'format' | 'sections'>): Map<string, string> {
  const files = new Map<string, string>();
  if (manifest.format < 3) return files;
  for (const section of manifest.sections) {
    if (section.id === 'idb' && section.db !== undefined) files.set(section.db, section.file);
  }
  return files;
}

export type ParseResult = { ok: true; manifest: Manifest } | { ok: false; error: ManifestError };

/** CRC32 一律 8 位小写十六进制；导出侧统一格式，读端只做字符串比较 */
function isCrc32(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}$/.test(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isCount(value: unknown): value is number {
  return isFiniteNumber(value) && Number.isSafeInteger(value) && value >= 0;
}

/** 恢复勾选与镜像差集使用同一个地址拼法，避免同一存储键同时进入写入与删除名单。 */
function hasCanonicalStorageAddress(address: string): boolean {
  const scheme = schemeOf(address);
  if (scheme !== 'ls' && scheme !== 'ss') return true;
  const target = parseAddr(address);
  if (target?.scheme === 'ls') return lsAddr(target.name) === address;
  if (target?.scheme === 'ss') return ssAddr(target.name) === address;
  return false;
}

function parseIndex(raw: unknown): ManifestIndex | null {
  if (!isRecord(raw)) return null;
  const { keys, saves, dbs, legacy, legacyGame } = raw;
  if (!Array.isArray(keys) || !Array.isArray(saves) || !Array.isArray(dbs) || typeof legacy !== 'boolean') return null;
  if (legacyGame !== undefined && typeof legacyGame !== 'string') return null;
  for (const key of keys) {
    if (!isRecord(key) || typeof key.a !== 'string' || !hasCanonicalStorageAddress(key.a) || !isCount(key.b)) return null;
  }
  for (const save of saves) {
    if (!isRecord(save) || !isSaveSlot(save.slot) || !isCount(save.b)) return null;
    if (save.title !== undefined && typeof save.title !== 'string') return null;
    // 时间戳（Unix 纪元前）和宿主存档 ID 都可能合法为负，不是大小或计数。
    if (save.date !== undefined && !isFiniteNumber(save.date)) return null;
    if (save.id !== undefined && !isFiniteNumber(save.id)) return null;
    if (save.name !== undefined && typeof save.name !== 'string') return null;
    if (save.game !== undefined && typeof save.game !== 'string') return null;
    if (save.delta !== undefined && typeof save.delta !== 'boolean') return null;
  }
  for (const db of dbs) {
    if (!isRecord(db) || typeof db.name !== 'string' || !isCount(db.b)) return null;
  }
  return {
    keys: keys as ManifestIndex['keys'], saves: saves as ManifestIndex['saves'], legacy, dbs: dbs as ManifestIndex['dbs'],
    ...(legacyGame === undefined ? {} : { legacyGame }),
  };
}

/**
 * 只做「结构 + 版本」检查，字段语义交给各分区解析器。
 * 比写入格式高就是「包更新」；比 `FORMAT_MIN_READ` 低、或不是整数，都是不认识的垃圾值，一律按结构问题报。
 */
export function parseManifest(raw: unknown): ParseResult {
  if (!isRecord(raw)) return { ok: false, error: 'shape' };
  if (raw.app !== MANIFEST_APP) return { ok: false, error: 'app' };
  const format = typeof raw.format === 'number' ? raw.format : Number.NaN;
  if (!Number.isFinite(format)) return { ok: false, error: 'shape' };
  if (format > FORMAT_WRITE) return { ok: false, error: 'newer' };
  if (!Number.isInteger(format) || format < FORMAT_MIN_READ) return { ok: false, error: 'shape' };
  if (typeof raw.createdAt !== 'string' || typeof raw.game !== 'string' || typeof raw.mod !== 'string') {
    return { ok: false, error: 'shape' };
  }
  if (!isRecord(raw.options) || !Array.isArray(raw.sections) || !Array.isArray(raw.blobs)) {
    return { ok: false, error: 'shape' };
  }
  if (raw.options.partial !== undefined && typeof raw.options.partial !== 'boolean') {
    return { ok: false, error: 'shape' };
  }
  if (raw.options.skipped !== undefined
    && (!Array.isArray(raw.options.skipped)
      || raw.options.skipped.some(addr => typeof addr !== 'string' || !hasCanonicalStorageAddress(addr)))) {
    return { ok: false, error: 'shape' };
  }
  if (!isRecord(raw.mods) || !Array.isArray(raw.mods.items)) return { ok: false, error: 'shape' };
  for (const section of raw.sections) {
    if (!isRecord(section) || typeof section.id !== 'string' || typeof section.file !== 'string') {
      return { ok: false, error: 'shape' };
    }
    if (!isCount(section.entries) || !isCount(section.bytes) || !isCrc32(section.crc32)) {
      return { ok: false, error: 'shape' };
    }
    if (section.slots !== undefined && !isCount(section.slots)) return { ok: false, error: 'shape' };
    if (section.dbs !== undefined && !isCount(section.dbs)) return { ok: false, error: 'shape' };
    if (section.db !== undefined && typeof section.db !== 'string') return { ok: false, error: 'shape' };
    if (section.records !== undefined && !isCount(section.records)) return { ok: false, error: 'shape' };
    // v3 起整库一库一条：缺了 `db` 就不知道这条分区属于哪个库
    if (format >= 3 && section.id === 'idb' && typeof section.db !== 'string') return { ok: false, error: 'shape' };
  }
  for (const item of raw.mods.items) {
    if (!isRecord(item) || typeof item.name !== 'string' || typeof item.file !== 'string' || typeof item.sha256 !== 'string') {
      return { ok: false, error: 'shape' };
    }
    if ((item.stored !== undefined && typeof item.stored !== 'string')
      || (item.version !== undefined && typeof item.version !== 'string')) return { ok: false, error: 'shape' };
    if (!isCount(item.bytes) || !isCrc32(item.crc32)) return { ok: false, error: 'shape' };
  }
  for (const blob of raw.blobs) {
    if (!isRecord(blob) || !isCount(blob.bytes) || typeof blob.sha256 !== 'string' || typeof blob.file !== 'string') {
      return { ok: false, error: 'shape' };
    }
    if (blob.crc32 !== undefined && !isCrc32(blob.crc32)) return { ok: false, error: 'shape' };
  }
  const index = parseIndex(raw.index);
  if (!index) return { ok: false, error: 'shape' };
  return { ok: true, manifest: { ...(raw as unknown as Manifest), index } };
}

/** 导出侧只需保证形状；`sections`、`index` 由打包阶段按实际写入的内容填 */
export function createManifest(input: {
  game: string;
  mod: string;
  options: ManifestOptions;
  createdAt?: string;
}): Manifest {
  return {
    app: MANIFEST_APP,
    format: FORMAT_WRITE,
    createdAt: input.createdAt ?? new Date().toISOString(),
    game: input.game,
    mod: input.mod,
    options: input.options,
    sections: [],
    mods: { items: [] },
    blobs: [],
    index: { keys: [], saves: [], legacy: false, dbs: [] },
  };
}
