import { load, check, eq } from '../support/unit.mjs';


// 模块只碰全局 window，用一个 EventTarget 冒充；Node 的 Event 没有 returnValue，自己补一个
class FakeWindow extends EventTarget {
  constructor() {
    super();
    this.adds = 0;
    this.removes = 0;
  }

  addEventListener(type, listener, options) {
    this.adds += 1;
    super.addEventListener(type, listener, options);
  }

  removeEventListener(type, listener, options) {
    this.removes += 1;
    super.removeEventListener(type, listener, options);
  }
}

const fake = new FakeWindow();
globalThis.window = fake;

const { holdUnload } = await load('host/unload.ts', 'unload');

const unloadEvent = () => {
  const event = new Event('beforeunload', { cancelable: true });
  Object.defineProperty(event, 'returnValue', { value: undefined, writable: true, configurable: true });
  return event;
};

const first = holdUnload();
eq('第一次持有时注册监听', fake.adds, 1);
const second = holdUnload();
eq('再次持有不重复注册', fake.adds, 1);

const guarded = unloadEvent();
fake.dispatchEvent(guarded);
check('离开时被拦下', guarded.defaultPrevented);
eq('returnValue 置为空串（旧浏览器的触发条件）', guarded.returnValue, '');

first();
eq('释放一个仍保持监听', fake.removes, 0);
const stillGuarded = unloadEvent();
fake.dispatchEvent(stillGuarded);
check('还有任务时继续拦', stillGuarded.defaultPrevented);

first();
eq('重复释放无副作用', fake.removes, 0);
second();
eq('全部释放后移除监听', fake.removes, 1);
const released = unloadEvent();
fake.dispatchEvent(released);
check('没有任务时不再拦', !released.defaultPrevented);

// 释放后要能重新持有：同一次会话里可能连续做几次导出或恢复
const again = holdUnload();
eq('释放后能重新注册', fake.adds, 2);
const back = unloadEvent();
fake.dispatchEvent(back);
check('重新持有后再次生效', back.defaultPrevented);
again();
