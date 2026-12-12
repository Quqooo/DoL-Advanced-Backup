import { messageError, throwIfAborted } from '../core/error';
import { groupOf } from '../core/group';
import { entriesOfMods, list as mappingList, type MappingEntry, type Rule } from '../core/mapping';
import { packMappingOf } from '../core/mapping/pack';
import { readBootMeta } from '../core/bootmeta';
import { RESTORE_MOD_NAME, SELF_PACK_INNER } from '../core/constants';
import { base64ToBytes, formatCompactStamp, hex32 } from '../core/format';
import { stringifyJson } from '../core/json';
import { createManifest, type ManifestSection } from '../core/manifest';
import { openingEntryLimits, OPEN_LIMITS, packageIndexCount } from '../core/package-budget';
import { injectedModName } from '../core/naming';
import { writeModPackTo } from '../core/modpack';
import type { ProgressMeter, ProgressPhase } from '../core/progress';
import { concatChunks, type ByteSink } from '../core/sink';
import { injectedValues } from '../host/modloader';
import { imagePackKeys } from '../store/modkeys';
import { openModReader } from '../store/mods';
import { tText } from '../ui/i18n';
import { BlobTable } from './blob';
import { encodeChunks, encodeEntry, encodeStream } from './codec';
import { planMods, assertModUnchanged, readMod, type ModPlan } from './mods';
import { collectNativeSaves } from './native-saves';
import { readmeText } from './readme';
import { buildSections } from './sections';
import { selfFiles } from './selfboot';
import type { PackHooks, PackMeta, PackOptions, PackOutcome, PendingItem } from './types';
import { crc32, payloadLength, zipPlanSize, ZipWriter, type ZipEntry } from './zip';

const EMPTY = new Uint8Array(0);

/**
 * 包名与 manifest 的时间戳同源。
 * 导出侧要在压缩之前把名字交给保存对话框（选择器要用户手势），所以名字得能先算出来。
 * `suffix` 由调用方按同一份选项给出：套容器的自恢复包带 `-modpack`，扩展名恒为 .zip。
 */
/**
 * 包内出现的模组数据所属的映射条目。
 *
 * 目标没有对应映射时，包预览用这份最小表恢复分组和显示名。本机扫描仍使用本机映射。
 */
export function mappingEntriesOf(selected: ReadonlySet<string>): MappingEntry[] {
  const ctx = { mapping: mappingList(), imagePackDbs: imagePackKeys() };
  const mods = new Set<string>();
  for (const addr of selected) {
    const group = groupOf(addr, ctx);
    if (group?.startsWith('moddata/')) mods.add(group.slice('moddata/'.length));
  }
  const localizeRules = (rules: Rule[] | undefined): Rule[] | undefined =>
    rules?.map(rule => typeof rule === 'string' || rule instanceof RegExp || !rule.badge
      ? rule
      : { ...rule, badge: tText(rule.badge) });

  return entriesOfMods(mods).map(entry => entry.source === 'builtin' ? {
    ...entry,
    label: typeof entry.label === 'string' ? tText(entry.label) : entry.label,
    keys: localizeRules(entry.keys),
    sessionKeys: localizeRules(entry.sessionKeys),
    dbs: localizeRules(entry.dbs),
  } : entry);
}

export function packName(at: Date, suffix = ''): string {
  return `AdvancedBackup-${formatCompactStamp(at)}${suffix}.zip`;
}

/**
 * 已选地址 → 成品 zip（或套好容器的 ModPack），边拼边写进 `sink`。
 *
 * 分区在采集阶段就地序列化并压缩（`onSection`），不再合并成一整条字节串；清单里的
 * `sections[].bytes` 用压缩流报回的未压缩长度，与包内实际内容同源。
 * 装配段也不再先分配整包缓冲：本地头与中央目录逐条写给 sink。
 */
export async function packTo(
  sink: ByteSink,
  selected: ReadonlySet<string>,
  options: PackOptions,
  meta: PackMeta,
  hooks: PackHooks = {},
): Promise<PackOutcome> {
  // 阶段边界：采集连序列化与压缩一起做，占大头；encode 只剩数据块，装配段还要读模组
  const COLLECT_END = 0.6;
  const PLAN_END = 0.65;
  const ENCODE_END = 0.9;
  const emit = (phase: ProgressPhase, ratio: number, label?: string, detail?: ProgressMeter['detail'], waiting = false): void => {
    hooks.onProgress?.({ phase, ratio, ...(label ? { label } : {}), ...(detail ? { detail } : {}), waiting });
  };
  // 每段字节落盘前后都检查：最后一个条目或中央目录写入期间取消，也不能提交完整文件
  const output: ByteSink = {
    async write(chunk) {
      throwIfAborted(hooks.signal);
      await sink.write(chunk);
      throwIfAborted(hooks.signal);
    },
  };

  emit('collect', 0);
  const blobs = new BlobTable();
  const sectionEntries: ZipEntry[] = [];
  const sectionMeta: ManifestSection[] = [];
  const createdAt = meta.createdAt || new Date().toISOString();
  const at = new Date(createdAt);
  let native: Awaited<ReturnType<typeof collectNativeSaves>> | undefined;
  const { modNames, refs, index, skipped } = await buildSections({
    selected,
    blobs,
    ...(options.onUnsupported ? { onUnsupported: options.onUnsupported } : {}),
    ...(hooks.onProgress ? { onProgress: info => hooks.onProgress?.({ ...info, phase: 'collect', ratio: info.ratio * COLLECT_END }) } : {}),
    ...(hooks.signal ? { signal: hooks.signal } : {}),
    ...(options.nativeSaves ? {
      onSaves: async (picked, details, legacy, announce) => {
        native = await collectNativeSaves(picked, details, legacy, at, announce, hooks.signal);
      },
    } : {}),
    onSection: async task => {
      throwIfAborted(hooks.signal);
      // 分区的字节直接进压缩流：小分区一次写完，整库分区边翻页边写
      const limits = openingEntryLimits(task.file);
      const encoded = await encodeStream(task.write, { compression: options.compression });
      if (limits && encoded.size > limits.output) throw messageError('bundleOpenBudget', task.file, 'output', limits.output);
      if (limits && encoded.comp > limits.input) throw messageError('bundleOpenBudget', task.file, 'input', limits.input);
      sectionEntries.push({
        name: task.file,
        // 分区结果合并成一条：逐块保留不降峰值，散块反而更容易留下碎片
        data: encoded.parts.length === 1 ? encoded.parts[0] : concatChunks(encoded.parts, encoded.comp),
        method: encoded.method,
        size: encoded.size,
        crc: encoded.crc,
      });
      sectionMeta.push({
        id: task.id,
        file: task.file,
        entries: task.entries,
        bytes: encoded.size,
        // 压缩流的 CRC 就是未压缩数据的 CRC，与 zip 中央目录同源
        crc32: hex32(encoded.crc),
        ...(task.slots !== undefined ? { slots: task.slots } : {}),
        ...(task.db !== undefined ? { db: task.db } : {}),
        ...(task.records !== undefined ? { records: task.records } : {}),
      });
    },
  });
  emit('collect', COLLECT_END, undefined, undefined, true);

  // data URL 图片拼成一条打包块：写包时压一次，引用靠偏移定位
  const packed = await blobs.packed();

  // 引用闭合：JSON 里出现的每个 blob 都得在表里，表里没人引用的不进包
  const known = new Set(blobs.list().map(item => item.blob.file));
  if (packed) known.add(packed.file);
  for (const file of refs) {
    if (!known.has(file)) throw new Error(`引用闭合失败：${file} 没有对应的数据块`);
  }
  blobs.retain(refs);

  // ZSTD 档下不内嵌恢复脚本：ModLoader 用 JSZip 读包，而 JSZip 只认 STORE / DEFLATE，
  // 含 method 93 条目的包会被它整个丢掉（面板上也因此禁用了这个勾选）
  const script = options.compression === 'zstd' ? null : options.selfScript ?? null;
  const manifest = createManifest({
    game: meta.game,
    mod: meta.mod,
    // 逐项抄：PackOptions 里的 selfScript 是字节，混进清单会被序列化成一串数字
    options: {
      compression: options.compression,
      skipCompressed: options.skipCompressed,
      selfRestore: Boolean(script),
    },
    createdAt,
  });
  manifest.sections = sectionMeta;
  manifest.index = index;
  // 跳过的条目不在包里：恢复侧据这份名单保护本机同名数据，不做镜像删除
  if (skipped.length > 0) {
    manifest.options.partial = true;
    manifest.options.skipped = skipped;
  }

  throwIfAborted(hooks.signal);
  const reader = modNames.length > 0 ? await openModReader() : null;
  try {
    // 注入的模组不在任何存储层里，名字按 boot.json 现算；两趟都要用，只建一次
    let injected: Map<string, Uint8Array> | null = null;
    const injectedOf = async (): Promise<Map<string, Uint8Array>> => {
      throwIfAborted(hooks.signal);
      if (injected) return injected;
      const map = new Map<string, Uint8Array>();
      for (const [index, raw] of injectedValues().entries()) {
        const bytes = base64ToBytes(raw);
        const stored = injectedModName((await readBootMeta(bytes))?.name, index);
        throwIfAborted(hooks.signal);
        if (!map.has(stored)) map.set(stored, bytes);
      }
      injected = map;
      return map;
    };

    // 第一趟：只留元数据，字节读完就丢
    const planned = reader
      ? await planMods(modNames, reader, injectedOf, (done, name, waiting) =>
          emit(waiting ? 'read-mod' : 'plan', COLLECT_END + (done / modNames.length) * (PLAN_END - COLLECT_END), name,
            { unit: 'items', done, total: modNames.length }, waiting), hooks.signal)
      : { plans: [], items: [] };
    manifest.mods = { items: planned.items };
    manifest.blobs = blobs.list().map(item => item.blob);
    if (packed) {
      // 打包块也要进清单：恢复时按它把整段字节读回来，再按偏移切片
      manifest.blobs.push({ sha256: packed.digest, file: packed.file, bytes: packed.bytes });
    }

    if (packageIndexCount(manifest) > OPEN_LIMITS.indexEntries) {
      throw messageError('bundleOpenBudget', 'manifest.json', 'indexEntries', OPEN_LIMITS.indexEntries);
    }
    const encoder = new TextEncoder();
    // 只写这次所选模组数据需要的映射，供包预览使用。
    const mappingEntries = mappingEntriesOf(selected);
    const readme = { name: 'README.txt', bytes: encoder.encode(readmeText(manifest, Boolean(native?.entries.length))) };
    const head: PendingItem[] = [
      { name: 'manifest.json', bytes: encoder.encode(stringifyJson(manifest, null, 2)), deflate: true },
      ...(mappingEntries.length > 0
        ? [{
            name: 'mapping.json',
            bytes: encoder.encode(stringifyJson(packMappingOf(mappingEntries), null, 2)),
            deflate: true,
          }]
        : []),
      { ...readme, deflate: true },
    ];
    // 恢复包的两个文件排在分区前面：手点开包时第一眼就能看到它还能当模组用
    if (script) {
      for (const file of selfFiles(script, meta.mod)) head.push({ ...file, deflate: true });
    }
    // 数据块在分区之后；模组本体不在这里，写包时才逐条读
    const tail: PendingItem[] = [];
    for (const item of blobs.list()) {
      tail.push({ name: item.blob.file, bytes: item.bytes, deflate: true });
    }

    // 普通块的所有权已转给 tail；逐条编码后就能释放源字节，不必等其余块。
    blobs.release();

    // 按字节加权：整库那一条有 150 MB，按条目数算它只占 1/170，进度条会在它身上冻住三秒
    const totalBytes = [...head, ...tail].reduce((sum, item) => sum + item.bytes.length, 0) + (packed?.bytes ?? 0);
    const encodeRatio = (bytes: number): number =>
      PLAN_END + (ENCODE_END - PLAN_END) * (totalBytes > 0 ? Math.min(bytes, totalBytes) / totalBytes : 1);
    let doneBytes = 0;

    const entries: ZipEntry[] = [];
    const encodeInto = async (item: PendingItem): Promise<void> => {
      throwIfAborted(hooks.signal);
      const report = (fed: number): void =>
        emit('encode', encodeRatio(doneBytes + fed), item.name, { unit: 'bytes', done: fed, total: item.bytes.length });
      emit('encode', encodeRatio(doneBytes), item.name, undefined, true);
      const limits = openingEntryLimits(item.name);
      if (limits && item.bytes.length > limits.output) throw messageError('bundleOpenBudget', item.name, 'output', limits.output);
      const encoded = item.deflate
        ? await encodeEntry(
            item.bytes,
            { compression: options.compression, skipCompressed: item.skipCompressed ?? options.skipCompressed },
            report,
          )
        : { data: item.bytes, method: 0 as const };
      if (limits && encoded.data.length > limits.input) throw messageError('bundleOpenBudget', item.name, 'input', limits.input);
      const bytes = item.bytes.length;
      entries.push({
        name: item.name,
        data: encoded.data,
        method: encoded.method,
        size: bytes,
        crc: crc32(item.bytes),
      });
      doneBytes += bytes;
      // 源字节已经变成 entries 里的压缩结果：装配段不该再为它留一份
      item.bytes = EMPTY;
      emit('encode', encodeRatio(doneBytes));
    };

    emit('encode', PLAN_END);
    for (const item of head) await encodeInto(item);
    // 分区在采集阶段已经压好，按包内顺序插在头部条目之后
    entries.push(...sectionEntries);
    if (native) entries.push(...native.entries);
    for (const item of tail) await encodeInto(item);
    if (packed) {
      // 打包块分块直接进压缩流：不拼整段，也不做「已压缩」嗅探（它恰恰最该压）
      emit('encode', encodeRatio(doneBytes), packed.file);
      const encoded = await encodeChunks(packed.parts, { compression: options.compression }, fed =>
        emit('encode', encodeRatio(doneBytes + fed), packed.file, { unit: 'bytes', done: fed, total: packed.bytes }));
      // STORE 下结果也有独立的分块列表；只清空源列表，不修改 sink 将要读取的字节。
      blobs.releasePacked();
      entries.push({
        name: packed.file,
        data: encoded.parts,
        method: encoded.method,
        size: encoded.size,
        crc: encoded.crc,
      });
      doneBytes += encoded.size;
      emit('encode', encodeRatio(doneBytes));
    }

    emit('assemble', ENCODE_END);
    // 与 manifest.createdAt 同源：导出侧提前算过同一个名字，两边不能各取一次当前时间；
    // zip 条目的 DOS 时间也取它，同一批数据重复导出得到的字节只差压缩流的块边界
    // 勾选 ModPack 包装的自恢复包套容器：ModLoader >=2.60 对大 Uint8Array 模组算哈希会
    // 先 toString() 成字符串再哈希，超限直接抛错丢模组（无弹窗）；容器按字节哈希，无此问题。
    // 内层仍是完整自恢复 zip，容器只多出两个引导文件，体积几乎不变。
    const wrapped = Boolean(script) && options.modpackWrap === true;
    // 装配段按写入字节推进：写文件是 I/O，整段只报首尾会让进度条在 90% 上冻住。
    // 分母含模组——长度第一趟就算出来了，字节要等写的时候才读。
    const total = zipPlanSize([
      ...entries.map(entry => ({ name: entry.name, comp: payloadLength(entry.data) })),
      ...planned.plans.map((plan: ModPlan) => ({ name: plan.file, comp: plan.bytes })),
    ], OPEN_LIMITS);
    let written = 0;
    let writingLabel: string | undefined;
    const report = (bytes: number, waiting = false): void => {
      written = bytes;
      const zipEnd = wrapped ? 0.99 : 1;
      emit('assemble', ENCODE_END + (zipEnd - ENCODE_END) * (total > 0 ? Math.min(1, written / total) : 1),
        writingLabel, { unit: 'bytes', done: written, total }, waiting);
    };

    // 第二趟：模组读一条、写一条、丢一条。
    // 读回来先核对第一趟的指纹：两趟之间被改过的模组会让清单与字节不同源，
    // 那样写出的包连自己都打不开，必须在导出阶段报错而不是留下一个坏包。
    const writeZip = async (target: ByteSink): Promise<number> => {
      const writer = new ZipWriter(target, at, bytes => report(bytes));
      for (const entry of entries) {
        writingLabel = entry.name;
        await writer.add(entry);
        // 中央目录只用 writer 留下的元数据；文件 sink 不必在写下一条时仍持有前一条。
        entry.data = EMPTY;
      }
      for (const plan of planned.plans) {
        throwIfAborted(hooks.signal);
        writingLabel = plan.file;
        report(written, true);
        const found = reader && await readMod(reader, plan.stored, injectedOf);
        if (!found) throw messageError('modChangedDuringExport', plan.stored);
        await assertModUnchanged(plan, found.bytes);
        throwIfAborted(hooks.signal);
        await writer.add({ name: plan.file, data: found.bytes, method: 0, crc: plan.crc });
      }
      throwIfAborted(hooks.signal);
      writingLabel = undefined;
      await writer.finish();
      throwIfAborted(hooks.signal);
      return writer.bytes;
    };

    let size: number;
    if (wrapped) {
      // 容器头里的块表要先知道内层大小，而 zip 的长度可以在产出字节之前算准
      size = await writeModPackTo(
        output,
        [
          ...selfFiles(script!, meta.mod),
          readme,
          {
            name: SELF_PACK_INNER,
            length: total,
            write: async target => {
              await writeZip(target);
            },
          },
        ],
        RESTORE_MOD_NAME,
      );
    } else {
      size = await writeZip(output);
    }
    throwIfAborted(hooks.signal);
    emit('assemble', 1);

    return {
      manifest,
      wrapped,
      size,
      ...(native?.failures.length ? { nativeSaveFailures: native.failures } : {}),
      // 与 manifest.createdAt 同源，名字不能各取一次当前时间
      name: packName(at, wrapped ? '-modpack' : ''),
    };
  } finally {
    reader?.close();
  }
}
