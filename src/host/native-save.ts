import { messageError } from '../core/error';
import { gameVersion, sugar } from './env';
import { idbApi } from './game';

interface SaveDetails {
  playTime?: number;
  loadCount?: number;
  loadTime?: Date;
  f?: number;
}

interface Frame {
  variables: Record<string, unknown> & { saveDetails?: SaveDetails };
  baddies?: unknown;
  pull?: number;
  prng?: { S?: number[] };
}

interface SaveState {
  index: number;
  history: Frame[];
  idx?: unknown;
  expired?: string[];
  seed?: unknown;
}

export interface NativeSaveSource {
  data: unknown;
  idx?: unknown;
  legacy?: boolean;
  metadata?: unknown;
}

type NativeSave = { blob: Blob } | { error: unknown };

function normalizeLoad(state: SaveState, source: NativeSaveSource, dolSave: DoLSaveApi, old: boolean): void {
  const api = idbApi();
  // IndexedDB 另存了函数与 toJSON 对象的位置，旧式槽位由 SugarCube 自行序列化。
  if (!source.legacy) {
    for (const frame of state.history) {
      if (!frame.baddies) continue;
      api.ekuNnuf(frame.variables, frame.baddies);
      delete frame.baddies;
    }
  }
  dolSave.decompressIfNeeded({ state, metadata: source.metadata });
  if (!state.history[state.index]?.variables) throw messageError('nativeSaveInvalid');

  // 只执行载入钩子中的数据迁移，避免渲染、载入事件与铁人槽位删除。
  const now = new Date();
  for (const frame of state.history) {
    const values = frame.prng?.S;
    if (Array.isArray(values)) {
      for (let i = 0; i < values.length; i++) {
        if (values[i] < 0 || values[i] > 255) values[i] %= 256;
      }
    }
    const details = frame.variables.saveDetails;
    if (old) {
      if (!details) throw messageError('nativeSaveInvalid');
      if (!details.playTime) {
        details.playTime = 0;
        details.loadCount = 0;
      }
      if (!details.f || details.f < 1) {
        details.f = 1;
        details.playTime = 0;
      }
      if (details.f < 3) {
        details.f = 3;
        details.playTime = 0;
      }
      details.loadTime = now;
    } else if (details) {
      details.playTime ||= 0;
      details.loadCount = (details.loadCount || 0) + 1;
      details.loadTime = now;
    }
  }
}

interface DoLSaveApi {
  decompressIfNeeded(save: { state: SaveState; metadata?: unknown }): void;
}

function host() {
  return window as Window & {
    DoLSave?: DoLSaveApi;
    Time?: { set(stamp?: number): void; date?: { timeStamp?: number } };
    saveAs?: (blob: Blob, name?: string) => void;
    LZString?: { decompressFromUTF16(text: string): string };
  };
}

export function parseLegacyNativeSaves(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (error) {
    const text = host().LZString?.decompressFromUTF16(raw);
    if (!text) throw error;
    return JSON.parse(text);
  }
}

/** 先准备单个槽位，同步切换并截获 Blob，离开此函数后再读取 Blob。 */
export function exportNativeSave(source: NativeSaveSource, name: string): NativeSave {
  if (typeof window === 'undefined') return { error: messageError('nativeSaveUnavailable') };
  const { State: state, Save: save, Config: config } = sugar() ?? {};
  const scope = host();
  const time = scope.Time;
  if (!state || !save?.export || !time?.set || !scope.DoLSave?.decompressIfNeeded) {
    return { error: messageError('nativeSaveUnavailable') };
  }

  const old = /^0\.4\./.test(gameVersion());
  let target: SaveState;
  let before: SaveState;
  const active: Frame = state.active;
  const history: Frame[] = state.history;
  try {
    const data = source.data as (Omit<SaveState, 'history'> & {
      history?: Frame[]; delta?: unknown; jdelta?: unknown; realIndex?: number;
    }) | null;
    if (!data || typeof data !== 'object' || !history?.[state.activeIndex]) throw messageError('nativeSaveInvalid');
    const useJdelta = source.legacy && data.jdelta && typeof state.jdeltaDecode === 'function';
    const frames = data.history ?? (useJdelta ? state.jdeltaDecode(data.delta, data.jdelta) : state.deltaDecode(data.delta));
    if (!Array.isArray(frames) || frames.length === 0) throw messageError('nativeSaveInvalid');
    target = {
      index: useJdelta ? data.realIndex ?? data.index : data.index,
      history: frames,
      ...(data.expired !== undefined ? { expired: data.expired } : {}),
      ...(data.seed !== undefined ? { seed: data.seed } : {}),
      ...(!old ? { idx: source.idx } : {}),
    };
    normalizeLoad(target, source, scope.DoLSave, old);

    const { index, expired, seed } = state.marshalForSave(history.length) as SaveState;
    before = { index, history: history.slice(), idx: state.qc };
    if (expired !== undefined) before.expired = expired;
    if (seed !== undefined) before.seed = seed;
    // 活动变量与随机数位置可能已超前于已提交帧，仅在复位 State 时使用它们。
    before.history[index] = {
      ...active,
      ...(state.prng?.pull != null ? { pull: state.prng.pull } : {}),
      ...(state.prng?.state ? { prng: state.prng.state } : {}),
    };
  } catch (error) {
    return { error };
  }

  const api = idbApi();
  const idbActive = api?.active;
  const timestamp = time.date?.timeStamp;
  const storageSet = Storage.prototype.setItem;
  const saveAs = Object.getOwnPropertyDescriptor(scope, 'saveAs');
  let blob: Blob | undefined;
  try {
    scope.saveAs = value => { blob = value; };
    Storage.prototype.setItem = () => undefined;
    try {
      state.unmarshalForSave(target);
      time.set();
      if (typeof config?.saves?.isAllowed === 'function' && !config.saves.isAllowed()) {
        return { error: messageError('nativeSaveDisallowed') };
      }
      if (api && target.history[target.index].variables.ironmanmode) api.active = false;
      save.export(name);
      return blob instanceof Blob ? { blob } : { error: messageError('nativeSaveUnavailable') };
    } catch (error) {
      return { error };
    } finally {
      // 恢复阶段的异常要终止导出。此时仍须拦截旧版引擎的会话写入。
      state.unmarshalForSave(before);
      state.history[before.index] = history[before.index];
      time.set(timestamp === undefined ? undefined : timestamp - Number(active.variables.startDate ?? 0));
      // 保留活动变量对象及其访问器，包括铁人模式的写锁。
      Object.assign(state.active, active);
    }
  } finally {
    Storage.prototype.setItem = storageSet;
    if (saveAs) Object.defineProperty(scope, 'saveAs', saveAs);
    else delete scope.saveAs;
    if (api) api.active = idbActive;
  }
}
