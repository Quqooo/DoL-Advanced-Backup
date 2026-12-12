import type { Category, LangPref } from '../core/types';
import { formatBytes } from '../core/format';
import type { ProgressPhase } from '../core/progress';
import type { RestoreWarningCode } from '../restore/types';

export type Lang = 'zh' | 'en';

/** 一条失败文案：参数按位置传，由调用点保证顺序（几十条做映射类型不划算） */
export type ErrorText = (...params: (string | number)[]) => string;

export interface Strings {
  tab: string;
  title: string;
  loading: string;
  empty: string;
  retry: string;
  refresh: string;
  exportAction: string;
  exporting: string;
  exported: (name: string, size: string, selfRestore: boolean, requested?: boolean) => string;
  reading: string;
  /** 读包 / 扫描边收边报：已经找到多少条 */
  readingFound: (count: number) => string;
  scanning: (count: number) => string;
  scanCompleted: (time: string) => string;
  scanExpired: string;
  exportScanExpired: string;
  imported: (applied: number, skipped: number, failed: number) => string;
  importFailures: (count: number, preview: readonly string[]) => string;
  /** 失败清单的一行：「条目：原因」；分隔符随语言变，不能写死在代码里 */
  failureLine: (item: string, reason: string) => string;
  reloadTitle: string;
  reloadBody: string;
  reloadNow: string;
  reloadLater: string;
  /** 警告 / 错误条上的消除按钮 */
  noticeDismiss: string;
  noticeDetails: string;
  modeMerge: string;
  modeMissing: string;
  modeOverwrite: string;
  modeClean: string;
  cleanTitle: string;
  confirmOther: (count: number) => string;
  deleted: (count: number) => string;
  packageSummary: (game: string, count: number) => string;
  tabExport: string;
  tabImport: string;
  tabSnapshots: string;
  tabOther: string;
  /** 「其他」页的配置区：语言 */
  specConfig: string;
  specLang: string;
  langAuto: string;
  langZh: string;
  langEn: string;
  /** 「其他」页的语义细则 */
  specTitle: string;
  specIntro: string;
  specFilter: string;
  specAll: string;
  /** 细则里的行为短句，键见 `ui/panel/other.ts` 的 `Behavior` */
  specBehavior: Record<string, string>;
  /** 细则里的数据项名，键见 `SpecRow.key` */
  specRows: Record<string, string>;
  presetLabel: string;
  presetFull: string;
  presetStandard: string;
  presetMods: string;
  presetCustom: string;
  selectedNote: (count: number, size: string) => string;
  /** 大库的体积没量完：悬停说明什么时候补量 */
  sizePendingHint: string;
  /** 体积是抽样估算的：悬停说明精确值还在路上 */
  sizeEstimateHint: string;
  nothingSelected: string;
  packTitle: string;
  compressionLabel: string;
  compressionStandard: string;
  compressionNone: string;
  compressionZstd: string;
  skipCompressedLabel: string;
  selfRestoreLabel: string;
  selfRestoreTip: string;
  /** ZSTD 档下为什么不能内嵌恢复脚本 */
  selfRestoreBlocked: string;
  modpackWrapLabel: string;
  /** 勾选项旁的 (?) 提示：容器是干什么的、什么版本能装。提示经 Wikifier 解析，换行写 `<br>`，裸 `\n` 会被折叠 */
  modpackWrapTip: string;
  nativeSavesLabel: string;
  nativeSavesTip: string;
  nativeSavesSkipped: (count: number) => string;
  snapshotWrapTitle: string;
  snapshotWrapBody: (size: string) => string;
  snapshotWrapOk: string;
  snapshotWrapCancel: string;
  startRestore: string;
  sourceTitle: string;
  sourceFile: string;
  sourceSnapshot: string;
  sourceNone: string;
  sourceLoaded: (name: string, size: string) => string;
  modeTitle: string;
  autoSnapshotLabel: string;
  /** 干净 / 覆盖的可选项：本模组及其数据不参与删除 */
  keepSelfLabel: string;
  keepSelfTip: string;
  deleteUnclassifiedLabel: string;
  deleteUnclassifiedTip: string;
  /** 四种模式各一句说明：前缀是按钮上的同一个词，冒号后说清这个模式做什么、保留什么 */
  modeNoteMerge: string;
  modeNoteOverwrite: string;
  modeNoteMissing: string;
  modeNoteClean: string;
  /** 恢复页里快照库那一行为什么不能勾 */
  snapshotLocked: string;
  cancelAction: string;
  cancelling: string;
  /** 对话框的默认按钮：调用方未提供 label 时使用 */
  okAction: string;
  /** 安卓保存插件装不下整包时的风险告知；参数是整包与上限的 MB 数 */
  oversizeTitle: string;
  oversizeBody: (size: string, limit: number) => string;
  oversizeSplit: string;
  oversizeProceed: string;
  oversizeCancel: string;
  /** 阶段名 + 百分比；`label` 已含当前条目名 */
  progressText: (label: string, percent: number) => string;
  progressParts: (part: number, total: number) => string;
  progressItems: (done: number, total?: number) => string;
  phaseText: (phase: ProgressPhase) => string;
  warningCount: (count: number) => string;
  restoreWarnings: Record<RestoreWarningCode, string>;
  partialNoAddresses: string;
  restoreCancelled: string;
  deletableCount: (count: number) => string;
  previewDeletableCount: (count: number) => string;
  /**
   * 软依赖提示：导出与恢复前按类型汇总，参数是该类型的条数。
   * 只用「标签：数量」的形状，省去单复数与语序差异。
   */
  hintDeltaDowngrade: (count: number) => string;
  hintNewerSave: (count: number) => string;
  dependencyWarnings: string;
  hintSideloadMod: (count: number) => string;
  hintOrphanData: (count: number) => string;
  /** 上面三条提示的悬停说明：讲后果，不给建议 */
  hintDeltaDowngradeTip: string;
  hintNewerSaveTip: string;
  hintSideloadModTip: string;
  hintOrphanDataTip: string;
  snapshotNew: string;
  snapshotNone: string;
  snapshotMissing: string;
  snapshotAutoGroup: string;
  snapshotManualGroup: string;
  autoSlot: (index: number) => string;
  snapshotUsage: (count: number, size: string, free: string) => string;
  snapshotCreating: string;
  snapshotCreated: (size: string) => string;
  /** 自动快照：扫描为空，没东西可备份 */
  autoSnapshotEmpty: string;
  /** 自动快照：回滚点写成，但清理旧自动槽失败 */
  autoSnapshotTrimFailed: (reason: string) => string;
  snapshotExported: (name: string, requested?: boolean) => string;
  snapshotRemoved: string;
  snapshotRenameTitle: string;
  snapshotRenameHint: string;
  snapshotDeleteTitle: string;
  snapshotDeleteBody: (label: string) => string;
  /** 快照遇到无法无损编码的值：跳过全部这类条目，或中止本次快照 */
  snapshotUnsupportedTitle: string;
  snapshotUnsupportedBody: (type: string, path: string) => string;
  snapshotUnsupportedSkip: string;
  snapshotUnsupportedAbort: string;
  /** 导出遇到无法无损编码的值：跳过全部这类条目，或中止本次导出 */
  exportUnsupportedTitle: string;
  exportUnsupportedBody: (type: string, path: string) => string;
  exportUnsupportedSkip: string;
  exportUnsupportedAbort: string;
  snapshotRepaired: string;
  actionRestore: string;
  actionExport: string;
  actionRename: string;
  actionDelete: string;
  cancelled: string;
  /** 条目级名称：存档槽、模组列表这类没有存储名的行 */
  autoSave: string;
  slot: (key: string) => string;
  legacySaves: string;
  currentOrigin: (host: string) => string;
  previousPage: string;
  nextPage: string;
  pageOf: (current: number, total: number) => string;
  /** 页码可点：点开输入框跳到指定页 */
  pageJumpHint: string;
  expandGroup: string;
  collapseGroup: string;
  expandAll: string;
  collapseAll: string;
  expandMain: string;
  selfBadge: string;
  /** 恢复包启动对话框 */
  restorePackTitle: string;
  restorePackIntro: (game: string, mod: string, entries: number) => string;
  restorePackHint: string;
  restorePackWorking: string;
  restorePackDone: string;
  /** 有提示要先读时：不自动重载，等用户点这个按钮 */
  restorePackReload: string;
  restorePackDropped: string;
  restorePackDropFailed: string;
  restorePackAppliedDropFailed: string;
  restorePackRetryDrop: string;
  restorePackError: (message: string) => string;
  restorePackChangesKept: string;
  restorePackCancelAndRemove: string;
  restorePackCleanHint: string;
  /** 正本发现「自恢复包被当成模组装进来了」 */
  packFoundTitle: string;
  packFoundBody: (name: string) => string;
  packFoundRemoved: string;
  packFoundKeep: string;
  packFoundOpen: string;
  packFoundDismiss: string;
  /** 在禁用列表里的模组 */
  disabledBadge: string;
  /** 本模组自己的键与库：标签写用途，不写「自身」 */
  badgeSettings: string;
  badgeAppearanceSettings: string;
  badgeCustomImages: string;
  badgeSnapshot: string;
  badgeCloudSave: string;
  badgePetSpots: string;
  badgeModuleData: string;
  badgeNoticeRead: string;
  badgeFwOptions: string;
  badgeFwDatabase: string;
  badgeMarketCache: string;
  badgeRestores: string;
  badgeAssistant: string;
  badgeCacheConfig: string;
  badgeCmdBackups: string;
  badgeTranslations: string;
  badgeAutoToggle: string;
  badgeDisplay: string;
  badgeUiState: string;
  badgeTabConfig: string;
  badgeFonts: string;
  badgeFontsSnaps: string;
  badgeTutorial: string;
  badgeFixData: string;
  badgeWikiCache: string;
  badgeUiSettings: string;
  badgeVocabCache: string;
  badgeChatMemory: string;
  badgeSpellData: string;
  badgeNgPlus: string;
  badgeCharacters: string;
  badgeMemory: string;
  badgeApiProfiles: string;
  badgeConfigMemory: string;
  badgeImageCache: string;
  badgeFurniture: string;
  badgeNpcModels: string;
  badgeAccount: string;
  badgeWorldSave: string;
  badgeTradeSeq: string;
  badgeOnlineState: string;
  /** 内置映射表的显示名：条目 `label` 写这些键，查不到就显示键本身 */
  mapAdvbk: string;
  mapHotkeys: string;
  mapMaplebirch: string;
  mapMaplebirchCe: string;
  mapMapleLantern: string;
  mapCheatExtended: string;
  mapOptimization: string;
  mapBeautyFixer: string;
  mapQuestAssistant: string;
  mapCooBridge: string;
  mapDomRobin: string;
  mapFertility: string;
  mapSpellbook: string;
  mapLitterPC: string;
  mapQolMod: string;
  mapPcBakery: string;
  mapDoLChat: string;
  mapWovenRealm: string;
  mapWovenRealmUi: string;
  mapNpcModel: string;
  summary: (count: number, size: string) => string;
  failed: (message: string) => string;
  items: (count: number) => string;
  /** 一级分类的标题 */
  groups: Record<Category, string>;
  /** 存档 / 跨存档进度 / 游戏设置 外面那一层 */
  gameData: string;
  /** 已知分组路径的标题；`moddata/<mod>` 与 `other/<域名>` 由数据本身给名字 */
  subgroups: Record<string, string>;
  /**
   * 失败文案：键与 `MessageError.id` 同名（`core/error.ts`）。
   * 键在 `core/` / `store/` / `restore/` 里抛出，文案只在这里，界面经 `describeError` 渲染。
   * 不带参数的条目直接写字符串，省去一层 `() =>`。
   */
  errors: Record<string, string | ErrorText>;
}

const budgetLabels = new Map<string, readonly [zh: string, en: string]>([
  ['centralBytes', ['文件列表大小上限', 'file list size limit']],
  ['centralEntries', ['文件数量上限', 'file count limit']],
  ['containerMetadataBytes', ['ModPack 信息大小上限', 'ModPack metadata size limit']],
  ['indexEntries', ['备份条目数量上限', 'backup item count limit']],
  ...['compressed', 'input'].map(kind => [kind, ['压缩后大小上限', 'compressed size limit']] as const),
  ...['declared', 'actual', 'output'].map(kind => [kind, ['解压后大小上限', 'uncompressed size limit']] as const),
]);

function bundleLimitText(kind: string | number, limit: string | number, lang: Lang): string {
  const label = budgetLabels.get(String(kind));
  if (!label) return '';
  const formatted = kind === 'centralEntries' || kind === 'indexEntries'
    ? `${limit} ${lang === 'zh' ? '项' : 'items'}`
    : formatBytes(Number(limit));
  return ` (${label[lang === 'zh' ? 0 : 1]} ${formatted})`;
}

const ZH: Strings = {
  tab: '高级备份',
  title: '高级备份',
  loading: '读取中…',
  empty: '没有可备份的数据',
  retry: '重试',
  refresh: '重新扫描',
  exportAction: '导出备份',
  exporting: '打包中…',
  exported: (name, size, selfRestore, requested) => `${requested ? '已请求下载' : '已导出'} ${name} · ${size}${selfRestore ? ' · 可自恢复' : ''}`,
  reading: '正在读取备份包…',
  readingFound: count => `正在读取备份包… 已找到 ${count} 项`,
  scanning: count => `正在扫描… 已找到 ${count} 项`,
  scanCompleted: time => `扫描完成于 ${time}`,
  scanExpired: '扫描已超过 5 分钟，数据可能已变化，建议重新扫描',
  exportScanExpired: '扫描已超过 5 分钟，数据可能已变化。本次继续导出当前勾选的集合，扫描后新增的条目不会自动纳入；建议重新扫描后再导出。',
  imported: (applied, skipped, failed) => `已恢复 ${applied} 项 · 跳过 ${skipped} · 失败 ${failed}`,
  importFailures: (count, preview) =>
    `恢复失败 ${count} 项。${count > preview.length ? `以下显示前 ${preview.length} 项。` : ''}` +
    (preview.length > 0 ? ` ${preview.join('；')}` : ''),
  failureLine: (item, reason) => `${item}：${reason}`,
  reloadTitle: '需要重载',
  reloadBody:
    '<p>本次恢复修改了模组或图像包配置，重载页面后才会生效。</p>'
    + '<p>暂不重载时，游戏将继续保持当前状态。</p>',
  reloadNow: '立即重载',
  reloadLater: '稍后',
  noticeDismiss: '确定',
  noticeDetails: '查看详情',
  modeMerge: '合并',
  modeMissing: '补缺',
  modeOverwrite: '覆盖',
  modeClean: '干净',
  cleanTitle: '干净恢复',
  confirmOther: count => `删除范围包含 ${count} 项未分类数据，可能包括同一网站下其他游戏或应用的数据。`,
  deleted: count => `已删除 ${count} 项`,
  packageSummary: (game, count) => `此备份由游戏 ${game} 生成，可恢复 ${count} 项。`,
  tabExport: '备份',
  tabImport: '恢复',
  tabSnapshots: '快照',
  tabOther: '其他',
  specConfig: '配置',
  specLang: '语言',
  langAuto: '自动',
  langZh: '中文',
  langEn: 'English',
  specTitle: '模式说明',
  specIntro: '四种恢复模式对每类数据的处理方式。这里只供查阅，不影响任何操作。',
  specFilter: '显示',
  specAll: '全部',
  specBehavior: {
    cover: '覆盖已选项',
    keep: '仅保留已选项',
    keepIfSelected: '本组有勾选时，仅保留已选项',
    keepOther: '覆盖已选项，未勾选的默认保留',
    fill: '本机没有才写入',
    feats: '合并（保留更早解锁与更高进度）',
    union: '合并两方，沿用本机顺序',
    replaceList: '替换为备份内容',
    mergeOrder: '合并排序，沿用本机顺序',
    replaceDb: '整库替换为备份内容',
  },
  specRows: {
    saves: '自动存档、旧式存档',
    manual: '手动存档',
    feats: '成就与解锁',
    story: '剧情标记、世界快照',
    settings: '游戏设置、会话存储',
    mods: '模组包',
    lists: '模组顺序、禁用列表',
    imageOrder: '图像包排序',
    decrypt: '解密口令',
    externalData: '外部模组数据',
    other: '其他',
  },
  presetLabel: '范围',
  presetFull: '全量',
  presetStandard: '标准',
  presetMods: '模组',
  presetCustom: '自定义',
  selectedNote: (count, size) => `已选 ${count} 项 · 预计 ${size}`,
  sizePendingHint: '数据较大，展开分组或勾选后再计算大小',
  sizeEstimateHint: '当前为估算大小，计算完成后会更新为准确值',
  nothingSelected: '没有勾选任何项',
  packTitle: '打包选项',
  compressionLabel: '压缩',
  compressionStandard: '标准',
  compressionNone: '无压缩',
  compressionZstd: 'ZSTD',
  skipCompressedLabel: '跳过已压缩的数据',
  selfRestoreLabel: '可自恢复',
  selfRestoreTip: '备份包可作为模组加载。重新载入游戏后可选择恢复方式。',
  selfRestoreBlocked: 'ZSTD 压缩无法生成可自恢复包。请改用标准压缩或无压缩。',
  modpackWrapLabel: 'ModPack 包装',
  modpackWrapTip:
    '用于加载约 120 MiB 以上的自恢复包。请在恢复时使用 ModLoader 2.60.0 或更新版本。\n' +
    'Thalia 分支的 ModLoader 已修复大包校验限制，无需为此启用包装。\n' +
    'Thalia 的 ModLoaderGui 仅允许导入不超过 128 MiB 的模组，此限制也适用于 ModPack。',
  nativeSavesLabel: '备份原生存档',
  nativeSavesTip: '将勾选的存档另存为 .save 文件。解压后可在游戏的存档界面手动导入。高级备份会忽略这些文件。',
  nativeSavesSkipped: count => `有 ${count} 份原生存档副本未加入备份包。`,
  snapshotWrapTitle: '是否使用 ModPack 包装？',
  snapshotWrapBody: size =>
    `此快照大小为 ${size}，超过 120 MiB。请使用 ModPack 包装，以便将导出的备份包作为模组加载。` +
    '恢复时需使用 ModLoader 2.60.0 或更新版本。默认文件名以 -modpack.zip 结尾。',
  snapshotWrapOk: '包装后导出',
  snapshotWrapCancel: '直接导出',
  startRestore: '开始恢复',
  sourceTitle: '来源',
  sourceFile: '选择备份文件',
  sourceSnapshot: '选择快照',
  sourceNone: '未选择备份包',
  sourceLoaded: (name, size) => `${name} · ${size}`,
  modeTitle: '恢复模式',
  autoSnapshotLabel: '恢复前创建快照（保留最近 3 份）',
  keepSelfLabel: '保留本模组',
  keepSelfTip: '本模组及其数据不参与删除。备份中的对应条目仍可覆盖它们。',
  deleteUnclassifiedLabel: '删除未分类数据',
  deleteUnclassifiedTip: '勾选后，干净恢复会删除未选中的「其他」数据。如果你也玩使用相同引擎的其他游戏，请勿勾选。',
  modeNoteMerge: '合并：用备份覆盖本机的对应条目。成就、模组顺序和图像包排序会合并，本机多出的内容保留。',
  modeNoteOverwrite: '覆盖：用备份替换已选条目。手动存档、模组包和解密口令按组处理，本组有勾选时会删除本机在本组中未勾选的条目。',
  modeNoteMissing: '补缺：只写入本机没有的条目。成就、模组顺序和图像包排序会合并，已有数据保留。',
  modeNoteClean: '干净：恢复已选数据，删除本机未勾选的已分类数据。「其他」数据默认保留。',
  snapshotLocked: '快照仅用于本机还原，不会随备份恢复，以避免覆盖本机现有的快照。',
  cancelAction: '取消',
  cancelling: '正在取消…',
  okAction: '确定',
  oversizeTitle: '导出可能失败',
  oversizeBody: (size, limit) =>
    `<p>备份包大小约为 ${size} MiB。整包保存超过 ${limit} MiB 时，可能长时间无响应或留下空文件。建议分卷导出。</p>`
    + `<p>每卷不超过 ${limit} MiB。保存所有分卷后，将它们放在同一目录，用解压软件打开最后一卷（.zip），解压出可用于恢复的原始备份包。</p>`,
  oversizeSplit: '分卷导出',
  oversizeProceed: '整包导出',
  oversizeCancel: '取消导出',
  progressText: (label, percent) => (label ? `${label} ${percent}%` : `${percent}%`),
  progressParts: (part, total) => `第 ${part} / ${total} 卷`,
  progressItems: (done, total) => total === undefined ? `${done} 项` : `${done} / ${total} 项`,
  phaseText: phase =>
    ({
      pick: '等待保存位置…',
      'save-choice': '等待选择导出方式',
      'split-checksum': '校验分卷数据',
      'save-part': '保存分卷',
      collect: '读取数据',
      'read-mod': '读取模组',
      plan: '整理模组',
      encode: '压缩',
      assemble: '封装',
      write: '写入文件',
      open: '读取包',
      scan: '扫描本机',
      compare: '比对包内容',
      confirm: '等待确认删除',
      unpack: '解包',
      validate: '校验恢复数据',
      snapshot: '自动快照',
      apply: '写入存储',
      remove: '删除多余数据',
      reconcile: '更新模组列表',
    })[phase],
  warningCount: count => `${count} 条警告`,
  restoreWarnings: {
    'newer-package': '此备份由更新版本的高级备份生成',
    'missing-entry': '备份缺少文件',
    'skipped-mod': '已跳过模组',
    'mirror-skipped': '因写入失败未删除以下分类的数据',
    'cookie-unsupported': '旧版备份中的 Cookie 不会恢复',
    'partial-package': '此备份不完整。以下条目未加入备份，恢复时会保留本机对应的数据',
  },
  partialNoAddresses: '此备份不完整，且未记录跳过的条目。',
  restoreCancelled: '已取消。保留取消前已提交的更改。',
  deletableCount: count => `本机会删除 ${count} 项`,
  previewDeletableCount: count => `预计删除本机 ${count} 项`,
  hintDeltaDowngrade: count => `所选存档中有 ${count} 份需要游戏 0.5.6.10 或更新版本。`,
  hintNewerSave: count => `所选存档中有 ${count} 项可能来自更新的游戏版本。`,
  dependencyWarnings: '模组依赖警告。仍可开始恢复。',
  hintSideloadMod: count => `内置模组或远程模组：${count}（恢复时将被安装为旁加载模组）`,
  hintOrphanData: count => `找不到所属模组的模组数据：${count}`,
  hintDeltaDowngradeTip: '请将游戏更新到 0.5.6.10 或更新版本后再读取这些存档。',
  hintNewerSaveTip: '当前游戏可能无法读取这些存档。存档缺少版本记录时，按备份生成时的游戏版本判断。',
  hintSideloadModTip: '这些模组是游戏内置或远程加载的，恢复后会作为本地模组安装。若当前游戏已内置同名模组，恢复后会多出一份副本。',
  hintOrphanDataTip: '未检测到这些数据对应的模组。勾选后仍会照常恢复，但安装对应模组前它们不会生效。',
  snapshotNew: '新建快照',
  snapshotNone: '暂无',
  snapshotMissing: '快照不存在或已损坏',
  snapshotAutoGroup: '自动快照',
  snapshotManualGroup: '手动快照',
  autoSlot: index => `自动 ${index}`,
  snapshotUsage: (count, size, free) => `快照 ${count} 份 · ${size} · 剩余 ${free}`,
  snapshotCreating: '正在创建快照…',
  snapshotCreated: size => `快照已创建 · ${size}`,
  autoSnapshotEmpty: '本机没有可备份的内容，因此未创建自动快照。',
  autoSnapshotTrimFailed: reason => `自动快照已创建，但清理旧快照失败：${reason}`,
  snapshotExported: (name, requested) => `${requested ? '已请求下载' : '已导出'} ${name}`,
  snapshotRemoved: '已删除快照',
  snapshotRenameTitle: '重命名快照',
  snapshotRenameHint: '留空则恢复默认名称。',
  snapshotDeleteTitle: '删除快照',
  snapshotDeleteBody: label => `删除「${label}」后无法恢复。`,
  snapshotUnsupportedTitle: '无法无损备份',
  snapshotUnsupportedBody: (type, path) =>
    `无法完整保存 ${type} 类型的数据（${path}）。要跳过所有同类条目并继续创建快照吗？`,
  snapshotUnsupportedSkip: '跳过并继续',
  snapshotUnsupportedAbort: '中止本次快照',
  exportUnsupportedTitle: '无法无损导出',
  exportUnsupportedBody: (type, path) =>
    `无法完整导出 ${type} 类型的数据（${path}）。要跳过所有同类条目并继续导出吗？`,
  exportUnsupportedSkip: '跳过并继续',
  exportUnsupportedAbort: '中止本次导出',
  snapshotRepaired: '元数据已修正',
  actionRestore: '恢复',
  actionExport: '导出',
  actionRename: '改名',
  actionDelete: '删除',
  cancelled: '已取消',
  autoSave: '自动存档',
  slot: key => `槽 ${key}`,
  legacySaves: '旧式存档',
  currentOrigin: host => `当前源 · ${host}`,
  previousPage: '上一页',
  nextPage: '下一页',
  pageOf: (current, total) => `${current} / ${total} 页`,
  pageJumpHint: '点击输入页码，回车跳转',
  expandGroup: '展开分组',
  collapseGroup: '收起分组',
  expandAll: '展开全部',
  collapseAll: '收起全部',
  expandMain: '展开主要',
  selfBadge: '自身',
  restorePackTitle: '高级备份 · 恢复包',
  restorePackIntro: (game, mod, entries) => `由游戏 ${game} 生成 · 备份模组 ${mod} · ${entries} 项`,
  restorePackHint: '选择恢复方式。完成后会卸载这个恢复包并重载页面。',
  restorePackWorking: '恢复中…',
  restorePackDone: '已完成，正在重载…',
  restorePackReload: '重新加载',
  restorePackDropped: '恢复包已卸载。刷新页面后不再提示。',
  restorePackDropFailed: '未能确认恢复包已卸载。',
  restorePackAppliedDropFailed: '数据已恢复，但未能确认恢复包已卸载。请重试卸载；无需再次恢复。',
  restorePackRetryDrop: '重试卸载',
  restorePackError: message => `失败：${message}（恢复包已保留，可以重试）`,
  restorePackChangesKept: '已完成的写入和删除会保留，相关变更可能在游戏重载后生效。',
  restorePackCancelAndRemove: '取消并卸载恢复包',
  restorePackCleanHint: '干净恢复会删除包外的已分类数据，保留未分类数据。',
  packFoundTitle: '检测到自恢复包',
  packFoundBody: name => `「${name}」是备份包，不是普通模组。`,
  packFoundRemoved: '已从模组列表移除，下次加载游戏时不会再自动弹出。如需恢复，请前往「恢复」页导入，恢复前可先预览将删除的内容。',
  packFoundKeep: '未能从模组列表移除，下次加载游戏时仍会自动弹出。也可以先到「恢复」页导入。',
  packFoundOpen: '打开恢复页',
  packFoundDismiss: '知道了',
  disabledBadge: '已禁用',
  badgeSettings: '设置',
  badgeAppearanceSettings: '外观设置',
  badgeCustomImages: '自定义图片',
  badgeSnapshot: '快照库',
  badgeCloudSave: '云存档面板',
  badgePetSpots: '宠物位置',
  badgeModuleData: '模块数据',
  badgeNoticeRead: '公告已读',
  badgeFwOptions: '框架选项',
  badgeFwDatabase: '框架库',
  badgeMarketCache: '市场缓存',
  badgeRestores: '恢复点',
  badgeAssistant: 'AI 助手',
  badgeCacheConfig: '设置与缓存',
  badgeCmdBackups: '指令备份数据',
  badgeTranslations: '翻译缓存',
  badgeAutoToggle: '自动开关',
  badgeDisplay: '显示开关',
  badgeUiState: '界面状态',
  badgeTabConfig: '标签页配置',
  badgeFonts: '字体',
  badgeFontsSnaps: '字体与快照',
  badgeTutorial: '教程已读',
  badgeFixData: '修正数据',
  badgeWikiCache: '维基缓存',
  badgeUiSettings: '界面设置',
  badgeVocabCache: '词库缓存',
  badgeChatMemory: '对话记录',
  badgeSpellData: '法术数据',
  badgeNgPlus: 'NG+ 周期',
  badgeCharacters: '角色卡',
  badgeMemory: '记忆',
  badgeApiProfiles: 'API 方案',
  badgeConfigMemory: '设置与记忆',
  badgeImageCache: '插画缓存',
  badgeFurniture: '家具素材',
  badgeNpcModels: 'NPC 图片与音效',
  badgeAccount: '账号与服务器',
  badgeWorldSave: '世界存档',
  badgeTradeSeq: '交易序号',
  badgeOnlineState: '联机状态',
  mapAdvbk: '高级备份',
  mapHotkeys: '通用快捷键',
  mapMaplebirch: '枫桦框架',
  mapMaplebirchCe: '枫桦CE',
  mapMapleLantern: '灯台',
  mapCheatExtended: '作弊拓展',
  mapOptimization: '原版优化',
  mapBeautyFixer: '美化修正',
  mapQuestAssistant: '任务助手',
  mapCooBridge: '欲都孤鱼与多邻鱼',
  mapDomRobin: '强势罗宾扩展',
  mapFertility: '生育扩展',
  mapSpellbook: '自定义魔法书',
  mapLitterPC: '小小PC',
  mapQolMod: '人物附加与生活质量提升',
  mapPcBakery: 'PC的面包坊',
  mapDoLChat: 'DoLChat 剧情',
  mapWovenRealm: '织境空间',
  mapWovenRealmUi: '织境空间·场景界面扩展',
  mapNpcModel: '自定义 NPC 模型',
  summary: (count, size) => `${count} 项 · ${size}`,
  failed: message => `读取失败：${message}`,
  items: count => `${count} 项`,
  groups: {
    saves: '存档',
    progress: '跨存档进度',
    settings: '游戏设置',
    session: '会话存储',
    mods: '模组加载器',
    moddata: '外部模组数据',
    other: '其他',
  },
  gameData: '游戏数据',
  subgroups: {
    'saves/manual': '手动存档',
    'progress/feats': '成就与解锁',
    'progress/story': '剧情标记',
    'progress/world': '标题画面环境快照',
    'settings/theme': '主题偏好',
    'settings/defaults': '默认设置',
    'settings/engine': '引擎设置',
    'settings/age': '年龄验证标记',
    'settings/idb': '存档引擎开关',
    'mods/external': '旁加载模组',
    'mods/remote': '远程模组',
    'mods/injected': '内置模组',
    'mods/state': '模组状态',
    'mods/state/order': '模组排序',
    'mods/state/hidden': '禁用列表',
    'mods/state/safe': '安全模式状态',
    'mods/image-order': '图像包排序',
    'mods/image-cache': '图像包缓存',
    'mods/decrypt': '解密口令',
    'mods/neo': 'ModLoader Neo',
    'mods/neo/settings': '界面设置',
    'mods/neo/tab': '界面分页',
    'mods/neo/history': '言灵历史',
    'mods/neo/cache': '解析缓存',
    'mods/neo/hot-reload': '热重载标记',
    'session/noidb': 'IDB 禁用标记',
    'session/debugState': '调试栏状态',
    'session/state': '会话快照（SugarCube）',
    'session/rcWarn': '无 Web Storage 警告',
  },
  errors: {
    // 读包：结构、指纹、索引
    bundleModpackMeta: 'ModPack 容器的元数据损坏',
    bundleModpackInner: name => `容器里缺少 ${name}`,
    bundleNotZip: '不是有效的 ZIP 文件，或文件已损坏',
    bundleZip64: '当前版本无法读取 ZIP64。请用标准 ZIP 格式重新打包。如果文件过大，请减少勾选项后重新导出。',
    bundleSplitZip: '这是分卷压缩包。请把所有分卷放在同一目录，用解压软件打开最后一卷（.zip）并解压，再选择解压得到的原始备份包。',
    bundleNoManifest: '所选文件缺少高级备份清单。请选择高级备份导出的备份包。',
    bundleManifestUnreadable: 'manifest.json 无法解压',
    bundleOpenBudget: (part, kind, limit) => `${part} 超过备份包限制${bundleLimitText(kind, limit, 'zh')}。`,
    bundleManifestJson: 'manifest.json 不是合法 JSON',
    bundleApp: '不是由高级备份生成的备份包',
    bundleFormat: '备份包格式版本不匹配',
    bundleNewer: '此备份包由更新版本的高级备份生成',
    bundleShape: 'manifest 结构不完整',
    bundleMissingEntry: file => `备份包缺少 ${file}`,
    bundleSizeMismatch: file => `${file} 的大小与清单不符`,
    bundleCrcMismatch: file => `${file} 的 CRC 与清单不符`,
    bundleKeyIndex: (entries, count) => `键索引为 ${entries} 条，与 keys.json 的 ${count} 条不符`,
    bundleSaveIndex: (entries, count) => `存档索引为 ${entries} 条，多于 saves.json 的 ${count} 项`,
    bundleDbIndex: (entries, count) => `库索引为 ${entries} 条，与分区的 ${count} 个库不一致`,
    bundleEntryJson: path => `${path} 不是合法 JSON`,
    bundleSectionShape: path => `${path} 的分区格式不正确`,
    restoreEmpty: '备份包内没有可恢复的条目',
    // 写入
    modVerifyFailed: '校验失败：长度或哈希不符',
    modArchiveUnreadable: name => `无法读取完整的模组包：${name}`,
    'modDependency.missing': (mod, name, range) => `${mod} 需要 ${name}（${range}）。按当前选择，恢复后预计缺少此依赖。`,
    'modDependency.disabled': (mod, name, range) => `${mod} 需要 ${name}（${range}）。按当前选择，恢复后此依赖预计处于禁用状态。`,
    'modDependency.version': (mod, name, range, versions) => `${mod} 需要 ${name}（${range}），预计版本 ${versions} 不符合要求。`,
    'modDependency.unknown': (mod, name, range) => `${mod} 需要 ${name}（${range}），无法确认版本是否符合要求。`,
    modLoaderRejected: 'ModLoader 拒绝写入',
    saveUndecodable: '存档数据无法解码',
    saveEmpty: '存档数据为空',
    writeFailed: '写入失败',
    deleteFailed: '无法删除本机数据',
    modListCorrupt: '模组列表已损坏，未改写列表。',
    addrInvalid: addr => `地址无效：${addr}`,
    addrMismatch: addr => `地址与值不匹配：${addr}`,
    openSaveDbFailed: '无法打开存档库',
    openModDbFailed: '无法打开模组库',
    dbEnumerationFailed: () => '无法读取浏览器的数据库列表，操作已停止',
    dbReadFailed: name => `读取数据库 ${name} 时数据发生变化，请重试`,
    dbSchemaMismatch: name => `数据库 ${name} 的结构与备份不兼容，已跳过，原有数据未改动`,
    dbRecordKeyMismatch: (name, store) => `数据库 ${name} 的数据仓 ${store} 中，记录的主键与备份不一致，已撤销该库的写入`,
    blobInvalid: () => '备份内的二进制数据索引无效，文件可能已损坏',
    // 分卷导出：外层多卷 zip 的边界
    splitPartSize: () => '分卷大小无效',
    splitTooLarge: () => '备份包超过 4 GiB，暂不支持分卷导出',
    splitTooManyParts: count => `需要分成 ${count} 卷，超过 99 卷上限`,
    // 值编解码：错误都带路径，出错时能定位到具体记录
    unsupportedValue: (type, path) => `${type} 无法无损备份：${path}`,
    valueTagUnknown: (tag, path) => `未知的值标记 ${tag}：${path}`,
    valueRefInvalid: (id, path) => `引用无效 ${id}：${path}`,
    valueRefUnknown: (id, path) => `引用了未定义的对象 ${id}：${path}`,
    valueIdDuplicate: (id, path) => `对象 id 重复 ${id}：${path}`,
    valueShapeInvalid: path => `值结构不正确：${path}`,
    valueDepthExceeded: path => `嵌套过深：${path}`,
    bigIntTooLong: path => `整数的十进制表示超过 100,000 个字符 (${path})`,
    valueNodeLimit: path => `对象过多：${path}`,
    valueRangeInvalid: path => `视图范围越界：${path}`,
    bundleAddressMismatch: () => '备份内的数据索引不一致，文件可能已损坏',
    packSelectionMissing: name => `选中的条目 ${name} 无法完整打包`,
    nativeSaveUnavailable: '游戏的原生存档导出功能不可用',
    nativeSaveInvalid: '无法读取原生导出所需的存档数据',
    nativeSaveDisallowed: '游戏禁止从该存档所在场景导出',
    saveTransactionFailed: () => '存档写入失败，已撤销本次更改',
    legacyWriteFailed: () => '旧式存档写入失败，已还原原有存档',
    legacyRollbackFailed: () => '旧式存档写入失败，且未能完全还原，请检查现有存档',
    openDbFailed: name => `无法打开库 ${name}`,
    // 失败清单里的行名：地址原样显示，固定标签走词条
    labelModOrder: '模组排序',
    labelModHidden: '禁用列表',
    labelModEnabled: '启用列表',
    labelSaveDb: '存档库',
    // 快照
    snapshotWriteAborted: '写入快照被中止',
    snapshotMetaFailed: '更新快照索引失败',
    snapshotDeleteFailed: '删除快照失败',
    snapshotNoSpace: (need, free) => `剩余空间不足：需要 ${need} MB，可用 ${free} MB。请清理旧快照或释放空间后重试`,
    snapshotQuota: '存储配额不足，请清理旧快照或释放空间后重试',
    snapshotEmpty: '没有可快照的数据',
    snapshotIncomplete: groups => `本机有 ${groups} 组数据未读出，无法创建快照。请到「备份」页重试失败的分组，然后再恢复。`,
    snapshotMissing: '快照不存在或已损坏',
    snapshotNoScript: '当前环境无法读取恢复脚本，不能使用 ModPack 包装。请通过 ModLoader 安装本模组后重试。',
    // 导出 / 恢复包
    selfPackUnsupported: '当前游戏无法读取此恢复包。请在「恢复」页选择原始备份包。',
    selfPackIdentity: '无法确认当前加载的是哪一份恢复包。本次未写入数据。',
    selfPackTarget: name => `无法覆盖当前加载的恢复包（${name}）。`,
    importNoSource: '没有指定要恢复的包',
    importBusy: '另一项恢复正在进行，请等它完成后再试',
    importSnapshotFailed: reason => `自动快照失败：${reason}`,
    scanIncomplete: groups => `本机有 ${groups} 组数据未读出，无法确定干净恢复的删除范围。请到「备份」页重试失败的分组，然后再恢复。`,
    hostDbReserved: name => `${name} 是游戏或模组加载器的专用数据库。请取消勾选这项整库数据，改用对应的存档或模组条目来恢复。`,
    hostDbUnknown: name => `尚未识别到游戏数据库，已停止整库恢复（${name}）。请等游戏进入标题画面后再试。`,
    dbNameUnknown: '游戏存档库还没就绪，无法确定干净恢复的删除范围。请等游戏进入标题画面后再试，或改用覆盖模式。',
    modChangedDuringExport: name => `模组 ${name} 在导出过程中被改动，请重新导出`,
    androidNoSaveDialog: '当前安卓游戏版本无法保存备份文件。',
    wasmUnavailable: 'WebAssembly 不可用（浏览器已禁用，或被页面策略阻止），因此无法写入 ModPack 容器。请取消勾选 ModPack 包装后重试。',
    zstdUnavailable: '此设备无法运行 WebAssembly，ZSTD 压缩不可用；请改用标准压缩的包',
  },
};

const EN: Strings = {
  tab: 'Advanced Backup',
  title: 'Advanced Backup',
  loading: 'Reading…',
  empty: 'Nothing to back up',
  retry: 'Retry',
  refresh: 'Rescan',
  exportAction: 'Export Backup',
  exporting: 'Packing…',
  exported: (name, size, selfRestore, requested) => `${requested ? 'Download requested:' : 'Exported'} ${name} · ${size}${selfRestore ? ' · self-restoring' : ''}`,
  reading: 'Reading package…',
  readingFound: count => `Reading package… ${count} items found`,
  scanning: count => `Scanning… ${count} items found`,
  scanCompleted: time => `Scan completed at ${time}`,
  scanExpired: 'Scan is over 5 minutes old; data may have changed. Rescan recommended',
  exportScanExpired: 'Scan is over 5 minutes old; data may have changed. Continuing with the currently selected set; items added since the scan are not included automatically. Rescan before exporting for an updated list.',
  imported: (applied, skipped, failed) => `Restored ${applied} · skipped ${skipped} · failed ${failed}`,
  importFailures: (count, preview) =>
    `Could not restore ${count} ${count === 1 ? 'item' : 'items'}.${count > preview.length ? ` Showing the first ${preview.length}.` : ''}` +
    (preview.length > 0 ? ` ${preview.join('; ')}` : ''),
  failureLine: (item, reason) => `${item}: ${reason}`,
  reloadTitle: 'Reload required',
  reloadBody:
    '<p>This restore changed mod or image pack settings. Reload the page to apply these changes.</p>'
    + '<p>Until you reload, the game continues running with its current state.</p>',
  reloadNow: 'Reload Now',
  reloadLater: 'Later',
  noticeDismiss: 'OK',
  noticeDetails: 'View Details',
  modeMerge: 'Merge',
  modeMissing: 'Fill',
  modeOverwrite: 'Overwrite',
  modeClean: 'Clean',
  cleanTitle: 'Clean Restore',
  confirmOther: count => `The deletion includes ${count} unclassified ${count === 1 ? 'item' : 'items'}. Some may belong to other games or apps on the same site.`,
  deleted: count => `Deleted ${count}`,
  packageSummary: (game, count) => `Package from game ${game}, ${count} restorable items.`,
  tabExport: 'Backup',
  tabImport: 'Restore',
  tabSnapshots: 'Snapshots',
  tabOther: 'Other',
  specConfig: 'Options',
  specLang: 'Language',
  langAuto: 'Auto',
  langZh: '中文',
  langEn: 'English',
  specTitle: 'What each mode does',
  specIntro: 'How each restore mode treats each kind of data. Reference only. Nothing here changes any data.',
  specFilter: 'Show',
  specAll: 'All',
  specBehavior: {
    cover: 'Overwrite selected items',
    keep: 'Keep only selected items',
    keepIfSelected: 'If any item in this group is selected, keep only selected items',
    keepOther: 'Overwrite selected items; keep unselected items by default',
    fill: 'Write only if missing',
    feats: 'Merge (keep earlier unlocks and higher progress)',
    union: 'Merge both, keeping local order',
    replaceList: 'Replace with backup content',
    mergeOrder: 'Merge order, keeping local order',
    replaceDb: 'Replace database with backup',
  },
  specRows: {
    saves: 'Auto saves / legacy saves',
    manual: 'Manual saves',
    feats: 'Feats',
    story: 'Story flags / world snapshot',
    settings: 'Settings / session storage',
    mods: 'Mod packages',
    lists: 'Load order / disabled list',
    imageOrder: 'Image pack order',
    decrypt: 'Decrypt passwords',
    externalData: 'External mod data',
    other: 'Other',
  },
  presetLabel: 'Scope',
  presetFull: 'Full',
  presetStandard: 'Standard',
  presetMods: 'Mods',
  presetCustom: 'Custom',
  selectedNote: (count, size) => `${count} selected · ${size}`,
  sizePendingHint: 'Data is large; size is calculated when the group is expanded or selected',
  sizeEstimateHint: 'Estimated size. It updates to the exact size once calculation finishes',
  nothingSelected: 'Nothing selected',
  packTitle: 'Pack options',
  compressionLabel: 'Compression',
  compressionStandard: 'Standard',
  compressionNone: 'None',
  compressionZstd: 'ZSTD',
  skipCompressedLabel: 'Skip already-compressed data',
  selfRestoreLabel: 'Self-restoring',
  selfRestoreTip: 'Load the backup package as a mod. After reloading the game, choose how to restore it.',
  selfRestoreBlocked: 'ZSTD compression cannot create a self-restoring pack. Select standard compression or no compression.',
  modpackWrapLabel: 'ModPack Wrap',
  modpackWrapTip:
    'Allows self-restoring packs larger than about 120 MiB to load. Use ModLoader 2.60.0 or later when restoring.\n' +
    'The Thalia branch of ModLoader fixes the large archive integrity check, so wrapping is unnecessary for that check.\n' +
    'Thalia’s ModLoaderGui limits mod imports to 128 MiB, including ModPacks.',
  nativeSavesLabel: 'Back up native saves',
  nativeSavesTip: 'Adds .save files for the selected saves. Extract the files and import them from the game’s Saves menu. Advanced Backup ignores these files.',
  nativeSavesSkipped: count => `Could not add ${count} native save ${count === 1 ? 'copy' : 'copies'} to the backup.`,
  snapshotWrapTitle: 'Use ModPack wrapping?',
  snapshotWrapBody: size =>
    `This snapshot is ${size}, above 120 MiB. Use ModPack wrapping to load the exported backup as a mod. ` +
    'Restoring requires ModLoader 2.60.0 or later. The default file name ends in -modpack.zip.',
  snapshotWrapOk: 'Export Wrapped',
  snapshotWrapCancel: 'Export As Is',
  startRestore: 'Start Restore',
  sourceTitle: 'Source',
  sourceFile: 'Choose Backup File',
  sourceSnapshot: 'Choose Snapshot',
  sourceNone: 'No package selected',
  sourceLoaded: (name, size) => `${name} · ${size}`,
  modeTitle: 'Restore mode',
  autoSnapshotLabel: 'Create a snapshot before restoring (keep last 3)',
  keepSelfLabel: 'Keep This Mod',
  keepSelfTip: 'This mod and its data are never deleted. Matching items in the backup can still overwrite them.',
  deleteUnclassifiedLabel: 'Delete Unclassified Data',
  deleteUnclassifiedTip: 'Clean restore deletes unselected items in Other when this option is checked. Leave it unchecked if you also play other games that use the same engine.',
  modeNoteMerge: 'Merge: overwrite matching local items with backup data. Feats, mod order, and image pack order are merged. Local-only items stay.',
  modeNoteOverwrite: 'Overwrite: replace selected items with backup data. Manual saves, mod packages, and decrypt passwords are handled per group; selecting any item in a group deletes unselected local items in that group.',
  modeNoteMissing: 'Fill: write only items that do not exist locally. Feats, mod order, and image pack order are merged. Existing data stays.',
  modeNoteClean: 'Clean: restore selected items and delete unselected classified data on this device. Items in Other are kept by default.',
  snapshotLocked: 'Snapshots are local restore points and are not restored from backups, to avoid overwriting existing snapshots on this device.',
  cancelAction: 'Cancel',
  cancelling: 'Cancelling…',
  okAction: 'OK',
  oversizeTitle: 'Export may fail',
  oversizeBody: (size, limit) =>
    `<p>The backup is about ${size} MiB. Saving more than ${limit} MiB as one file may take a long time to respond or leave an empty file. A split export is recommended.</p>`
    + `<p>Each part is at most ${limit} MiB. Save all parts in the same folder, then open the last part (.zip) in an archive utility and extract the original backup for restore.</p>`,
  oversizeSplit: 'Split Export',
  oversizeProceed: 'Export as One File',
  oversizeCancel: 'Cancel Export',
  progressText: (label, percent) => (label ? `${label} ${percent}%` : `${percent}%`),
  progressParts: (part, total) => `Part ${part} of ${total}`,
  progressItems: (done, total) => total === undefined ? `${done} items` : `${done} of ${total} items`,
  phaseText: phase =>
    ({
      pick: 'Waiting for save location…',
      'save-choice': 'Waiting for export choice',
      'split-checksum': 'Checksumming split archive',
      'save-part': 'Saving split archive',
      collect: 'Collecting',
      'read-mod': 'Reading mod',
      plan: 'Listing mods',
      encode: 'Compressing',
      assemble: 'Assembling',
      write: 'Writing file',
      open: 'Opening pack',
      scan: 'Scanning',
      compare: 'Comparing',
      confirm: 'Waiting for deletion confirmation',
      unpack: 'Extracting',
      validate: 'Validating restore data',
      snapshot: 'Snapshotting',
      apply: 'Restoring',
      remove: 'Deleting extra items',
      reconcile: 'Updating mod lists',
    })[phase],
  warningCount: count => `${count} warnings`,
  restoreWarnings: {
    'newer-package': 'This backup was created by a newer version of Advanced Backup',
    'missing-entry': 'Files missing from the backup',
    'skipped-mod': 'Skipped mod',
    'mirror-skipped': 'Deletion was skipped in categories with write failures',
    'cookie-unsupported': 'Cookies from older backups will not be restored',
    'partial-package': 'This backup is incomplete. Restore keeps the local data for these items, which are missing from the backup',
  },
  partialNoAddresses: 'This backup is incomplete and does not list the skipped items.',
  restoreCancelled: 'Restore cancelled. Changes committed before cancellation were kept.',
  deletableCount: count => `${count} local ${count === 1 ? 'item' : 'items'} will be deleted`,
  previewDeletableCount: count => `Expected to delete ${count} local ${count === 1 ? 'item' : 'items'}`,
  hintDeltaDowngrade: count => `${count} selected ${count === 1 ? 'save requires' : 'saves require'} game version 0.5.6.10 or later.`,
  hintNewerSave: count => `${count} selected save ${count === 1 ? 'item may' : 'items may'} come from a newer game version.`,
  dependencyWarnings: 'Mod dependency warnings. You can still start the restore.',
  hintSideloadMod: count => `Built-in or remote mods: ${count} (installed as sideloaded mods when restored)`,
  hintOrphanData: count => `Mod data with no installed mod: ${count}`,
  hintDeltaDowngradeTip: 'Update the game to version 0.5.6.10 or later before loading these saves.',
  hintNewerSaveTip: 'The current game may be unable to load these saves. When a save has no version record, the game version used to create the backup is used for comparison.',
  hintSideloadModTip: 'These mods are built into the game or loaded remotely, so restoring installs them as local mods. If the game already includes a built-in mod with the same name, restoring creates a duplicate.',
  hintOrphanDataTip: 'No installed mod matches this data. Selected items are still restored as usual, but they will not take effect until the matching mod is installed.',
  snapshotNew: 'New Snapshot',
  snapshotNone: 'None',
  snapshotMissing: 'Snapshot missing or corrupted',
  snapshotAutoGroup: 'Auto snapshots',
  snapshotManualGroup: 'Manual snapshots',
  autoSlot: index => `Auto ${index}`,
  snapshotUsage: (count, size, free) => `${count} snapshots · ${size} · ${free} free`,
  snapshotCreating: 'Creating snapshot…',
  snapshotCreated: size => `Snapshot created · ${size}`,
  autoSnapshotEmpty: 'Nothing to back up, so no automatic snapshot was created.',
  autoSnapshotTrimFailed: reason => `Automatic snapshot created, but old snapshots could not be deleted: ${reason}`,
  snapshotExported: (name, requested) => `${requested ? 'Download requested:' : 'Exported'} ${name}`,
  snapshotRemoved: 'Snapshot deleted',
  snapshotRenameTitle: 'Rename snapshot',
  snapshotRenameHint: 'Leave empty to restore the default name.',
  snapshotDeleteTitle: 'Delete snapshot',
  snapshotDeleteBody: label => `"${label}" cannot be recovered after deletion.`,
  snapshotUnsupportedTitle: 'Cannot Back Up Losslessly',
  snapshotUnsupportedBody: (type, path) =>
    `${type} data cannot be saved losslessly (${path}). Skip all similar entries and continue creating the snapshot?`,
  snapshotUnsupportedSkip: 'Skip and Continue',
  snapshotUnsupportedAbort: 'Abort Snapshot',
  exportUnsupportedTitle: 'Cannot Export Losslessly',
  exportUnsupportedBody: (type, path) =>
    `${type} data cannot be exported losslessly (${path}). Skip all similar entries and continue exporting?`,
  exportUnsupportedSkip: 'Skip and Continue',
  exportUnsupportedAbort: 'Abort Export',
  snapshotRepaired: 'Metadata repaired',
  actionRestore: 'Restore',
  actionExport: 'Export',
  actionRename: 'Rename',
  actionDelete: 'Delete',
  cancelled: 'Cancelled',
  autoSave: 'Autosave',
  slot: key => `Slot ${key}`,
  legacySaves: 'Legacy saves',
  currentOrigin: host => `Current origin · ${host}`,
  previousPage: 'Previous',
  nextPage: 'Next',
  pageOf: (current, total) => `Page ${current} / ${total}`,
  pageJumpHint: 'Click to type a page number, then press Enter',
  expandGroup: 'Expand group',
  collapseGroup: 'Collapse group',
  expandAll: 'Expand all',
  collapseAll: 'Collapse all',
  expandMain: 'Expand main',
  selfBadge: 'Self',
  restorePackTitle: 'Advanced Backup · restore pack',
  restorePackIntro: (game, mod, entries) => `From game ${game} · backup mod ${mod} · ${entries} entries`,
  restorePackHint: 'Pick a restore mode. The pack then removes itself and the page reloads.',
  restorePackWorking: 'Restoring…',
  restorePackDone: 'Done. Reloading…',
  restorePackReload: 'Reload',
  restorePackDropped: 'Restore pack removed. It will not prompt again after a reload.',
  restorePackDropFailed: 'Could not confirm removal of the restore pack.',
  restorePackAppliedDropFailed: 'Data was restored, but removal of the restore pack could not be confirmed. Retry removal; there is no need to restore again.',
  restorePackRetryDrop: 'Retry Removal',
  restorePackError: message => `Failed: ${message} (the pack is kept, so you can retry)`,
  restorePackChangesKept: 'Completed writes and deletions are kept. Some changes may take effect after reloading the game.',
  restorePackCancelAndRemove: 'Cancel and Remove Restore Pack',
  restorePackCleanHint: 'Clean restore deletes classified data outside the pack and keeps unclassified data.',
  packFoundTitle: 'Self-restoring pack detected',
  packFoundBody: name => `"${name}" is a backup pack, not a regular mod.`,
  packFoundRemoved: 'It has been removed from the mod list, so it will not pop up automatically on the next reload. To restore it, open the Restore tab, where you can preview what will be deleted first.',
  packFoundKeep: 'It could not be removed from the mod list, so it will still pop up on the next reload. You can also import it from the Restore tab.',
  packFoundOpen: 'Open Restore Tab',
  packFoundDismiss: 'Got it',
  disabledBadge: 'Disabled',
  badgeSettings: 'Settings',
  badgeAppearanceSettings: 'Appearance settings',
  badgeCustomImages: 'Custom images',
  badgeSnapshot: 'Snapshots',
  badgeCloudSave: 'Cloud saves',
  badgePetSpots: 'Pet spots',
  badgeModuleData: 'Module data',
  badgeNoticeRead: 'Notice read',
  badgeFwOptions: 'FW options',
  badgeFwDatabase: 'FW database',
  badgeMarketCache: 'Market cache',
  badgeRestores: 'Restores',
  badgeAssistant: 'AI assistant',
  badgeCacheConfig: 'Cache & config',
  badgeCmdBackups: 'Cmd backups',
  badgeTranslations: 'Translations',
  badgeAutoToggle: 'Auto toggle',
  badgeDisplay: 'Display',
  badgeUiState: 'UI state',
  badgeTabConfig: 'Tab config',
  badgeFonts: 'Fonts',
  badgeFontsSnaps: 'Fonts/snaps',
  badgeTutorial: 'Tutorial',
  badgeFixData: 'Fix data',
  badgeWikiCache: 'Wiki cache',
  badgeUiSettings: 'UI settings',
  badgeVocabCache: 'Vocabulary cache',
  badgeChatMemory: 'Chat history',
  badgeSpellData: 'Spell data',
  badgeNgPlus: 'NG+ cycles',
  badgeCharacters: 'Characters',
  badgeMemory: 'Memory',
  badgeApiProfiles: 'API profiles',
  badgeConfigMemory: 'Settings & memory',
  badgeImageCache: 'Image cache',
  badgeFurniture: 'Furniture assets',
  badgeNpcModels: 'NPC images and sounds',
  badgeAccount: 'Account & server',
  badgeWorldSave: 'World save',
  badgeTradeSeq: 'Trade sequence',
  badgeOnlineState: 'Online state',
  mapAdvbk: 'Advanced Backup',
  mapHotkeys: 'DoL Hotkeys',
  mapMaplebirch: 'Maple Birch',
  mapMaplebirchCe: 'Maple Birch CE',
  mapMapleLantern: 'Maple Lantern',
  mapCheatExtended: 'Cheat Extended',
  mapOptimization: 'Optimization',
  mapBeautyFixer: 'Beauty Fixer',
  mapQuestAssistant: 'Quest Assistant',
  mapCooBridge: 'CooBridge',
  mapDomRobin: 'DomRobin',
  mapFertility: 'Fertility Expansion',
  mapSpellbook: 'Custom Spellbook',
  mapLitterPC: 'Litter PC',
  mapQolMod: 'Character Additions & QoL',
  mapPcBakery: 'PC Bakery',
  mapDoLChat: 'DoLChat',
  mapWovenRealm: 'Woven Realm',
  mapWovenRealmUi: 'Woven Realm Scene UI Addon',
  mapNpcModel: 'Custom NPC Models',
  summary: (count, size) => `${count} items · ${size}`,
  failed: message => `Failed: ${message}`,
  items: count => `${count} items`,
  groups: {
    saves: 'Saves',
    progress: 'Cross-save progress',
    settings: 'Game settings',
    session: 'Session storage',
    mods: 'Mod Loader',
    moddata: 'Mod Data',
    other: 'Other',
  },
  gameData: 'Game Data',
  subgroups: {
    'saves/manual': 'Manual saves',
    'progress/feats': 'Feats',
    'progress/story': 'Story flags',
    'progress/world': 'Title snapshot',
    'settings/theme': 'Theme',
    'settings/defaults': 'Defaults',
    'settings/engine': 'Engine settings',
    'settings/age': 'Age verification',
    'settings/idb': 'Save engine switch',
    'mods/external': 'Sideloaded mods',
    'mods/remote': 'Remote mods',
    'mods/injected': 'Built-in mods',
    'mods/state': 'Mod state',
    'mods/state/order': 'Load order',
    'mods/state/hidden': 'Disabled list',
    'mods/state/safe': 'Safe mode state',
    'mods/image-order': 'Image pack order',
    'mods/image-cache': 'Image pack cache',
    'mods/decrypt': 'Decrypt passwords',
    'mods/neo': 'ModLoader Neo',
    'mods/neo/settings': 'UI settings',
    'mods/neo/tab': 'UI tab',
    'mods/neo/history': 'Spell console history',
    'mods/neo/cache': 'Parse cache',
    'mods/neo/hot-reload': 'Hot reload marker',
    'session/noidb': 'IDB disabled flag',
    'session/debugState': 'Debug bar state',
    'session/state': 'Session snapshot (SugarCube)',
    'session/rcWarn': 'No web storage warning',
  },
  errors: {
    // 读包：结构、指纹、索引
    bundleModpackMeta: 'The ModPack container metadata is damaged',
    bundleModpackInner: name => `The container is missing ${name}`,
    bundleNotZip: 'Not a valid ZIP file, or the file is damaged',
    bundleZip64: 'This version cannot read ZIP64. Repack the file as a standard ZIP. If it is too large, select fewer items and export the backup again.',
    bundleSplitZip: 'This is a split archive. Put all parts in the same folder. Open the last part (.zip) in an archive utility, extract the original backup, then select the extracted file.',
    bundleNoManifest: 'The selected file is missing the Advanced Backup manifest. Select a backup exported by Advanced Backup.',
    bundleManifestUnreadable: 'manifest.json could not be extracted',
    bundleOpenBudget: (part, kind, limit) => `${part} exceeds a backup package limit${bundleLimitText(kind, limit, 'en')}.`,
    bundleManifestJson: 'manifest.json is not valid JSON',
    bundleApp: 'This pack was not created by this mod',
    bundleFormat: 'The pack format version does not match',
    bundleNewer: 'The pack was created by a newer version',
    bundleShape: 'The manifest is incomplete',
    bundleMissingEntry: file => `The pack is missing ${file}`,
    bundleSizeMismatch: file => `The size of ${file} does not match the manifest`,
    bundleCrcMismatch: file => `The CRC of ${file} does not match the manifest`,
    bundleKeyIndex: (entries, count) => `The key index has ${entries} entries, but keys.json has ${count}`,
    bundleSaveIndex: (entries, count) => `The save index has ${entries} entries, more than the ${count} in saves.json`,
    bundleDbIndex: (entries, count) => `The database index has ${entries} entries but the sections list ${count} databases`,
    bundleEntryJson: path => `${path} is not valid JSON`,
    bundleSectionShape: path => `The section format for ${path} is invalid`,
    restoreEmpty: 'The pack has nothing to restore',
    // 写入
    modVerifyFailed: 'Check failed: size or hash does not match',
    modArchiveUnreadable: name => `Could not read the complete mod package: ${name}`,
    'modDependency.missing': (mod, name, range) => `${mod} requires ${name} (${range}). Based on your selection, this dependency is expected to be missing after restore.`,
    'modDependency.disabled': (mod, name, range) => `${mod} requires ${name} (${range}). Based on your selection, this dependency is expected to be disabled after restore.`,
    'modDependency.version': (mod, name, range, versions) => `${mod} requires ${name} (${range}). The projected version (${versions}) does not meet the requirement.`,
    'modDependency.unknown': (mod, name, range) => `${mod} requires ${name} (${range}). Could not verify the version requirement.`,
    modLoaderRejected: 'ModLoader refused the write',
    saveUndecodable: 'Save data could not be decoded',
    saveEmpty: 'Save data is empty',
    writeFailed: 'Write failed',
    deleteFailed: 'Could not delete local data',
    modListCorrupt: 'The mod list is corrupt; no lists were overwritten.',
    addrInvalid: addr => `Invalid address: ${addr}`,
    addrMismatch: addr => `Address does not match the value: ${addr}`,
    openSaveDbFailed: 'Could not open the save database',
    openModDbFailed: 'Could not open the mod database',
    dbEnumerationFailed: () => 'Could not read the browser database list; operation stopped',
    dbReadFailed: name => `Data in database ${name} changed while reading; please retry`,
    dbSchemaMismatch: name => `Database ${name} has an incompatible structure; skipped with existing data kept`,
    dbRecordKeyMismatch: (name, store) => `A record in ${name} / ${store} has a primary key that differs from the backup. Changes to this database were rolled back.`,
    blobInvalid: () => 'Invalid binary data index in the backup; the file may be damaged',
    // 分卷导出：外层多卷 zip 的边界
    splitPartSize: () => 'Invalid split size',
    splitTooLarge: () => 'The pack exceeds 4 GiB; split export is not supported',
    splitTooManyParts: count => `Splitting into ${count} parts exceeds the 99-part limit`,
    // 值编解码：错误都带路径，出错时能定位到具体记录
    unsupportedValue: (type, path) => `${type} cannot be backed up losslessly: ${path}`,
    valueTagUnknown: (tag, path) => `Unknown value tag ${tag}: ${path}`,
    valueRefInvalid: (id, path) => `Invalid reference ${id}: ${path}`,
    valueRefUnknown: (id, path) => `Reference to an undefined object ${id}: ${path}`,
    valueIdDuplicate: (id, path) => `Duplicate object id ${id}: ${path}`,
    valueShapeInvalid: path => `Invalid value shape: ${path}`,
    valueDepthExceeded: path => `Nesting too deep: ${path}`,
    bigIntTooLong: path => `Integer exceeds 100,000 decimal characters (${path})`,
    valueNodeLimit: path => `Too many objects: ${path}`,
    valueRangeInvalid: path => `View range out of bounds: ${path}`,
    bundleAddressMismatch: () => 'Data index mismatch in the backup; the file may be damaged',
    packSelectionMissing: name => `Selected item ${name} could not be fully packed`,
    nativeSaveUnavailable: 'The game’s native save export is unavailable',
    nativeSaveInvalid: 'Could not read the save data needed for native export',
    nativeSaveDisallowed: 'The game disallows export from the saved passage',
    saveTransactionFailed: () => 'Save write failed; changes were rolled back',
    legacyWriteFailed: () => 'Legacy save write failed; original saves were restored',
    legacyRollbackFailed: () => 'Legacy save write failed and could not be fully restored; check your saves',
    openDbFailed: name => `Could not open database ${name}`,
    // 失败清单里的行名：地址原样显示，固定标签走词条
    labelModOrder: 'Load order',
    labelModHidden: 'Disabled list',
    labelModEnabled: 'Enabled list',
    labelSaveDb: 'Save database',
    // 快照
    snapshotWriteAborted: 'Writing the snapshot was aborted',
    snapshotMetaFailed: 'Could not update the snapshot index',
    snapshotDeleteFailed: 'Could not delete the snapshot',
    snapshotNoSpace: (need, free) => `Not enough space: ${need} MB needed, ${free} MB free. Remove old snapshots or free up space and try again.`,
    snapshotQuota: 'Storage quota exceeded. Remove old snapshots or free up space and try again.',
    snapshotEmpty: 'Nothing to snapshot',
    snapshotIncomplete: groups => `${groups} data groups could not be read, so no snapshot can be created. Retry the failed groups on the Backup tab, then restore.`,
    snapshotMissing: 'The snapshot is missing or damaged',
    snapshotNoScript: 'The restore script cannot be read in this environment, so ModPack wrapping is unavailable. Install this mod through ModLoader and retry.',
    // 导出 / 恢复包
    selfPackUnsupported: 'The current game cannot read this restore pack. Select the original backup in the Restore tab.',
    selfPackIdentity: 'Could not confirm which restore pack is currently loaded. No data was written.',
    selfPackTarget: name => `Cannot overwrite the currently loaded restore pack (${name}).`,
    importNoSource: 'No package was given to restore',
    importBusy: 'Another restore is already running. Wait for it to finish and try again.',
    importSnapshotFailed: reason => `Automatic snapshot failed: ${reason}`,
    scanIncomplete: groups => `${groups} data groups could not be read, so the deletion scope of a clean restore cannot be determined. Retry the failed groups on the Backup tab, then restore.`,
    hostDbReserved: name => `${name} is a dedicated database used by the game or ModLoader. Deselect this whole-database entry and restore its save slots or mods instead.`,
    hostDbUnknown: name => `Game database could not be identified; whole-database restore stopped (${name}). Wait until the title screen appears and try again.`,
    dbNameUnknown: 'The game save database is not ready, so the deletion scope of a clean restore cannot be determined. Wait until the title screen appears and try again, or use overwrite mode.',
    modChangedDuringExport: name => `Mod ${name} changed while the pack was being written. Export again`,
    androidNoSaveDialog: 'This Android version of the game cannot save backup files.',
    wasmUnavailable: 'WebAssembly is unavailable (disabled by the browser, or blocked by page policy), so a ModPack container cannot be written. Clear ModPack wrap and retry.',
    zstdUnavailable: 'This device cannot run WebAssembly, so ZSTD compression is unavailable. Use a pack with standard compression.',
  },
};

const HAN = /[\u3400-\u4dbf\u4e00-\u9fff]/g;
/** 只看游戏正文：`document.body` 里还有内联脚本，按整页文本判会把英文版也判成中文 */
const PROBES = ['#passages', '#story-caption'];
const HAN_THRESHOLD = 10;

let cached: Lang | null = null;
/** 偏好强制的那一种；`null` 表示跟随页面文本 */
let override: Lang | null = null;

/** 语言偏好：`auto` 交回页面文本判定，其余强制。改它之后要重载页面才会全部生效 */
export function setLangPref(value: LangPref): void {
  override = value === 'auto' ? null : value;
}

/**
 * 按游戏正文里的汉字数判定。
 *
 * 脚本可能早于正文渲染执行，这时两个选择器都还没有文本：先按浏览器语言，
 * `:storyready` 之后调用方会重新探一次。
 */
export function detectLang(): Lang {
  if (cached) return cached;
  // 单测在 Node 里跑：没有 document 就按中文，避免词条查询影响纯逻辑测试
  if (typeof document === 'undefined') {
    cached = 'zh';
    return cached;
  }
  let text = '';
  for (const selector of PROBES) text += document.querySelector(selector)?.textContent ?? '';
  const han = (text.match(HAN) ?? []).length;
  if (han >= HAN_THRESHOLD) {
    cached = 'zh';
    return cached;
  }
  // 正文有字但没有足够的汉字：英文版（少量汉字可能是玩家名或残留翻译）
  if (text.trim().length > 0) {
    cached = 'en';
    return cached;
  }
  const nav = typeof navigator === 'undefined' ? '' : navigator.language ?? '';
  cached = /^zh/i.test(nav) ? 'zh' : 'en';
  return cached;
}

/** 当前生效的语言：有偏好就用偏好，否则看页面文本 */
export function currentLang(): Lang {
  return override ?? detectLang();
}

export function invalidateLang(): void {
  cached = null;
}

export function t(): Strings {
  return currentLang() === 'zh' ? ZH : EN;
}

/**
 * 映射表给的显示文案（分组名与用途角标）：可以是词条键，也可以是原文。
 * 先当词条查，查不到原样显示——`core/` 不碰 i18n，这一步只能放在这里。
 */
export function tText(name: string): string {
  if (!name) return '';
  const value = (t() as unknown as Record<string, unknown>)[name];
  return typeof value === 'string' ? value : name;
}

/**
 * 启动对话框的语言：那时正文还没渲染，探不到汉字，只能看浏览器语言。
 */
export function tBoot(): Strings {
  if (override) return override === 'zh' ? ZH : EN;
  const nav = typeof navigator === 'undefined' ? '' : navigator.language ?? '';
  return /^zh/i.test(nav) ? ZH : EN;
}
