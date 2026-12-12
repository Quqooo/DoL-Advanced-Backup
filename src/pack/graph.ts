import { messageError } from '../core/error';
import { hasOwn, isRecord } from '../core/guards';

export { hasOwn, isRecord } from '../core/guards';

/**
 * 图编码的标记与共用判定。
 *
 * 编码结果只允许 JSON 能表达的形状：对象、数组、字符串、有限数字、布尔与 null。
 * 其余类型都写成带 `$ab:` 前缀的标记对象；标记只在对象第一层认。
 */

export const OBJ = '$ab:obj';
export const ID = '$ab:id';
export const REF = '$ab:ref';
export const UNDEF = '$ab:undef';
export const HOLE = '$ab:hole';
export const SPARSE = '$ab:sparse';
export const ARR = '$ab:arr';
export const BOXED = '$ab:boxed';
export const ERROR = '$ab:error';
export const DOMERROR = '$ab:domerror';
export const DOM = '$ab:dom';
export const VIEW = '$ab:view';
export const NUM = '$ab:num';
export const BIGINT = '$ab:bigint';
export const DATE = '$ab:date';
export const RE = '$ab:re';
export const BUFFER = '$ab:buffer';
/** 可调整 ArrayBuffer 的两个附加字段，写在 `$ab:buffer` 同级 */
export const RESIZABLE = '$ab:resizable';
export const MAX_BYTE_LENGTH = '$ab:maxByteLength';
export const BLOB = '$ab:blob';
export const RANGE = '$ab:range';
export const MIME = '$ab:mime';
export const FILE = '$ab:file';
export const IMAGE = '$ab:image';
export const MAP = '$ab:map';
export const SET = '$ab:set';

/** 旧包专用：只读不写 */
export const BYTES = '$ab:bytes';
export const B64 = '$ab:b64';

export const PREFIX = '$ab:';

/** 解码器与编码器共用的资源上限 */
/** 递归解码的安全上限：真实存档远浅于此，留足余量的同时保证不爆栈 */
export const MAX_DEPTH = 512;
export const MAX_NODES = 1_000_000;
export const MAX_SPARSE_LENGTH = 0xffff_ffff;

export type BlobResolver = (file: string) => Uint8Array | null;

const TAG = Object.prototype.toString;

/** 内部类型标签：`[object Number]` → `Number`；不受 Symbol.toStringTag 影响之外的伪装只可能来自 Symbol 键 */
export function tagOf(value: object): string {
  return TAG.call(value).slice(8, -1);
}

/** 结构化克隆认识、但没有无损重建手段的类型：遇到即中止导出 */
const UNSUPPORTED_TAGS: ReadonlySet<string> = new Set([
  'WeakMap',
  'WeakSet',
  'Promise',
  'SharedArrayBuffer',
  'IDBKeyRange',
  'FileList',
  'ImageBitmap',
  'CryptoKey',
  'VideoFrame',
  'AudioData',
  'EncodedAudioChunk',
  'EncodedVideoChunk',
  'WebAssembly.Module',
  'MessagePort',
  'ReadableStream',
  'WritableStream',
  'TransformStream',
  'URL',
  'URLSearchParams',
  'FileSystemFileHandle',
  'FileSystemDirectoryHandle',
  'RTCCertificate',
]);

/** 七个几何构造器：能同步构造、字段全是数字，可以无损编码 */
export const GEOMETRY_TAGS: ReadonlySet<string> = new Set([
  'DOMMatrix',
  'DOMMatrixReadOnly',
  'DOMPoint',
  'DOMPointReadOnly',
  'DOMRect',
  'DOMRectReadOnly',
  'DOMQuad',
]);

/** 结构化克隆只认这七个 Error 构造器，其余名字退回 `Error` */
export const ERROR_TYPES: ReadonlySet<string> = new Set([
  'Error',
  'EvalError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'TypeError',
  'URIError',
]);

export const BOXED_TYPES: ReadonlySet<string> = new Set(['Number', 'String', 'Boolean', 'BigInt']);

/** v1–v3 白名单；不得自动接纳引擎新增但旧读端不认识的视图。 */
const ELEMENT_BYTES = new Map([
  ['Int8Array', 1], ['Uint8Array', 1], ['Uint8ClampedArray', 1],
  ['Int16Array', 2], ['Uint16Array', 2],
  ['Int32Array', 4], ['Uint32Array', 4], ['Float32Array', 4],
  ['Float64Array', 8], ['BigInt64Array', 8], ['BigUint64Array', 8], ['DataView', 1],
]);
export const VIEW_TYPES: ReadonlySet<string> = new Set(ELEMENT_BYTES.keys());

const typedArrayProto = Object.getPrototypeOf(Uint8Array.prototype) as object;
const typedArrayName = Object.getOwnPropertyDescriptor(typedArrayProto, Symbol.toStringTag)!.get!;
const typedArrayBuffer = Object.getOwnPropertyDescriptor(typedArrayProto, 'buffer')!.get!;
const typedArrayByteOffset = Object.getOwnPropertyDescriptor(typedArrayProto, 'byteOffset')!.get!;
const typedArrayByteLength = Object.getOwnPropertyDescriptor(typedArrayProto, 'byteLength')!.get!;
const typedArrayValues = Uint8Array.prototype.values;
const dataViewBuffer = Object.getOwnPropertyDescriptor(DataView.prototype, 'buffer')!.get!;
const dataViewByteOffset = Object.getOwnPropertyDescriptor(DataView.prototype, 'byteOffset')!.get!;
const dataViewByteLength = Object.getOwnPropertyDescriptor(DataView.prototype, 'byteLength')!.get!;
const bufferByteLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')!.get!;
const bufferResizable = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'resizable')?.get;
const bufferMaxByteLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'maxByteLength')?.get;

export function bufferLimit(buffer: ArrayBuffer): number | undefined {
  return bufferResizable?.call(buffer) ? bufferMaxByteLength!.call(buffer) as number : undefined;
}

/**
 * 旧标记只写显式长度。只有视图末端以后仍有至少一个完整元素时，才可证明它不跟踪缓冲长度。
 * 其余情况（包括尾端的固定视图）不猜测：探测只读内部元数据，既不 resize 源，也不克隆缓冲。
 */
export function fixedViewSpec(view: ArrayBufferView, path: string): {
  buffer: ArrayBuffer; type: string; byteOffset: number; length: number;
} {
  const name = typedArrayName.call(view) as string | undefined;
  const type = name ?? 'DataView';
  const elementBytes = ELEMENT_BYTES.get(type);
  if (elementBytes === undefined) return unsupported(type, path);
  const buffer = (name === undefined ? dataViewBuffer : typedArrayBuffer).call(view) as ArrayBuffer;
  let bufferLength: number;
  try {
    bufferLength = bufferByteLength.call(buffer) as number;
  } catch {
    return unsupported('SharedArrayBuffer', childPath(path, 'buffer'));
  }
  let byteLength: number;
  let byteOffset: number;
  try {
    byteLength = (name === undefined ? dataViewByteLength : typedArrayByteLength).call(view) as number;
    byteOffset = (name === undefined ? dataViewByteOffset : typedArrayByteOffset).call(view) as number;
    // TypedArray 的 getter 会将分离 / 越界误报为零长。用常量成本的原生校验，不迭代元素。
    if (name !== undefined && byteLength === 0) typedArrayValues.call(view as Uint8Array);
  } catch {
    return unsupported(type + ' (out of bounds)', path);
  }
  if (bufferResizable?.call(buffer) && bufferLength - byteOffset - byteLength < elementBytes) {
    return unsupported(type + ' (resizable bounds)', path);
  }
  return { buffer, type, byteOffset, length: byteLength / elementBytes };
}

export function unsupported(type: string, path: string): never {
  throw messageError('unsupportedValue', type, path);
}

export function childPath(path: string, key: string | number): string {
  return typeof key === 'number' ? `${path}[${key}]` : `${path}/${key}`;
}

/** format 2 只保存非负安全整数；用 unsupportedValue 接入快照跳过机制。 */
export function regExpLastIndex(value: RegExp, path: string): number {
  const lastIndex: unknown = value.lastIndex;
  if (typeof lastIndex !== 'number' || !Number.isSafeInteger(lastIndex) || lastIndex < 0) {
    return unsupported('RegExp.lastIndex', childPath(path, 'lastIndex'));
  }
  return lastIndex;
}

/**
 * 值的结构分类。编码与预扫描共用，避免两处各判一遍后出现分歧。
 * `unknown` 在这里不是错误：它按普通对象处理，与结构化克隆一致。
 */
export type Shape =
  | { kind: 'scalar' }
  | { kind: 'unsupported'; type: string }
  | { kind: 'date' }
  | { kind: 'regexp' }
  | { kind: 'buffer' }
  | { kind: 'view' }
  | { kind: 'blob' }
  | { kind: 'file' }
  | { kind: 'image' }
  | { kind: 'error' }
  | { kind: 'domerror' }
  | { kind: 'geometry' }
  | { kind: 'boxed'; type: string }
  | { kind: 'map' }
  | { kind: 'set' }
  | { kind: 'array' }
  | { kind: 'object' };

/** 只判类型，不深入子节点 */
export function shapeOf(value: unknown): Shape {
  if (value === null) return { kind: 'scalar' };
  const type = typeof value;
  if (type === 'function' || type === 'symbol') return { kind: 'unsupported', type: type === 'function' ? 'Function' : 'Symbol' };
  if (type !== 'object') return { kind: 'scalar' };

  if (Array.isArray(value)) return { kind: 'array' };
  if (ArrayBuffer.isView(value)) return { kind: 'view' };
  const tag = tagOf(value as object);
  if (tag === 'Object') return { kind: 'object' };
  if (UNSUPPORTED_TAGS.has(tag)) return { kind: 'unsupported', type: tag };
  if (tag === 'Date') return { kind: 'date' };
  if (tag === 'RegExp') return { kind: 'regexp' };
  if (tag === 'ArrayBuffer') return { kind: 'buffer' };
  if (tag === 'Blob') return { kind: 'blob' };
  if (tag === 'File') return { kind: 'file' };
  if (tag === 'ImageData') return { kind: 'image' };
  if (tag === 'Error') return { kind: 'error' };
  if (tag === 'DOMException') return { kind: 'domerror' };
  if (GEOMETRY_TAGS.has(tag)) return { kind: 'geometry' };
  if (BOXED_TYPES.has(tag)) return { kind: 'boxed', type: tag };
  if (tag === 'Map') return { kind: 'map' };
  if (tag === 'Set') return { kind: 'set' };
  return { kind: 'object' };
}

/** 索引按数组自有键的原生顺序返回：成本随实际键数增长，不扫描稀疏数组的空洞。 */
export function presentIndices(array: readonly unknown[], path: string): number[] {
  const out: number[] = [];
  for (const key of Reflect.ownKeys(array)) {
    if (key === 'length') continue;
    const index = typeof key === 'string' ? Number(key) : NaN;
    if (!Number.isInteger(index) || index < 0 || index >= array.length || String(index) !== key) {
      // 结构化克隆会保留可枚举字符串附加键；v3 数组标记只保留索引。
      return unsupported('Array property', childPath(path, String(key)));
    }
    out.push(index);
  }
  return out;
}

/**
 * 稀疏形态的判据：长度很大且实际存在的索引不到一半。
 * 密集数组按索引逐个写空洞标记，长数组会展开成上百万个标记。
 */
export const SPARSE_MIN_LENGTH = 1024;

export function useSparseForm(length: number, present: number): boolean {
  return length > SPARSE_MIN_LENGTH && present * 2 < length;
}

/**
 * 编码结果的对象节点数预算。
 *
 * `countRefs` 只数不同对象，而恢复侧的 `validate` / `decode` 数的是编码后的 JSON 节点：
 * 一个 `NaN`、`undefined`、`-0` 都会变成标记对象。两边计算方式不同时会出现「导出成功、
 * 恢复在写入前中止」。这里按编码结果数一遍，把失败挪到导出阶段。
 *
 * 比 `validate` 略宽（不理解类型标记，见对象就数），只会更早拒绝，不会放过。
 */
export function assertEncodedBudget(value: unknown, basePath = ''): void {
  let nodes = 0;
  const walk = (node: unknown, path: string, depth: number): void => {
    if (node === null || typeof node !== 'object') return;
    if (++nodes > MAX_NODES) throw messageError('valueNodeLimit', path);
    if (depth > MAX_DEPTH) throw messageError('valueDepthExceeded', path);
    if (Array.isArray(node)) {
      for (let index = 0; index < node.length; index++) {
        if (index in node) walk(node[index], childPath(path, index), depth + 1);
      }
      return;
    }
    for (const key of Object.keys(node as Record<string, unknown>)) {
      const item = (node as Record<string, unknown>)[key];
      if (item !== null && typeof item === 'object') walk(item, childPath(path, key), depth + 1);
    }
  };
  walk(value, basePath, 0);
}

/**
 * 第一遍扫描：统计每个对象被引用的次数，并在这里发现不支持的类型。
 *
 * 根算一次入边。只有计数大于 1 的节点需要 id；因此常见数据不会因为格式升级多出标记。
 * 计数表兼作访问标记：同一对象的子节点只走一次，但每次遇到都计入边数。
 */
export function countRefs(root: unknown, basePath = ''): WeakMap<object, number> {
  const counts = new WeakMap<object, number>();
  let nodes = 0;

  /** 所有子节点都经过这里：函数与符号在任何容器里都要当场判不支持，不能等到写入阶段才抛 */
  const child = (value: unknown, path: string, depth: number): void => {
    if (typeof value === 'function' || typeof value === 'symbol') {
      unsupported(typeof value === 'function' ? 'Function' : 'Symbol', path);
    }
    if (typeof value !== 'object' || value === null) return;
    const previous = counts.get(value) ?? 0;
    counts.set(value, previous + 1);
    if (previous) return;
    visit(value, path, depth + 1);
  };

  const visit = (object: object, path: string, depth: number): void => {
    if (++nodes > MAX_NODES) throw messageError('valueNodeLimit', path);
    if (depth > MAX_DEPTH) throw messageError('valueDepthExceeded', path);
    const shape = shapeOf(object);
    if (shape.kind === 'unsupported') unsupported(shape.type, path);

    switch (shape.kind) {
      case 'regexp':
        regExpLastIndex(object as RegExp, path);
        return;
      case 'array': {
        const array = object as readonly unknown[];
        for (const index of presentIndices(array, path)) {
          const itemPath = childPath(path, index);
          const item = Object.getOwnPropertyDescriptor(array, String(index));
          if (!item || !hasOwn(item, 'value')) return unsupported('Array accessor', itemPath);
          child(item.value, itemPath, depth);
        }
        return;
      }
      case 'map': {
        for (const [key, item] of object as Map<unknown, unknown>) {
          child(key, path, depth);
          child(item, path, depth);
        }
        return;
      }
      case 'set': {
        for (const item of object as Set<unknown>) {
          child(item, path, depth);
        }
        return;
      }
      case 'error': {
        if (hasOwn(object, 'cause')) child((object as { cause?: unknown }).cause, childPath(path, 'cause'), depth);
        return;
      }
      case 'geometry':
        // DOMQuad 的构造器会复制四个点，IDB 往返后也不再与外部对象同一：
        // 点按值编码，不参与引用表
        return;
      case 'view': {
        const { buffer } = fixedViewSpec(object as ArrayBufferView, path);
        child(buffer, childPath(path, 'buffer'), depth);
        return;
      }
      case 'object': {
        for (const key of Object.keys(object)) {
          const property = Object.getOwnPropertyDescriptor(object, key);
          if (!property || !hasOwn(property, 'value')) return unsupported('Object accessor', childPath(path, key));
          child(property.value, childPath(path, key), depth);
        }
        return;
      }
      default:
        return;
    }
  };

  if (typeof root === 'object' && root !== null) {
    counts.set(root, 1);
    visit(root, basePath, 0);
  } else if (typeof root === 'function' || typeof root === 'symbol') {
    unsupported(typeof root === 'function' ? 'Function' : 'Symbol', basePath);
  }
  return counts;
}

/** 只判「能不能无损编码」，不保留计数；返回后即可安全地开始写包 */
export function assertSupported(value: unknown, basePath = ''): void {
  countRefs(value, basePath);
}

export function quadPoints(quad: DOMQuad): unknown[] {
  return [quad.p1, quad.p2, quad.p3, quad.p4];
}

/**
 * 编码结果里这个值是不是数组：被共享或成环的数组会包成 `$ab:arr`。
 * 只用于读取编码后的数据（索引、界面标记），不用于解码。
 */
export function isEncodedArray(value: unknown): boolean {
  return Array.isArray(value) || (isRecord(value) && hasOwn(value, ARR));
}

/**
 * 取编码对象的字段。
 *
 * 普通对象自带 `$ab:` 开头的键时会被包进 `$ab:obj`，字段不在第一层；
 * 读编码后的数据必须走这里，否则这类记录的字段会被当成不存在。
 */
export function fieldOfEncoded(value: unknown, key: string): unknown {
  if (!isRecord(value)) return undefined;
  if (hasOwn(value, OBJ)) {
    const inner = value[OBJ];
    return isRecord(inner) && hasOwn(inner, key) ? inner[key] : undefined;
  }
  return hasOwn(value, key) ? value[key] : undefined;
}

/** 限制十进制转换开销，导出和恢复使用同一边界。 */
export function validBigInt(text: unknown): text is string {
  return typeof text === 'string' && text.length <= 100_000 && /^-?\d+$/.test(text);
}
