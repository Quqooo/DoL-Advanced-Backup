// 游戏库名：占位值过滤与等待 init
import { load, eq, check } from '../support/unit.mjs';

const { dbName, waitForDbName } = await load('host/game.ts', 'gamedb');
const { GAME_DB } = await load('core/constants.ts', 'gamedb-constants');

const withIdb = name => {
  globalThis.window = { idb: { dbName: name } };
};

withIdb(undefined);
eq('没有 idb 时回退默认名', dbName(), GAME_DB);

withIdb('idb');
eq('占位值不当库名', dbName(), GAME_DB);

withIdb('   ');
eq('空白名回退默认名', dbName(), GAME_DB);

withIdb('degrees-of-lewdity');
eq('真名原样返回', dbName(), 'degrees-of-lewdity');

withIdb('custom-name');
eq('自定义库名原样返回', dbName(), 'custom-name');

// 只在 SugarCube 上取到 idb 时同样过滤
globalThis.window = { SugarCube: { idb: { dbName: 'idb' } } };
eq('SugarCube 上的占位值同样过滤', dbName(), GAME_DB);

// 等到 init 之后的名字
withIdb('idb');
setTimeout(() => {
  globalThis.window.idb.dbName = 'degrees-of-lewdity-cn';
}, 60);
eq('等到 init 之后的名字', await waitForDbName(2000), 'degrees-of-lewdity-cn');

// 名字一直是占位值：超时回退
withIdb('idb');
eq('超时回退默认名', await waitForDbName(0), GAME_DB);

// 没有页面（Node）：不会有更晚的 init，立即回退
globalThis.window = {};
const started = Date.now();
eq('没有 idb 时立即回退', await waitForDbName(5000), GAME_DB);
check('没有 idb 时不等待', Date.now() - started < 200, `${Date.now() - started} ms`);

// 页面已解析完仍没有 idb：先等一段宽限，0.4.2.7 的模块在 inject_early 之后才定义
globalThis.window = {};
globalThis.document = { readyState: 'complete' };
const graceful = Date.now();
eq('解析完仍无 idb 时先等宽限', await waitForDbName(3000, 120), GAME_DB);
check('宽限用完才回退', Date.now() - graceful >= 100, `${Date.now() - graceful} ms`);

// 页面还没解析完：等到模块出现，不提前定名
globalThis.window = {};
globalThis.document = { readyState: 'loading' };
setTimeout(() => {
  globalThis.window.idb = { dbName: 'late-name' };
}, 80);
eq('页面未解析完时等到模块出现', await waitForDbName(3000, 0), 'late-name');
delete globalThis.document;
