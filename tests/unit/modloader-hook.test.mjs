import { load, check, eq } from '../support/unit.mjs';


// 控制器只碰 window：用一个普通对象冒充，记录注册进来的回调
function fakeController() {
  const calls = [];
  return {
    calls,
    addLifeTimeCircleHook(id, hook) {
      calls.push({ id, hook });
    },
  };
}

globalThis.window = { modModLoadController: fakeController() };
const { onModLoaderLoadEnd } = await load('host/modloader.ts', 'modloader-hook');

let runs = 0;
check('注册成功返回 true', onModLoaderLoadEnd('probe:id', () => { runs += 1; }) === true);
const registered = window.modModLoadController.calls[0];
eq('回调挂在 ModLoaderLoadEnd 上', typeof registered.hook.ModLoaderLoadEnd, 'function');
eq('注册时不触发', runs, 0);
await registered.hook.ModLoaderLoadEnd();
eq('加载结束时触发一次', runs, 1);

// 接口缺失：返回 false，由调用方退回 :storyready
globalThis.window = {};
check('接口缺失返回 false', onModLoaderLoadEnd('probe:id', () => {}) === false);

// 注册抛错不能带给调用方
const warn = console.warn;
console.warn = () => {};
globalThis.window = { modModLoadController: { addLifeTimeCircleHook() { throw new Error('boom'); } } };
check('注册抛错返回 false', onModLoaderLoadEnd('probe:id', () => {}) === false);
console.warn = warn;

// 只有 modUtils 那条路：老版本把控制器挂在数据管理器上
const viaUtils = fakeController();
globalThis.window = { modUtils: { getModLoadController: () => viaUtils } };
check('退回 modUtils 取控制器', onModLoaderLoadEnd('probe:id', () => {}) === true);
eq('同样挂上回调', typeof viaUtils.calls[0].hook.ModLoaderLoadEnd, 'function');
