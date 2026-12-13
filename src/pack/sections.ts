import {
  LEGACY_SAVE_ADDR,
  MOD_HIDDEN_ADDR,
  MOD_ORDER_ADDR,
  idbAddr,
  lsAddr,
  nameOfAddr,
  parseAddr,
  saveAddr,
  ssAddr,
} from '../core/address';
import { textByteLength } from '../core/format';
import { assertWholeDbTarget } from '../store/whole-db';
import { messageError, throwIfAborted } from '../core/error';
import { stringifyJson } from '../core/json';
import { createJsonWriter, jsonStringByteLength, type JsonSink } from '../core/jsonwrite';
import { legacyHasSave } from '../core/legacy';
import type { IndexDb, IndexKey, IndexSave, ManifestIndex } from '../core/manifest';
import { sanitizeName } from '../core/naming';
import { progressPause, type ProgressMeter } from '../core/progress';
import { dateOf, legacyGameVersionOf, saveGameVersionOf, saveIdOf, saveNameOf } from '../core/savemeta';
import { databases, type DbKey } from '../store/idb';
import { openDbReader, type DbReader } from '../store/idb/dump';
import { listStorageKeys, readKey } from '../store/local';
import { readIdbModLists } from '../store/mods';
import { readLegacy, readSaveSlots, type SaveRecord } from '../store/saves';
import type { BlobTable } from './blob';
import { encodeValue, collectBlobRefs, compactPackedRefs } from './encode';
import { isPlainRecord } from '../core/guards';
import { assertSupported, unsupported } from './graph';
import type { UnsupportedPolicy } from './types';

/**
 * 一个分区文件：`write` 负责序列化进 sink。
 *
 * v3 起整库一个库一条分区（`idb/<库名>.json`），`db` 记库名；小分区一次写完，
 * 整库从一致性缓存分页编码，编码结果流式写出。
 */
export interface SectionTask {
  /** 清单里的分区 id：`keys` / `saves` / `idb` / `mods` */
  id: string;
  file: string;
  /** 树与清单上的条目数（一个库算一条；存档是槽数 + 详情 + 旧式存档） */
  entries: number;
  /** 存档分区：实际写入的槽数，清单用它和 `index.saves` 精确对照 */
  slots?: number;
  /** 整库分区：这条文件是哪个库 */
  db?: string;
  /** 整库分区：写完才知道的记录条数 */
  records?: number;
  write(sink: JsonSink): Promise<void>;
}

export interface BuiltSections {
  /** 选中的模组存储名；字节由打包阶段逐条读，不在这里落地 */
  modNames: string[];
  /** 无法无损编码、按「跳过」策略放弃的地址 */
  skipped: string[];
  /** 分区 JSON 引用到的数据块；打包侧据此做引用闭合，`BlobTable` 只留这些 */
  refs: Set<string>;
  /** 建树用的条目目录，随 manifest 进包：恢复页解压它就能把树种出来 */
  index: ManifestIndex;
}

export interface BuildInput {
  /** 已勾选的地址 */
  selected: ReadonlySet<string>;
  blobs: BlobTable;
  /** 每个分区一建好就交出去，序列化与压缩都在回调里完成 */
  onSection: (task: SectionTask) => Promise<void>;
  /** 存档分区与索引写好后，原始槽位可用于生成供手动导入的副本。 */
  onSaves?: (
    picked: readonly SaveRecord[],
    details: ReadonlyMap<number, Record<string, unknown>>,
    legacy: string | null,
    announce: (file: string) => void,
  ) => Promise<void>;
  /**
   * 采集进度，0..1。按各分区的大致耗时加权（整库占大头），不按条目数——
   * 一条整库记录和一条 localStorage 键的代价差几个数量级。
   * `label` 是正在处理的文件名：分区内部（例如 143 MB 的整库）没有可报的细分进度。
   */
  onProgress?: (info: ProgressMeter) => void;
  signal?: AbortSignal;
  /**
   * 遇到无法无损编码的记录时怎么办。缺省中止整次导出：没有完整数据就不写包。
   * 函数策略由调用方询问用户；跳过的地址会写进清单，恢复时受保护。
   */
  onUnsupported?: UnsupportedPolicy;
}

/** 小分区：整个对象一次写完 */
function plainSection(id: string, file: string, json: unknown, entries: number, refs: Set<string>): SectionTask {
  collectBlobRefs(json, refs);
  return {
    id,
    file,
    entries,
    async write(sink) {
      const writer = createJsonWriter(sink);
      writer.value(json);
      await writer.flush();
    },
  };
}

/**
 * 索引里的「大小」：与包内占用使用同一计算方式，blob 引用按被引用字节计算，其余按 JSON 文本计算。
 *
 * 只用于存档与键这类小条目；整库逐条递归会再次遍历上亿字节，该处使用写入计数。
 */
function encodedBytes(value: unknown, blobBytes: ReadonlyMap<string, number>): number {
  if (Array.isArray(value)) {
    let total = 2 + Math.max(0, value.length - 1);
    for (const item of value) total += encodedBytes(item, blobBytes);
    return total;
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const file = record['$ab:blob'];
    if (typeof file === 'string') {
      const range = record['$ab:range'];
      if (Array.isArray(range) && typeof range[1] === 'number') return range[1];
      const known = blobBytes.get(file);
      if (known !== undefined) return known;
      return jsonSize(value);
    }
    const entries = Object.entries(record);
    let total = 2 + Math.max(0, entries.length - 1);
    for (const [key, item] of entries) {
      total += jsonStringByteLength(key) + 1 + encodedBytes(item, blobBytes);
    }
    return total;
  }
  return jsonSize(value);
}

/** 包内 JSON 大小（字符串按转义后的 UTF-8 长度算） */
function jsonSize(value: unknown): number {
  return typeof value === 'string' ? jsonStringByteLength(value) : textByteLength(stringifyJson(value) ?? 'null');
}

/** 每页多少条：1000 条约 8 MB（图像库），翻页事务数也还能接受 */
const PAGE = 1000;

function isUnsupportedValue(error: unknown): boolean {
  return (error as { id?: string } | null)?.id === 'unsupportedValue';
}

/**
 * 预检与编码复用图扫描，自同一份缓存检查类型、形状与视图长度，无须哈希或读取 Blob。
 * 任一记录无法无损编码就跳过整库，以免镜像把未进包的记录当成「本机多余」。
 * 返回具体异常，供调用方询问用户时显示类型与路径。
 */
async function databaseUnsupported(
  name: string, reader: DbReader, report: (records: number) => void, signal?: AbortSignal,
): Promise<unknown | null> {
  const pause = progressPause();
  let checked = 0;
  try {
    for (const store of reader.stores) {
      let after: DbKey | undefined;
      for (;;) {
        const page = await reader.page(store.name, after, PAGE);
        if (page.length === 0) break;
        for (const record of page) {
          // 路径带上库名：询问时只写仓库名不知道是哪个库，与整库写入时的路径保持一致
          assertSupported(record.key, `${name}/${store.name}/key`);
          assertSupported(record.value, `${name}/${store.name}`);
          checked++;
          const nextFrame = pause();
          if (nextFrame) {
            report(checked);
            await nextFrame;
            throwIfAborted(signal);
          }
        }
        after = page[page.length - 1].key;
        if (page.length < PAGE) break;
      }
    }
    return null;
  } catch (error) {
    if (isUnsupportedValue(error)) return error;
    throw error;
  }
}

/**
 * 一个库的分区文件：边翻页边写。
 *
 * 单事务缓存整库原始记录后分页编码，接受这个库的对象图常驻的内存代价——只驻留一个库。
 * 写入字节直接进入压缩流，整段 JSON 不合并成一条字符串。
 * 元信息（keyPath / autoIncrement / 索引）与记录一起写，恢复时才能原样建仓。
 *
 * 读者由调用方打开并关闭：跳过判断必须在建立分区之前做完，已建立的分区收不回来。
 */
function databaseTask(
  name: string,
  file: string,
  reader: DbReader,
  blobs: BlobTable,
  refs: Set<string>,
  /** 写完交出这个库的字节数；索引按它显示体积 */
  onDone: (bytes: number) => void,
  report: (records: number) => void,
  signal?: AbortSignal,
): SectionTask {
  const task: SectionTask = {
    id: 'idb',
    file,
    db: name,
    entries: 1,
    async write(sink) {
      let written = 0;
      const counted: JsonSink = {
        write(chunk) {
          written += chunk.length;
          return sink.write(chunk);
        },
      };
      const writer = createJsonWriter(counted);
      let records = 0;
      const pause = progressPause();
      writer.raw(`{"name":${stringifyJson(name)},"version":${reader.version},"stores":[`);
      let firstStore = true;
      for (const store of reader.stores) {
        if (!firstStore) writer.raw(',');
        firstStore = false;
        writer.raw(
          `{"name":${stringifyJson(store.name)},"keyPath":${stringifyJson(store.keyPath)},`
          + `"autoIncrement":${store.autoIncrement},"indexes":${stringifyJson(store.indexes)},"records":[`,
        );
        let after: DbKey | undefined;
        let firstRecord = true;
        for (;;) {
          const page = await reader.page(store.name, after, PAGE);
          if (page.length === 0) break;
          for (const record of page) {
            // 值里要算哈希的二进制会在这一步进 blob 表，引用同时记进 refs
            const encoded = {
              key: await encodeValue(record.key, blobs, `${name}/${store.name}/key`),
              value: await encodeValue(record.value, blobs, `${name}/${store.name}`),
            };
            collectBlobRefs(encoded, refs);
            if (!firstRecord) writer.raw(',');
            firstRecord = false;
            writer.value(encoded);
            records += 1;
            const nextFrame = pause();
            if (nextFrame) {
              report(records);
              await writer.flush();
              await nextFrame;
              throwIfAborted(signal);
            }
          }
          after = page[page.length - 1].key;
          if (page.length < PAGE) break;
        }
        writer.raw(']}');
      }
      writer.raw(']}');
      report(records);
      await writer.flush();
      task.records = records;
      onDone(written);
    },
  };
  return task;
}

/**
 * 包内文件名取库名，非法字符与超长交给 `sanitizeName`。
 *
 * 库名只保证互不相同，过滤之后却可能撞名：只差大小写，或多个非法字符都换成了
 * 同一个下划线。ZIP 路径必须唯一，撞名时追加 `~2`、`~3`。`used` 的键是小写文件名。
 */
function dbFileName(name: string, used: Set<string>): string {
  const base = `idb/${sanitizeName(name)}`;
  let file = `${base}.json`;
  for (let n = 2; used.has(file.toLowerCase()); n++) file = `${base}~${n}.json`;
  used.add(file.toLowerCase());
  return file;
}

function saveSlots(selected: ReadonlySet<string>): Set<number> {
  const slots = new Set<number>();
  for (const addr of selected) {
    const parsed = parseAddr(addr);
    if (parsed?.scheme === 'save' && parsed.engine === 'idb') slots.add(parsed.slot);
  }
  return slots;
}

/** 已选地址里属于某个 scheme 的名字，按勾选顺序给出 */
function namesOfScheme(selected: ReadonlySet<string>, scheme: 'idb' | 'mod'): string[] {
  const names: string[] = [];
  for (const addr of selected) {
    if (parseAddr(addr)?.scheme !== scheme) continue;
    const name = nameOfAddr(addr);
    if (name !== null) names.push(name);
  }
  return names;
}

/**
 * 各分区的相对耗时，只用于切分采集阶段的进度：整库要解码上万条记录并序列化上亿字节，
 * 键分区接近瞬时。
 */
const SECTION_WEIGHT = { keys: 5, saves: 20, idb: 60, mods: 15 } as const;

export async function buildSections({ selected, blobs, onSection, onSaves, onProgress, onUnsupported, signal }: BuildInput): Promise<BuiltSections> {
  const refs = new Set<string>();
  const policy = onUnsupported ?? 'abort';
  const skipped = new Set<string>();
  // 用户确认一次「跳过」后，本次导出余下同类条目不再逐条询问
  let skipAll = policy === 'skip';
  const skipUnsupported = async (error: unknown): Promise<boolean> => {
    if (!isUnsupportedValue(error)) return false;
    if (skipAll) return true;
    if (typeof policy !== 'function') return false;
    if ((await policy(error)) === 'skip') {
      skipAll = true;
      return true;
    }
    return false;
  };
  const index: ManifestIndex = { keys: [], saves: [], legacy: false, dbs: [] };

  const slots = saveSlots(selected);
  const wantLegacy = selected.has(LEGACY_SAVE_ADDR);
  const wantedDbs = namesOfScheme(selected, 'idb');
  for (const name of wantedDbs) assertWholeDbTarget(name);
  const modNames = namesOfScheme(selected, 'mod');
  // 列表在不在存储里决定要不要写 mods.json，也决定这一块占不占进度份额；
  // 只在勾了这两份列表时才开库，只导几个键的导出不该为它多开一次连接
  const wantOrder = selected.has(MOD_ORDER_ADDR);
  const wantHidden = selected.has(MOD_HIDDEN_ADDR);
  const lists = wantOrder || wantHidden ? await readIdbModLists({ order: wantOrder, hidden: wantHidden }) : null;
  // 键在但读不出来时不写这一份：把损坏的列表写成空数组，恢复会把顺序清掉
  if (wantOrder && !(lists?.orderPresent && lists.orderValid)) throw messageError('packSelectionMissing', MOD_ORDER_ADDR);
  if (wantHidden && !(lists?.hiddenPresent && lists.hiddenValid)) throw messageError('packSelectionMissing', MOD_HIDDEN_ADDR);
  const order = wantOrder ? lists!.enabled : null;
  const hidden = wantHidden ? lists!.hidden : null;

  const wantedKeys = [...selected].filter(addr => /^(ls|ss):/.test(addr));

  // 未选中的分区不占份额，否则只导出几个键时，进度会停在到不了的 60%
  const weights = new Map<keyof typeof SECTION_WEIGHT, number>();
  if (wantedKeys.length > 0) weights.set('keys', SECTION_WEIGHT.keys);
  if (slots.size > 0 || wantLegacy) weights.set('saves', SECTION_WEIGHT.saves);
  if (wantedDbs.length > 0) weights.set('idb', SECTION_WEIGHT.idb);
  if (modNames.length > 0 || wantOrder || wantHidden) weights.set('mods', SECTION_WEIGHT.mods);
  const totalWeight = [...weights.values()].reduce((sum, value) => sum + value, 0);
  let doneWeight = 0;
  /**
   * `share` 用于把整库那一份按库数摊开；没有任何分区时不更新进度，避免先跳到 100% 再回落。
   * `label` 跟着走，多库的整库分区才不会在每次翻完一个库时把文件名闪掉。
   */
  const advance = (key: keyof typeof SECTION_WEIGHT, share = 1, label?: string): void => {
    doneWeight += (weights.get(key) ?? 0) * share;
    if (totalWeight > 0) onProgress?.({ ratio: Math.min(1, doneWeight / totalWeight), ...(label ? { label } : {}) });
  };
  const announce = (file: string): void => {
    if (totalWeight > 0) onProgress?.({ ratio: doneWeight / totalWeight, label: file, waiting: true });
  };

  /* ---------- 键：localStorage / sessionStorage ---------- */
  const keys: { a: string; v: string }[] = [];
  // 保留原来的存储顺序（本地在前、会话在后），但只读勾选键的值。
  for (const [kind, prefix, addressOf] of [['local', 'ls:', lsAddr], ['session', 'ss:', ssAddr]] as const) {
    if (!wantedKeys.some(addr => addr.startsWith(prefix))) continue;
    for (const key of listStorageKeys(kind)) {
      const addr = addressOf(key);
      if (!selected.has(addr)) continue;
      const value = readKey(key, kind);
      if (value !== null) keys.push({ a: addr, v: value });
    }
  }
  const packedKeys = new Set(keys.map(item => item.a));
  for (const addr of wantedKeys) {
    if (!packedKeys.has(addr)) throw messageError('packSelectionMissing', addr);
  }
  if (keys.length > 0) {
    announce('keys.json');
    await onSection(plainSection('keys', 'keys.json', { items: keys }, keys.length, refs));
  }
  index.keys = keys.map<IndexKey>(entry => ({ a: entry.a, b: jsonSize(entry.v) }));
  advance('keys');

  /* ---------- 存档：槽与 details 成对 ---------- */
  if (slots.size > 0 || wantLegacy) {
    const { saves: picked, details } = slots.size > 0 ? await readSaveSlots(slots) : { saves: [], details: [] };
    const foundSlots = new Set(picked.map(record => record.slot));
    for (const slot of slots) {
      if (!foundSlots.has(slot)) throw messageError('packSelectionMissing', String(slot));
    }
    /** `delta` 在原始对象上判：编码后它可能被共享成 `$ab:ref`，从结果里认不出来 */
    const encoded: { slot: number; data: unknown; delta: boolean }[] = [];
    for (const record of picked) {
      try {
        const data = record.data;
        if (!isPlainRecord(data)) unsupported('Save record', `saves/${record.slot}`);
        encoded.push({
          slot: record.slot,
          data: await encodeValue(record.data, blobs, `saves/${record.slot}`),
          delta: Array.isArray(data.delta),
        });
      } catch (error) {
        if (!(await skipUnsupported(error))) throw error;
        // 单条存档无法无损编码：整槽（含 details）都不进包，记下地址供恢复侧保护
        skipped.add(saveAddr(record.slot));
      }
    }
    const kept = new Set(encoded.map(record => record.slot));
    /** 详情编不了时整槽放弃：只写存档本体、不写 details，游戏读不回标题与时间 */
    const dropped = new Set<number>();
    const detailBySlot = new Map(details.filter(record => slots.has(record.slot)).map(record => [record.slot, record.data]));
    const detailRows: { slot: number; data: unknown }[] = [];
    for (const record of details) {
      if (!kept.has(record.slot)) continue;
      try {
        if (!isPlainRecord(record.data)) unsupported('Save details', `saves/${record.slot}/details`);
        detailRows.push({ slot: record.slot, data: await encodeValue(record.data, blobs, `saves/${record.slot}/details`) });
      } catch (error) {
        if (!(await skipUnsupported(error))) throw error;
        dropped.add(record.slot);
        skipped.add(saveAddr(record.slot));
      }
    }
    const rows = encoded.filter(record => !dropped.has(record.slot));
    if (rows.length !== picked.length) compactPackedRefs({ saves: rows, details: detailRows }, blobs);
    const legacy = wantLegacy ? readLegacy() : { saves: null, details: null };
    // 空容器不进包：覆盖恢复会拿它把对面的旧式存档清空
    const hasLegacy = legacyHasSave(legacy.saves);
    if (wantLegacy && !hasLegacy) throw messageError('packSelectionMissing', LEGACY_SAVE_ADDR);
    const entries = rows.length + detailRows.length + (hasLegacy ? 1 : 0);
    if (entries > 0) {
      announce('saves.json');
      const task = plainSection('saves', 'saves.json', { engine: 'idb', saves: rows, details: detailRows, legacy }, entries, refs);
      // 清单与索引各记一份槽数：读包时据此精确对照，不必猜 details 有没有孤儿
      task.slots = rows.length;
      await onSection(task);
    }

    // 索引与分区同源：标题、时间、名称、ID 都取自同一份 details，恢复页不必再解压 saves.json
    const blobBytes = new Map(blobs.list().map(item => [item.blob.file, item.blob.bytes]));
    const encodedDetails = new Map(detailRows.map(record => [record.slot, record]));
    const sourceBySlot = new Map(picked.map(record => [record.slot, record.data]));
    index.saves = rows.map<IndexSave>(record => {
      const encodedDetail = encodedDetails.get(record.slot);
      const detail = detailBySlot.get(record.slot);
      const meta = detail && typeof detail === 'object' ? (detail as Record<string, unknown>) : null;
      const title = meta?.title;
      const saveId = saveIdOf(meta);
      const saveName = saveNameOf(meta);
      const mtime = dateOf(meta?.date);
      const game = saveGameVersionOf(sourceBySlot.get(record.slot));
      return {
        slot: record.slot,
        ...(typeof title === 'string' && title.length > 0 ? { title } : {}),
        ...(mtime === undefined ? {} : { date: mtime }),
        ...(saveId === undefined ? {} : { id: saveId }),
        ...(saveName === undefined ? {} : { name: saveName }),
        ...(game === undefined ? {} : { game }),
        ...(record.delta ? { delta: true } : {}),
        b: encodedBytes(record.data, blobBytes) + (encodedDetail ? encodedBytes(encodedDetail.data, blobBytes) : 0),
      };
    });
    index.legacy = hasLegacy;
    const legacyGame = hasLegacy ? legacyGameVersionOf(legacy.saves) : undefined;
    if (legacyGame !== undefined) index.legacyGame = legacyGame;
    await onSaves?.(picked, detailBySlot, legacy.saves, announce);
  }
  advance('saves');

  /* ---------- 整库：一个库一条分区 ---------- */
  if (wantedDbs.length > 0) {
    const present = new Set((await databases()).map(item => item.name));
    for (const name of wantedDbs) {
      if (!present.has(name)) throw messageError('packSelectionMissing', name);
    }
    const skipUnsupportedDb = policy === 'abort' ? undefined : skipUnsupported;
    const dbIndex: IndexDb[] = [];
    /** 已用过的文件名（小写）：库名过滤后可能撞名，先在这里判重 */
    const usedFiles = new Set<string>();
    for (const name of wantedDbs) {
      throwIfAborted(signal);
      const dbWeight = (weights.get('idb') ?? 0) / wantedDbs.length;
      const reportDb = (fraction: number, done: number, total?: number, waiting = false): void => {
        onProgress?.({
          ratio: (doneWeight + dbWeight * fraction) / totalWeight, label: name, waiting,
          detail: { unit: 'items', done, ...(total === undefined ? {} : { total }) },
        });
      };
      reportDb(0, 0, undefined, true);
      const reader = await openDbReader(name, done => reportDb(0, done, undefined, true));
      if (!reader) throw messageError('packSelectionMissing', name);
      let file: string | null = null;
      try {
        throwIfAborted(signal);
        const records = reader.recordCount || 0;
        const fractionOf = (done: number): number => records ? Math.min(1, done / records) : 0;
        const encodeStart = skipUnsupportedDb ? 0.35 : 0.15;
        const failure = skipUnsupportedDb
          ? await databaseUnsupported(name, reader, done => reportDb(0.15 + 0.2 * fractionOf(done), done, records || undefined), signal)
          : null;
        if (failure && skipUnsupportedDb && (await skipUnsupportedDb(failure))) {
          // 跳过的库没有索引项，恢复页也就不会列它
          skipped.add(idbAddr(name));
        } else {
          if (failure) throw failure;
          file = dbFileName(name, usedFiles);
          reportDb(encodeStart, 0, records || undefined);
          await onSection(databaseTask(
            name, file, reader, blobs, refs, bytes => dbIndex.push({ name, b: bytes }),
            done => reportDb(encodeStart + (0.92 - encodeStart) * fractionOf(done), done, records || undefined, done === records),
            signal,
          ));
        }
      } finally {
        reader.close();
      }
      advance('idb', 1 / wantedDbs.length, file ?? name);
    }
    index.dbs = dbIndex;
  }

  /* ---------- 模组包与两份列表 ---------- */
  if (modNames.length > 0 || wantOrder || wantHidden) {
    // 这里只写两份列表与「选了哪些模组」；包本体在打包阶段逐条读、逐条写
    announce('mods.json');
    await onSection(
      plainSection(
        'mods',
        'mods.json',
        { order, hidden },
        (order?.length ?? 0) + (hidden?.length ?? 0) + modNames.length,
        refs,
      ),
    );
  }
  advance('mods');

  return { modNames, refs, index, skipped: [...skipped] };
}
