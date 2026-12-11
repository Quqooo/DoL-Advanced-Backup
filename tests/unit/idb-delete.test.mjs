// 删库请求被别的连接占着：按失败返回，不挂住调用方；连接关闭后重试才成功
import { load, check, eq } from '../support/unit.mjs';


let pending = null;
const log = { requests: [] };
globalThis.indexedDB = {
  deleteDatabase(name) {
    log.requests.push(name);
    const request = {};
    pending = request;
    return request;
  },
};

const { deleteDatabase } = await load('store/idb/index.ts', 'idb-delete');

// 另一连接还开着：浏览器发 blocked，调用方立刻拿到 false，不跟着请求一起等
const first = deleteDatabase('abDropDb');
pending.onblocked();
eq('阻塞按失败返回', await first, false);

// 占用方写入后关闭，浏览器随后完成删库：迟到的 success 不改已定的结果
const other = { writes: 0, closed: false };
other.writes = 1;
other.closed = true;
pending.onsuccess();
eq('迟到的完成不改结果', await first, false);
eq('占用方写入发生在关闭前', [other.writes, other.closed], [1, true]);

// 连接都关掉后重试：这一次请求正常完成
const retry = deleteDatabase('abDropDb');
pending.onsuccess();
eq('关闭后重试成功', await retry, true);
eq('两次请求都发到同一个库', log.requests, ['abDropDb', 'abDropDb']);

// 浏览器同步拒绝（例如被策略禁用）同样按失败返回
globalThis.indexedDB.deleteDatabase = () => {
  throw new Error('denied');
};
eq('同步抛错按失败返回', await deleteDatabase('abDropDb'), false);

delete globalThis.indexedDB;
check('探针全局已清理', typeof globalThis.indexedDB === 'undefined');
