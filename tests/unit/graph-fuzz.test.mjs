// 图 fuzz：固定种子的随机对象图，编码 → JSON → 解码 → sameGraph
import { load, check } from '../support/unit.mjs';
import { installDomStubs } from '../support/dom.mjs';
import { makeRoundTrip, seeded } from '../support/graph.mjs';

installDomStubs();

const { encodeValue } = await load('pack/encode.ts', 'graph-fuzz-encode');
const { createDecoder } = await load('pack/decode.ts', 'graph-fuzz-decode');
const { BlobTable } = await load('pack/blob.ts', 'graph-fuzz-blob');
const { sameGraph } = await load('tests/support/samegraph.ts', 'graph-fuzz-same');

const roundTrip = makeRoundTrip(encodeValue, createDecoder, BlobTable);

const ROUNDS = 1000;
const random = seeded(0x5eed1234);

const pick = list => list[Math.floor(random() * list.length)];
const int = max => Math.floor(random() * max);
const finite = () => (random() < 0.1 ? pick([0, -0, 1.5, -2.25, 1e21]) : (random() - 0.5) * 1e6);

function scalar() {
  switch (int(12)) {
    case 0: return null;
    case 1: return true;
    case 2: return false;
    case 3: return int(1000);
    case 4: return finite();
    case 5: return pick([NaN, Infinity, -Infinity, -0]);
    case 6: return BigInt(int(1000)) * (random() < 0.5 ? 1n : -1n);
    case 7: return `s${int(100)}`;
    case 8: return '';
    case 9: return '中文键值';
    case 10: return '\ud800';
    default: return undefined;
  }
}

function leaf() {
  switch (int(12)) {
    case 0: return new Date(finite());
    case 1: return new Date(Number.NaN);
    case 2: return /a+b/gi;
    case 3: return new Uint8Array(Array.from({ length: int(8) + 1 }, () => int(256))).buffer;
    case 4: return new Blob([new Uint8Array([int(256), int(256)])], { type: pick(['', 'x/y', 'image/png']) });
    case 5: return new File([new Uint8Array([1, 2, 3])], `f${int(5)}.bin`, { type: 'x/y', lastModified: int(1e9) });
    case 6: return new ImageData(new Uint8ClampedArray([int(256), 0, 0, 255]), 1, 1);
    case 7: return new Error(`e${int(10)}`);
    case 8: return new TypeError('type');
    case 9: return new DOMException('failed', pick(['AbortError', 'NotAllowedError', 'WeirdError']));
    case 10: return new DOMRect(finite(), finite(), Math.abs(finite()), Math.abs(finite()));
    default: return new Number(pick([1, -0, NaN]));
  }
}

function buildGraph(size) {
  const pool = [];
  const root = {};
  pool.push(root);

  const ref = () => (pool.length > 0 && random() < 0.35 ? pick(pool) : null);
  // 往返夹具只生成 v3 支持的数组形状，扩展属性由 graph-fidelity 单独验证拒绝。
  const assign = (target, key, value) => {
    target[Array.isArray(target) ? target.length : key] = value;
  };

  for (let step = 0; step < size; step++) {
    const target = pick(pool);
    const kind = int(10);
    if (kind < 3) {
      const key = `k${int(50)}`;
      assign(target, key, ref() ?? (random() < 0.5 ? scalar() : leaf()));
      continue;
    }
    if (kind === 3) {
      const list = [];
      const length = int(6);
      for (let index = 0; index < length; index++) {
        if (random() < 0.2) continue;
        list[index] = ref() ?? (random() < 0.5 ? scalar() : leaf());
      }
      assign(target, `a${int(50)}`, list);
      pool.push(list);
      continue;
    }
    if (kind === 4) {
      const list = Object.assign(new Array(2048), {});
      list[int(2048)] = ref() ?? scalar();
      assign(target, `sp${int(10)}`, list);
      pool.push(list);
      continue;
    }
    if (kind === 5) {
      const map = new Map();
      const count = int(4);
      for (let index = 0; index < count; index++) {
        const key = ref() ?? scalar();
        map.set(key, ref() ?? scalar());
      }
      assign(target, `m${int(10)}`, map);
      pool.push(map);
      continue;
    }
    if (kind === 6) {
      const set = new Set();
      const count = int(4);
      for (let index = 0; index < count; index++) set.add(ref() ?? scalar());
      assign(target, `s${int(10)}`, set);
      pool.push(set);
      continue;
    }
    if (kind === 7) {
      const buffer = new ArrayBuffer(int(16) + 1);
      new Uint8Array(buffer).set(Array.from({ length: buffer.byteLength }, () => int(256)));
      const offset = int(buffer.byteLength);
      const length = int(buffer.byteLength - offset) + 1;
      const view = new Uint8Array(buffer, offset, length);
      const holder = { buffer, view };
      assign(target, `v${int(10)}`, holder);
      pool.push(buffer, view, holder);
      continue;
    }
    if (kind === 8) {
      const point = new DOMPoint(finite(), finite(), finite(), finite());
      assign(target, `q${int(10)}`, new DOMQuad(point, point, new DOMPoint(finite(), finite())));
      pool.push(point);
      continue;
    }
    const error = new Error(`c${int(10)}`);
    error.cause = ref() ?? scalar();
    assign(target, `e${int(10)}`, error);
    pool.push(error);
  }

  // 制造环：把某个已有节点塞回它自己或祖先
  for (let step = 0; step < int(3); step++) {
    const node = pick(pool);
    if (Array.isArray(node)) node.push(node);
    else if (node instanceof Map) node.set(node, node);
    else if (node instanceof Set) node.add(node);
    else if (node instanceof Error) node.cause = node;
    else if (typeof node === 'object' && node !== null && !(node instanceof Date)) {
      node[`self${int(10)}`] = node;
    }
  }
  return root;
}

let failures = 0;
for (let round = 0; round < ROUNDS; round++) {
  const size = round % 100 === 99 ? 800 : 1 + int(60);
  const graph = buildGraph(size);
  let result;
  try {
    result = await roundTrip(graph);
  } catch (error) {
    failures++;
    console.log(`FAIL 第 ${round} 轮编码/解码抛错：${error.id ?? error.name} ${error.message}`);
    console.log('params:', JSON.stringify(error.params));
    console.log('encoded:', String(error.text ?? '').slice(0, 4000));
    break;
  }
  if (!(await sameGraph(graph, result.decoded))) {
    failures++;
    console.log(`FAIL 第 ${round} 轮图不等价（size=${size}）`);
    console.log(result.text.slice(0, 800));
    const { diffGraph } = await load('tests/support/samegraph.ts', 'graph-fuzz-diff');
    console.log('差异：', diffGraph(graph, result.decoded));
    break;
  }
}

check(`${ROUNDS} 轮随机图往返一致`, failures === 0, `${failures} 轮失败`);
